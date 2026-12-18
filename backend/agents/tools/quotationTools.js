// backend/agents/tools/quotationTools.js
// NULL SAFETY: All optional params use anyOf:[type, null].

import { getOrgId } from '../../tenantContext.js'
import {
  ensureOrderForQuotation,
  createInvoiceForSource,
  findRetailerForCustomer,
} from '../../services/orderToCashService.js'

export const quotationTools = [
  {
    name: 'list_quotations',
    description:
      'List quotations with optional status filter. ' +
      'Status values: draft | sent | accepted | declined. ' +
      'Use when asked to show quotations, recent quotes, or pending quotes.',
    parameters: {
      type: 'object',
      properties: {
        status: {
          anyOf: [
            { type: 'string', enum: ['draft', 'sent', 'accepted', 'declined'] },
            { type: 'null' }
          ],
          description: 'Filter by status. Pass null to list all statuses.'
        },
        limit: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Max results. Default 20.'
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = (args.limit != null) ? args.limit : 20
      const rows = (args.status && typeof args.status === 'string')
        ? await db.query(
            `SELECT q.quotation_id,
                    COALESCE(q.quotation_number,
                      CONCAT('KTQ-', YEAR(q.created_at), '-', LPAD(q.quotation_id,6,'0'))
                    ) AS quotation_number,
                    c.customer_name, q.total_amount, q.status, q.created_at
             FROM quotations q
             LEFT JOIN customers c ON c.customer_id = q.customer_id
             WHERE q.organization_id = ? AND q.status = ?
             ORDER BY q.created_at DESC LIMIT ?`,
            [orgId, args.status, limit]
          )
        : await db.query(
            `SELECT q.quotation_id,
                    COALESCE(q.quotation_number,
                      CONCAT('KTQ-', YEAR(q.created_at), '-', LPAD(q.quotation_id,6,'0'))
                    ) AS quotation_number,
                    c.customer_name, q.total_amount, q.status, q.created_at
             FROM quotations q
             LEFT JOIN customers c ON c.customer_id = q.customer_id
             WHERE q.organization_id = ?
             ORDER BY q.created_at DESC LIMIT ?`,
            [orgId, limit]
          )
      return { quotations: rows, count: rows.length }
    }
  },

  {
    name: 'get_quotation_detail',
    description: 'Get full details of a specific quotation including all line items.',
    parameters: {
      type: 'object',
      properties: {
        quotation_id: { type: 'number', description: 'The quotation_id to look up.' }
      },
      required: ['quotation_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [q] = await db.query(
        `SELECT q.*,
                COALESCE(q.quotation_number,
                  CONCAT('KTQ-', YEAR(q.created_at), '-', LPAD(q.quotation_id,6,'0'))
                ) AS quotation_number,
                c.customer_name, c.contact_phone AS customer_phone
         FROM quotations q
         LEFT JOIN customers c ON c.customer_id = q.customer_id
         WHERE q.quotation_id = ? AND q.organization_id = ?`,
        [args.quotation_id, orgId]
      )
      if (!q) return { error: `Quotation #${args.quotation_id} not found.` }
      const items = await db.query(
        `SELECT qi.*, t.than_code, t.fabric_type, t.color, t.design,
                t.shade_lot, t.width_inches, COALESCE(p.product_name, t.fabric_type, 'Item') AS product_name
         FROM quotation_items qi
         LEFT JOIN thans t ON t.than_id = qi.than_id AND t.organization_id = qi.organization_id
         LEFT JOIN products p ON p.product_id = COALESCE(qi.product_id, t.product_id) AND p.organization_id = qi.organization_id
         WHERE qi.quotation_id = ? AND qi.organization_id = ?`,
        [args.quotation_id, orgId]
      )
      return { quotation: q, items, item_count: items.length }
    }
  },

  {
    name: 'update_quotation_status',
    description:
      'Update the status of a quotation. ' +
      'Use when user says mark as accepted, decline this quote, or change status.',
    parameters: {
      type: 'object',
      properties: {
        quotation_id: { type: 'number' },
        status: {
          type: 'string',
          enum: ['draft', 'sent', 'accepted', 'declined'],
          description: 'New status for the quotation.'
        }
      },
      required: ['quotation_id', 'status']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [existing] = await db.query(
        'SELECT quotation_id, status FROM quotations WHERE quotation_id = ? AND organization_id = ?',
        [args.quotation_id, orgId]
      )
      if (!existing) return { error: `Quotation #${args.quotation_id} not found.` }
      await db.query(
        'UPDATE quotations SET status = ?, updated_at = NOW() WHERE quotation_id = ? AND organization_id = ?',
        [args.status, args.quotation_id, orgId]
      )
      return {
        success: true,
        quotation_id: args.quotation_id,
        old_status: existing.status,
        new_status: args.status
      }
    }
  },

  {
    name: 'get_quotation_stats',
    description:
      'Returns conversion rates and aggregate stats for quotations. ' +
      'Use when asked about quote performance, win rate, or conversion.',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: async (_args, db) => {
      const orgId = getOrgId(1)
      const rows = await db.query(
        `SELECT
           COUNT(*)                                      AS total,
           SUM(status='draft')                           AS draft,
           SUM(status='sent')                            AS sent,
           SUM(status='accepted')                        AS accepted,
           SUM(status='declined')                        AS declined,
           ROUND(100*SUM(status='accepted')/COUNT(*),1)  AS win_rate_pct,
           ROUND(AVG(total_amount),2)                    AS avg_value,
           ROUND(SUM(CASE WHEN status='accepted' THEN total_amount ELSE 0 END),2) AS won_value
         FROM quotations
         WHERE organization_id = ?`,
        [orgId]
      )
      return { stats: rows[0] }
    }
  },

  {
    name: 'accept_quotation',
    description: 'Accept an existing quotation by quotation_id. Use when user says accept quote, approve quotation, or mark quotation as accepted.',
    parameters: {
      type: 'object',
      properties: {
        quotation_id: { type: 'number', description: 'The quotation ID to accept.' },
        notes: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Optional approval notes.' }
      },
      required: ['quotation_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [existing] = await db.query(
        'SELECT quotation_id, quotation_number, status, total_amount FROM quotations WHERE quotation_id = ? AND organization_id = ?',
        [args.quotation_id, orgId]
      )
      if (!existing) return { error: `Quotation #${args.quotation_id} not found.` }
      await db.query(
        'UPDATE quotations SET status = "accepted", updated_at = NOW() WHERE quotation_id = ? AND organization_id = ?',
        [args.quotation_id, orgId]
      )
      const { order } = await ensureOrderForQuotation(db, orgId, args.quotation_id, { notes: args.notes })
      return {
        success: true,
        quotation_id: args.quotation_id,
        quotation_number: existing.quotation_number,
        old_status: existing.status,
        new_status: 'accepted',
        order_id: order?.order_id,
        order_number: order?.order_number,
        message: `Quotation #${args.quotation_id} (${existing.quotation_number}) accepted and Order ${order?.order_number} confirmed.`
      }
    }
  },

  {
    name: 'decline_quotation',
    description: 'Decline or reject an existing quotation with an optional reason. Use when user says reject quote or decline quote.',
    parameters: {
      type: 'object',
      properties: {
        quotation_id: { type: 'number', description: 'The quotation ID to decline.' },
        reason: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Reason for declining.' }
      },
      required: ['quotation_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [existing] = await db.query(
        'SELECT quotation_id, quotation_number, status FROM quotations WHERE quotation_id = ? AND organization_id = ?',
        [args.quotation_id, orgId]
      )
      if (!existing) return { error: `Quotation #${args.quotation_id} not found.` }
      await db.query(
        'UPDATE quotations SET status = "declined", decline_reason = ?, updated_at = NOW() WHERE quotation_id = ? AND organization_id = ?',
        [args.reason || null, args.quotation_id, orgId]
      )
      return {
        success: true,
        quotation_id: args.quotation_id,
        quotation_number: existing.quotation_number,
        old_status: existing.status,
        new_status: 'declined',
        reason: args.reason || null,
        message: `Quotation #${args.quotation_id} (${existing.quotation_number}) declined.`
      }
    }
  },

  {
    name: 'create_quotation',
    description: 'Create a new quotation for a customer with fabric/than line items.',
    parameters: {
      type: 'object',
      properties: {
        customer_name: { type: 'string', description: 'Name of the customer.' },
        contact_phone: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Phone number.' },
        items: {
          type: 'array',
          description: 'Line items in quotation',
          items: {
            type: 'object',
            properties: {
              product_id: { anyOf: [{ type: 'number' }, { type: 'null' }] },
              than_id:    { anyOf: [{ type: 'number' }, { type: 'null' }] },
              quantity:   { type: 'number', description: 'Meters or rolls quantity.' },
              unit_price: { type: 'number', description: 'Price per meter/unit.' }
            },
            required: ['quantity', 'unit_price']
          }
        }
      },
      required: ['customer_name', 'items']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      let [customer] = await db.query(
        'SELECT customer_id FROM customers WHERE customer_name = ? AND organization_id = ?',
        [args.customer_name.trim(), orgId]
      )
      let customerId
      if (customer) {
        customerId = customer.customer_id
      } else {
        const r = await db.query(
          'INSERT INTO customers (organization_id, customer_name, contact_phone) VALUES (?, ?, ?)',
          [orgId, args.customer_name.trim(), args.contact_phone?.trim() || null]
        )
        customerId = Number(r.insertId)
      }

      const totalAmount = (args.items || []).reduce(
        (sum, i) => sum + (Number(i.quantity) * Number(i.unit_price || 0)), 0
      )

      const result = await db.query(
        `INSERT INTO quotations (organization_id, customer_id, user_id, status, total_amount)
         VALUES (?, ?, 1, 'draft', ?)`,
        [orgId, customerId, totalAmount]
      )
      const quotationId = Number(result.insertId)
      const year = new Date().getFullYear()
      const quotationNumber = `KTQ-${year}-${String(quotationId).padStart(6, '0')}`
      await db.query(
        'UPDATE quotations SET quotation_number = ? WHERE quotation_id = ? AND organization_id = ?',
        [quotationNumber, quotationId, orgId]
      )

      for (const item of (args.items || [])) {
        await db.query(
          `INSERT INTO quotation_items
             (organization_id, quotation_id, product_id, than_id, quantity, unit_price_at_time)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            orgId,
            quotationId,
            item.product_id || null,
            item.than_id || null,
            Number(item.quantity),
            Number(item.unit_price)
          ]
        )
      }

      return {
        success: true,
        quotation_id: quotationId,
        quotation_number: quotationNumber,
        customer_name: args.customer_name,
        total_amount: totalAmount,
        status: 'draft',
        message: `Quotation ${quotationNumber} (ID #${quotationId}) created for ${args.customer_name} totaling ₹${totalAmount}.`
      }
    }
  },

  {
    name: 'list_orders',
    description: 'List confirmed/packed/dispatched/delivered textile orders with dispatch & invoice status.',
    parameters: {
      type: 'object',
      properties: {
        status: {
          anyOf: [
            { type: 'string', enum: ['confirmed', 'processing', 'packed', 'dispatched', 'delivered', 'cancelled'] },
            { type: 'null' }
          ]
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = args.status
        ? await db.query(
            `SELECT o.order_id, o.order_number, o.status, q.quotation_number,
                    COALESCE(c.customer_name, r.shop_name) AS customer_name,
                    d.transporter_name, d.lr_number, d.delivery_status,
                    inv.invoice_number, inv.status AS invoice_status
             FROM orders o
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
             LEFT JOIN customers c  ON c.customer_id = o.customer_id   AND c.organization_id = o.organization_id
             LEFT JOIN retailers r  ON r.retailer_id = o.retailer_id   AND r.organization_id = o.organization_id
             LEFT JOIN dispatches d ON d.order_id = o.order_id         AND d.organization_id = o.organization_id
             LEFT JOIN invoices inv ON inv.order_id = o.order_id       AND inv.organization_id = o.organization_id
             WHERE o.organization_id = ? AND o.status = ?
             ORDER BY o.created_at DESC LIMIT 30`,
            [orgId, args.status]
          )
        : await db.query(
            `SELECT o.order_id, o.order_number, o.status, q.quotation_number,
                    COALESCE(c.customer_name, r.shop_name) AS customer_name,
                    d.transporter_name, d.lr_number, d.delivery_status,
                    inv.invoice_number, inv.status AS invoice_status
             FROM orders o
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
             LEFT JOIN customers c  ON c.customer_id = o.customer_id   AND c.organization_id = o.organization_id
             LEFT JOIN retailers r  ON r.retailer_id = o.retailer_id   AND r.organization_id = o.organization_id
             LEFT JOIN dispatches d ON d.order_id = o.order_id         AND d.organization_id = o.organization_id
             LEFT JOIN invoices inv ON inv.order_id = o.order_id       AND inv.organization_id = o.organization_id
             WHERE o.organization_id = ?
             ORDER BY o.created_at DESC LIMIT 30`,
            [orgId]
          )
      return { orders: rows, count: rows.length }
    }
  },

  {
    name: 'get_order_detail',
    description: 'Get full order details including items (than/shade/width), Bilty/LR dispatches, and linked tax invoice.',
    parameters: {
      type: 'object',
      properties: {
        order_id: { type: 'number', description: 'The order_id to inspect.' }
      },
      required: ['order_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [order] = await db.query(
        `SELECT o.*, q.quotation_number, q.total_amount AS quotation_amount,
                COALESCE(c.customer_name, r.shop_name) AS customer_name,
                COALESCE(c.contact_phone, r.phone)     AS contact_phone,
                r.shop_name, r.market_location, r.gst_vat_number
         FROM orders o
         LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
         LEFT JOIN customers c  ON c.customer_id  = o.customer_id  AND c.organization_id = o.organization_id
         LEFT JOIN retailers r  ON r.retailer_id  = o.retailer_id  AND r.organization_id = o.organization_id
         WHERE o.order_id = ? AND o.organization_id = ?`,
        [args.order_id, orgId]
      )
      if (!order) return { error: `Order #${args.order_id} not found.` }

      const items = order.quotation_id
        ? await db.query(
            `SELECT qi.item_id, qi.product_id, qi.than_id,
                    COALESCE(p.product_name, t.fabric_type, 'Item') AS product_name,
                    t.than_code, t.color, t.shade_lot, t.width_inches, t.warehouse_location,
                    qi.quantity, qi.unit_price_at_time
             FROM quotation_items qi
             LEFT JOIN products p ON p.product_id = qi.product_id AND p.organization_id = qi.organization_id
             LEFT JOIN thans    t ON t.than_id    = qi.than_id    AND t.organization_id = qi.organization_id
             WHERE qi.quotation_id = ? AND qi.organization_id = ?`,
            [order.quotation_id, orgId]
          )
        : []

      const dispatches = await db.query(
        `SELECT * FROM dispatches WHERE order_id = ? AND organization_id = ? ORDER BY dispatch_id DESC`,
        [order.order_id, orgId]
      )
      const [invoice] = await db.query(
        `SELECT invoice_id, invoice_number, status, total_amount, amount_paid, due_date
         FROM invoices WHERE order_id = ? AND organization_id = ? LIMIT 1`,
        [order.order_id, orgId]
      )
      return { order, items, dispatch: dispatches[0] || null, invoice: invoice || null }
    }
  },

  {
    name: 'update_order_status',
    description: 'Update order fulfillment stage: confirmed, processing, packed, dispatched, delivered, or cancelled.',
    parameters: {
      type: 'object',
      properties: {
        order_id: { type: 'number', description: 'Order ID.' },
        status:   { type: 'string', enum: ['confirmed', 'processing', 'packed', 'dispatched', 'delivered', 'cancelled'] },
        notes:    { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: ['order_id', 'status']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [existing] = await db.query(
        `SELECT order_id, order_number, status FROM orders WHERE order_id = ? AND organization_id = ?`,
        [args.order_id, orgId]
      )
      if (!existing) return { error: `Order #${args.order_id} not found.` }
      await db.query(
        `UPDATE orders SET status = ?, notes = COALESCE(?, notes), updated_at = NOW()
         WHERE order_id = ? AND organization_id = ?`,
        [args.status, args.notes || null, args.order_id, orgId]
      )
      return {
        success: true,
        order_id: args.order_id,
        order_number: existing.order_number,
        old_status: existing.status,
        new_status: args.status,
      }
    }
  },

  {
    name: 'dispatch_order',
    description: 'Dispatch an order with Transporter, Bilty / LR Number, Vehicle Number, and Bale Count.',
    parameters: {
      type: 'object',
      properties: {
        order_id:          { type: 'number', description: 'Order ID to dispatch.' },
        transporter_name:  { type: 'string', description: 'Transport company / carrier name.' },
        lr_number:         { type: 'string', description: 'Lorry Receipt / Bilty number.' },
        vehicle_number:    { anyOf: [{ type: 'string' }, { type: 'null' }] },
        driver_name:       { anyOf: [{ type: 'string' }, { type: 'null' }] },
        bale_count:        { anyOf: [{ type: 'number' }, { type: 'null' }] },
        freight_charges:   { anyOf: [{ type: 'number' }, { type: 'null' }] },
        delivery_status:   { anyOf: [{ type: 'string', enum: ['preparing', 'in_transit', 'out_for_delivery', 'delivered', 'returned'] }, { type: 'null' }] },
        expected_delivery: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'YYYY-MM-DD' },
        notes:             { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: ['order_id', 'transporter_name', 'lr_number']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const conn = await db.getConnection()
      try {
        await conn.beginTransaction()
        const [order] = await conn.query(
          `SELECT order_id, order_number, status FROM orders WHERE order_id = ? AND organization_id = ? FOR UPDATE`,
          [args.order_id, orgId]
        )
        if (!order) { await conn.rollback(); return { error: `Order #${args.order_id} not found.` } }

        const dDate = new Date().toISOString().slice(0, 10)
        const deliveryStatus = args.delivery_status || 'in_transit'
        const [existing] = await conn.query(
          `SELECT dispatch_id FROM dispatches WHERE order_id = ? AND organization_id = ? LIMIT 1`,
          [args.order_id, orgId]
        )

        let dispatchId
        if (existing) {
          dispatchId = existing.dispatch_id
          await conn.query(
            `UPDATE dispatches
             SET transporter_name = ?, lr_number = ?, vehicle_number = COALESCE(?, vehicle_number),
                 driver_name = COALESCE(?, driver_name), tracking_number = COALESCE(?, tracking_number),
                 bale_count = COALESCE(?, bale_count), freight_charges = COALESCE(?, freight_charges),
                 dispatch_date = ?, expected_delivery = COALESCE(?, expected_delivery),
                 delivery_status = ?, notes = COALESCE(?, notes), updated_at = NOW()
             WHERE dispatch_id = ? AND organization_id = ?`,
            [
              args.transporter_name.trim(), args.lr_number.trim(),
              args.vehicle_number?.trim() || null, args.driver_name?.trim() || null,
              args.lr_number.trim(),
              args.bale_count != null ? Number(args.bale_count) : null,
              args.freight_charges != null ? Number(args.freight_charges) : null,
              dDate, args.expected_delivery || null, deliveryStatus, args.notes?.trim() || null,
              dispatchId, orgId
            ]
          )
        } else {
          const ins = await conn.query(
            `INSERT INTO dispatches
                (organization_id, order_id, transporter_name, lr_number, vehicle_number,
                 driver_name, tracking_number, bale_count, freight_charges,
                 dispatch_date, expected_delivery, delivery_status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              orgId, args.order_id, args.transporter_name.trim(), args.lr_number.trim(),
              args.vehicle_number?.trim() || null, args.driver_name?.trim() || null,
              args.lr_number.trim(),
              args.bale_count != null ? Number(args.bale_count) : null,
              Number(args.freight_charges || 0), dDate, args.expected_delivery || null,
              deliveryStatus, args.notes?.trim() || null
            ]
          )
          dispatchId = Number(ins.insertId)
        }

        const nextOrderStatus =
          deliveryStatus === 'delivered' ? 'delivered' :
          deliveryStatus === 'preparing' ? (order.status === 'confirmed' ? 'packed' : order.status) :
          'dispatched'
        await conn.query(
          `UPDATE orders SET status = ?, updated_at = NOW() WHERE order_id = ? AND organization_id = ?`,
          [nextOrderStatus, args.order_id, orgId]
        )
        await conn.commit()
        return {
          success: true,
          dispatch_id: dispatchId,
          order_id: args.order_id,
          order_number: order.order_number,
          order_status: nextOrderStatus,
          transporter_name: args.transporter_name.trim(),
          lr_number: args.lr_number.trim(),
        }
      } catch (err) {
        await conn.rollback()
        return { error: err.message }
      } finally {
        conn.release()
      }
    }
  },

  {
    name: 'generate_tax_invoice',
    description: 'Generate a formal GST/VAT Tax Invoice (with dynamic org tax rate and currency) for an order_id or accepted quotation_id.',
    parameters: {
      type: 'object',
      properties: {
        order_id:     { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Order ID to invoice.' },
        quotation_id: { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Accepted quotation ID if order_id not supplied.' },
        credit_days:  { anyOf: [{ type: 'number' }, { type: 'null' }] },
        notes:        { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: []
    },
    execute: async (args, db) => {
      if (!args.order_id && !args.quotation_id) {
        return { error: 'Either order_id or quotation_id is required.' }
      }
      const orgId = getOrgId(1)
      const conn = await db.getConnection()
      try {
        await conn.beginTransaction()
        let targetOrderId = args.order_id ? Number(args.order_id) : null
        if (!targetOrderId && args.quotation_id) {
          const [q] = await conn.query(
            `SELECT quotation_id, status FROM quotations WHERE quotation_id = ? AND organization_id = ?`,
            [args.quotation_id, orgId]
          )
          if (!q) { await conn.rollback(); return { error: `Quotation #${args.quotation_id} not found.` } }
          if (q.status !== 'accepted') {
            await conn.rollback()
            return { error: 'Quotation must be accepted before generating an invoice.' }
          }
          const { order } = await ensureOrderForQuotation(conn, orgId, q.quotation_id)
          targetOrderId = order.order_id
        }

        const [ord] = await conn.query(
          `SELECT o.*, q.total_amount AS quotation_amount
           FROM orders o
           LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
           WHERE o.order_id = ? AND o.organization_id = ?`,
          [targetOrderId, orgId]
        )
        if (!ord) { await conn.rollback(); return { error: `Order #${targetOrderId} not found.` } }

        let retailerId = ord.retailer_id || null
        if (!retailerId && ord.customer_id) {
          const matched = await findRetailerForCustomer(conn, orgId, ord.customer_id)
          retailerId = matched?.retailer_id || null
        }

        const { invoice, created } = await createInvoiceForSource(conn, orgId, {
          orderId: targetOrderId,
          retailerId,
          customerId: ord.customer_id || null,
          subtotal: Number(ord.quotation_amount || 0),
          creditDays: args.credit_days ?? undefined,
          notes: args.notes || undefined,
          updateRetailerBalance: true,
        })
        await conn.commit()
        return { success: true, created, invoice }
      } catch (err) {
        await conn.rollback()
        return { error: err.message }
      } finally {
        conn.release()
      }
    }
  }
]
