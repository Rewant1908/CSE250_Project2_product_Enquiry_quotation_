// backend/agents/tools/dealerTools.js
// Dealer-scoped tools for WhatsApp and authenticated dealer assistant chats.
// All queries are constrained by assigned user_id to prevent cross-dealer leakage.

import { getOrgId } from '../../tenantContext.js'
import { createQuotationTransactional, getOrgBillingConfig } from '../../services/orderToCashService.js'
import { invalidatePortalCaches } from '../../services/cacheInvalidation.js'

const DEAD_STOCK_LONG_IDLE_DAYS = 60
const DISCOUNT_SLOW = 10
const DISCOUNT_DEAD = 15
const DISCOUNT_DEAD_LONG_IDLE = 25
const DISCOUNT_RATE_SLOW = DISCOUNT_SLOW / 100
const DISCOUNT_RATE_DEAD = DISCOUNT_DEAD / 100
const DISCOUNT_RATE_DEAD_LONG_IDLE = DISCOUNT_DEAD_LONG_IDLE / 100

export function buildDealerTools(userId, explicitOrgId) {
  const uid = Number(userId)
  const resolveOrg = () => explicitOrgId || getOrgId(1)

  return [
    {
      name: 'get_my_kpis',
      description: 'Get my quotation KPI counters and accepted value totals.',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: async (_args, db) => {
        const orgId = resolveOrg()
        const rows = await db.query(
          `SELECT
             COUNT(*)                           AS total_quotations,
             SUM(status IN ('draft','pending')) AS draft_count,
             SUM(status = 'sent')               AS sent_count,
             SUM(status = 'accepted')           AS accepted_count,
             SUM(status = 'declined')           AS declined_count,
             COALESCE(SUM(CASE WHEN status = 'accepted' THEN total_amount END), 0) AS total_accepted_value
           FROM quotations
           WHERE user_id = ? AND organization_id = ?`,
          [uid, orgId]
        )
        const kpis = rows?.[0] || {}
        const [credit] = await db.query(
          `SELECT COALESCE(SUM(outstanding_balance), 0) AS outstanding_balance,
                  COALESCE(SUM(credit_limit), 0)        AS credit_limit,
                  COUNT(*)                              AS retailer_count
           FROM retailers
           WHERE assigned_user_id = ? AND organization_id = ? AND IFNULL(is_deleted, 0) = 0`,
          [uid, orgId]
        )
        const org = await getOrgBillingConfig(db, orgId)
        return {
          kpis,
          org: { name: org.name, currency: org.currency || 'NPR', tax_rate: Number(org.tax_rate ?? 18) },
          credit: {
            outstanding_balance: Number(credit?.outstanding_balance || 0),
            credit_limit: Number(credit?.credit_limit || 0),
            retailer_count: Number(credit?.retailer_count || 0),
          },
        }
      },
    },
    {
      name: 'get_my_pending_orders',
      description: 'Get my draft/sent/pending quotations with customer details.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max rows. Default 10.' } },
        required: [],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        const limit = Math.max(1, Math.min(50, Number(args?.limit ?? 10)))
        const rows = await db.query(
          `SELECT q.quotation_id, q.quotation_number, q.status, q.total_amount, q.created_at,
                  c.customer_name, c.contact_phone
           FROM quotations q
           LEFT JOIN customers c ON c.customer_id = q.customer_id
           WHERE q.user_id = ?
             AND q.organization_id = ?
             AND q.status IN ('draft', 'pending', 'sent')
           ORDER BY q.created_at DESC
           LIMIT ?`,
          [uid, orgId, limit]
        )
        return { rows, count: rows.length }
      },
    },
    {
      name: 'get_my_receivables',
      description: 'Get my accepted orders & unpaid/overdue tax invoices with balance due and ageing buckets.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max rows. Default 10.' } },
        required: [],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        const limit = Math.max(1, Math.min(50, Number(args?.limit ?? 10)))
        const rows = await db.query(
          `SELECT q.quotation_id, q.quotation_number,
                  o.order_id, o.order_number,
                  inv.invoice_id, inv.invoice_number, inv.due_date,
                  COALESCE(inv.total_amount, q.total_amount) AS total_amount,
                  COALESCE(inv.amount_paid, 0) AS amount_paid,
                  GREATEST(COALESCE(inv.total_amount, q.total_amount) - COALESCE(inv.amount_paid, 0), 0) AS balance_due,
                  CASE
                    WHEN inv.invoice_id IS NULL THEN 'unbilled'
                    WHEN inv.status <> 'paid' AND inv.due_date < CURDATE() THEN 'overdue'
                    ELSE inv.status
                  END AS invoice_status,
                  COALESCE(c.customer_name, r.shop_name) AS customer_name,
                  c.contact_phone,
                  DATEDIFF(CURDATE(), DATE(COALESCE(inv.invoice_date, q.updated_at))) AS days_outstanding,
                  CASE
                    WHEN DATEDIFF(CURDATE(), DATE(COALESCE(inv.invoice_date, q.updated_at))) <= 30 THEN '0-30 days'
                    WHEN DATEDIFF(CURDATE(), DATE(COALESCE(inv.invoice_date, q.updated_at))) <= 60 THEN '31-60 days'
                    WHEN DATEDIFF(CURDATE(), DATE(COALESCE(inv.invoice_date, q.updated_at))) <= 90 THEN '61-90 days'
                    ELSE '90+ days'
                  END AS ageing_bucket
           FROM quotations q
           LEFT JOIN customers c  ON c.customer_id = q.customer_id AND c.organization_id = q.organization_id
           LEFT JOIN orders o     ON o.quotation_id = q.quotation_id AND o.organization_id = q.organization_id
           LEFT JOIN invoices inv ON inv.order_id = o.order_id AND inv.organization_id = q.organization_id
           LEFT JOIN retailers r  ON r.retailer_id = inv.retailer_id AND r.organization_id = q.organization_id
           WHERE q.user_id = ?
             AND q.organization_id = ?
             AND q.status = 'accepted'
             AND COALESCE(inv.status, 'unpaid') <> 'paid'
           ORDER BY days_outstanding DESC
           LIMIT ?`,
          [uid, orgId, limit]
        )
        return { rows, count: rows.length }
      },
    },
    {
      name: 'get_dealer_ageing_stock_offers',
      description: 'Get shared slow/dead stock offers with computed discount tiers.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max rows. Default 10.' } },
        required: [],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        const limit = Math.max(1, Math.min(60, Number(args?.limit ?? 10)))
        const rows = await db.query(
          `SELECT t.than_id, t.than_code, t.product_id, t.fabric_type, t.color, t.design,
                  t.shade_lot, t.width_inches, t.finish_type, t.is_clearance, t.is_remnant,
                  t.remaining_stock, t.selling_price, t.original_selling_price, t.movement_speed,
                  CASE
                    WHEN t.movement_speed = 'dead'
                     AND DATEDIFF(CURDATE(), DATE(COALESCE(MAX(im.movement_date), t.created_at))) > ? THEN ?
                    WHEN t.movement_speed = 'dead' THEN ?
                    ELSE ?
                  END AS discount_pct,
                  ROUND(
                    t.selling_price * (
                      1 - CASE
                            WHEN t.movement_speed = 'dead'
                             AND DATEDIFF(CURDATE(), DATE(COALESCE(MAX(im.movement_date), t.created_at))) > ? THEN ?
                            WHEN t.movement_speed = 'dead' THEN ?
                            ELSE ?
                          END
                    ), 2
                  ) AS offer_price
           FROM thans t
           LEFT JOIN inventory_movements im ON im.than_id = t.than_id
           WHERE t.remaining_stock > 0
             AND (t.movement_speed IN ('slow', 'dead') OR t.is_clearance = 1)
             AND t.organization_id = ?
           GROUP BY t.than_id, t.than_code, t.product_id, t.fabric_type, t.color, t.design,
                    t.shade_lot, t.width_inches, t.finish_type, t.is_clearance, t.is_remnant,
                    t.remaining_stock, t.selling_price, t.original_selling_price, t.movement_speed, t.created_at
           ORDER BY t.is_clearance DESC,
                    CASE t.movement_speed WHEN 'dead' THEN 0 ELSE 1 END,
                    DATEDIFF(CURDATE(), DATE(COALESCE(MAX(im.movement_date), t.created_at))) DESC
           LIMIT ?`,
          [
            // repeated intentionally because the SQL uses threshold/discount values in two CASE clauses
            DEAD_STOCK_LONG_IDLE_DAYS, DISCOUNT_DEAD_LONG_IDLE, DISCOUNT_DEAD, DISCOUNT_SLOW,
            DEAD_STOCK_LONG_IDLE_DAYS, DISCOUNT_RATE_DEAD_LONG_IDLE, DISCOUNT_RATE_DEAD, DISCOUNT_RATE_SLOW,
            orgId,
            limit,
          ]
        )
        return { rows, count: rows.length }
      },
    },
    {
      name: 'search_inventory_for_dealer',
      description: 'Search available thans by code, fabric, color, design, shade lot, or category with tiered Bale/Cut-Piece pricing.',
      parameters: {
        type: 'object',
        properties: {
          search_term: { type: 'string', description: 'Fabric, color, than code, shade lot, design or category.' },
          limit: { type: 'number', description: 'Max rows. Default 5.' },
        },
        required: ['search_term'],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        const limit = Math.max(1, Math.min(20, Number(args?.limit ?? 5)))
        const term = `%${String(args.search_term || '').trim()}%`
        const rows = await db.query(
          `SELECT t.than_id, t.than_code, t.product_id, p.product_name, p.category,
                  t.fabric_type, t.color, t.design, t.shade_lot, t.width_inches, t.finish_type,
                  t.is_clearance, t.is_remnant, t.remaining_stock, t.selling_price,
                  p.bale_price, p.cut_price, p.min_order_qty,
                  t.warehouse_location, t.image_url
           FROM thans t
           LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
           WHERE t.remaining_stock > 0
             AND t.organization_id = ?
             AND (
               t.than_code LIKE ? OR t.fabric_type LIKE ? OR t.color LIKE ?
               OR t.design LIKE ? OR COALESCE(t.shade_lot, '') LIKE ? OR COALESCE(p.category, '') LIKE ?
             )
           ORDER BY t.remaining_stock DESC
           LIMIT ?`,
          [orgId, term, term, term, term, term, term, limit]
        )
        return { rows, count: rows.length }
      },
    },

    {
      name: 'get_my_dispatches',
      description: 'Check dispatch & Bilty/LR tracking (transporter, LR number, vehicle, bale count, delivery status) and invoice status for my orders.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max rows. Default 10.' } },
        required: [],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        const limit = Math.max(1, Math.min(30, Number(args?.limit ?? 10)))
        const rows = await db.query(
          `SELECT q.quotation_id, q.quotation_number, q.total_amount,
                  c.customer_name,
                  o.order_id, o.order_number, o.status AS order_status,
                  d.transporter_name, d.lr_number, d.vehicle_number, d.bale_count,
                  d.dispatch_date, d.expected_delivery, d.delivery_status,
                  inv.invoice_id, inv.invoice_number, inv.status AS invoice_status
           FROM quotations q
           LEFT JOIN customers c  ON c.customer_id  = q.customer_id  AND c.organization_id = q.organization_id
           LEFT JOIN orders o     ON o.quotation_id = q.quotation_id AND o.organization_id = q.organization_id
           LEFT JOIN dispatches d ON d.order_id     = o.order_id     AND d.organization_id = q.organization_id
           LEFT JOIN invoices inv ON inv.order_id   = o.order_id     AND inv.organization_id = q.organization_id
           WHERE q.user_id = ? AND q.organization_id = ? AND q.status = 'accepted'
           ORDER BY q.updated_at DESC
           LIMIT ?`,
          [uid, orgId, limit]
        )
        return { rows, count: rows.length }
      },
    },

    {
      name: 'get_my_invoice_detail',
      description: 'View full details, line items, payments, and balance due for one of my tax invoices.',
      parameters: {
        type: 'object',
        properties: { invoice_id: { type: 'number', description: 'Invoice ID.' } },
        required: ['invoice_id'],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        const [inv] = await db.query(
          `SELECT inv.*,
                  GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                  o.order_number, o.quotation_id, q.quotation_number,
                  COALESCE(r.shop_name, c.customer_name, 'Customer') AS party_name
           FROM invoices inv
           LEFT JOIN orders o     ON o.order_id = inv.order_id AND o.organization_id = inv.organization_id
           LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = inv.organization_id
           LEFT JOIN retailers r  ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
           LEFT JOIN customers c  ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
           WHERE inv.invoice_id = ?
             AND inv.organization_id = ?
             AND (q.user_id = ? OR r.assigned_user_id = ?)`,
          [args.invoice_id, orgId, uid, uid]
        )
        if (!inv) return { error: `Invoice #${args.invoice_id} not found for your account.` }
        const payments = await db.query(
          `SELECT payment_id, amount_paid, payment_date, mode, reference_number
           FROM payments WHERE invoice_id = ? AND organization_id = ? ORDER BY payment_id DESC`,
          [inv.invoice_id, orgId]
        )
        return { invoice: { ...inv, payments } }
      },
    },

    {
      name: 'create_dealer_quotation',
      description: 'Create a new draft quotation for my customer/account with automatic tiered textile pricing (Cut-Piece <10m, Than rate, Bale 50m+, or Clearance rate).',
      parameters: {
        type: 'object',
        properties: {
          customer_name: { type: 'string', description: 'Customer / shop name.' },
          contact_phone: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                product_id: { anyOf: [{ type: 'number' }, { type: 'null' }] },
                than_id:    { anyOf: [{ type: 'number' }, { type: 'null' }] },
                quantity:   { type: 'number', description: 'Meters requested.' },
              },
              required: ['quantity'],
            },
          },
        },
        required: ['customer_name', 'items'],
      },
      execute: async (args, db) => {
        const orgId = resolveOrg()
        if (!Array.isArray(args.items) || args.items.length === 0) {
          return { error: 'At least one item is required.' }
        }
        const conn = await db.getConnection()
        try {
          await conn.beginTransaction()
          const resolvedItems = []
          let subtotal = 0
          for (const item of args.items) {
            const qty = Number(item.quantity)
            if (!(qty > 0)) { await conn.rollback(); return { error: 'Each item quantity must be > 0.' } }
            let prod = null
            let roll = null
            if (item.than_id) {
              const [t] = await conn.query(
                `SELECT than_id, than_code, product_id, selling_price, is_clearance, status, remaining_stock
                 FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
                [item.than_id, orgId]
              )
              if (!t) { await conn.rollback(); return { error: `Than #${item.than_id} not found.` } }
              if (t.status !== 'available') {
                await conn.rollback()
                return { error: `Than "${t.than_code}" is not sellable (status: ${t.status}).` }
              }
              roll = t
            }
            const pid = item.product_id || roll?.product_id || null
            if (pid) {
              const [p] = await conn.query(
                `SELECT product_id, base_price, bale_price, cut_price FROM products WHERE product_id = ? AND organization_id = ?`,
                [pid, orgId]
              )
              prod = p || null
            }
            let unitPrice = Number(roll?.selling_price || prod?.base_price || 0)
            if (!roll?.is_clearance && prod) {
              if (qty < 10 && Number(prod.cut_price) > 0) unitPrice = Number(prod.cut_price)
              else if (qty >= 50 && Number(prod.bale_price) > 0) unitPrice = Number(prod.bale_price)
            }
            subtotal += unitPrice * qty
            resolvedItems.push({ product_id: pid, than_id: roll?.than_id || null, quantity: qty, unit_price_at_time: unitPrice })
          }

          const org = await getOrgBillingConfig(conn, orgId)
          const taxRate = Number(org.tax_rate ?? 18)
          const estimatedGrandTotal = Math.round(subtotal * (1 + taxRate / 100) * 100) / 100

          // Store pre-tax subtotal in quotations.total_amount consistently with POST /api/quotations
          const created = await createQuotationTransactional(conn, orgId, uid, {
            customer_name: args.customer_name,
            contact_phone: args.contact_phone,
            items: resolvedItems,
          })

          await conn.commit()
          invalidatePortalCaches(orgId)
          return {
            success: true,
            quotation_id: created.quotation_id,
            quotation_number: created.quotation_number,
            subtotal: created.total_amount,
            tax_rate: taxRate,
            estimated_total_with_tax: estimatedGrandTotal,
            total_amount: created.total_amount,
            status: 'draft',
          }
        } catch (err) {
          await conn.rollback()
          return { error: err.message }
        } finally {
          conn.release()
        }
      },
    },
  ]
}
