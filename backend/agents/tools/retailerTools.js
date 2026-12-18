// backend/agents/tools/retailerTools.js
// NULL SAFETY: All optional params use anyOf:[type, null].

import { getOrgId } from '../../tenantContext.js'

export const retailerTools = [
  {
    name: 'list_retailers',
    description:
      'List all active retailers. Optionally filter by market location or payment pattern. ' +
      'Use when asked about retailers, shops, customers, or market coverage.',
    parameters: {
      type: 'object',
      properties: {
        location: {
          anyOf: [{ type: 'string' }, { type: 'null' }],
          description: 'Filter by market_location. Pass null to list all locations.'
        },
        payment_pattern: {
          anyOf: [
            { type: 'string', enum: ['cash', 'credit', 'mixed'] },
            { type: 'null' }
          ],
          description: 'Filter by payment pattern. Pass null for all.'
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
      const where = ['r.is_deleted = 0', 'r.organization_id = ?']
      const params = [orgId]
      if (args.location && typeof args.location === 'string') {
        where.push('r.market_location LIKE ?')
        params.push(`%${args.location}%`)
      }
      if (args.payment_pattern && typeof args.payment_pattern === 'string') {
        where.push('r.payment_pattern = ?')
        params.push(args.payment_pattern)
      }
      params.push(limit)
      const rows = await db.query(
        `SELECT r.retailer_id, r.shop_name, r.market_location,
                r.payment_pattern, r.outstanding_balance,
                r.credit_limit, r.credit_days, r.gst_vat_number,
                r.preferred_price_segment
         FROM retailers r
         WHERE ${where.join(' AND ')}
         ORDER BY r.shop_name ASC
         LIMIT ?`,
        params
      )
      return { retailers: rows, count: rows.length }
    }
  },

  {
    name: 'get_retailer_detail',
    description: 'Get full details of a specific retailer including outstanding balance.',
    parameters: {
      type: 'object',
      properties: {
        retailer_id: { type: 'number', description: 'The retailer_id to look up.' }
      },
      required: ['retailer_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = await db.query(
        `SELECT r.*, u.username AS assigned_to
         FROM retailers r
         LEFT JOIN users u ON u.user_id = r.assigned_user_id
         WHERE r.retailer_id = ? AND IFNULL(r.is_deleted, 0) = 0 AND r.organization_id = ?`,
        [args.retailer_id, orgId]
      )
      if (!rows.length) return { error: `Retailer #${args.retailer_id} not found.` }
      return { retailer: rows[0] }
    }
  },

  {
    name: 'get_retailer_ledger',
    description: 'Get full retailer credit ledger including credit limit, outstanding balance, available credit, open/paid invoices, and recent payments.',
    parameters: {
      type: 'object',
      properties: {
        retailer_id: { type: 'number', description: 'Retailer ID.' }
      },
      required: ['retailer_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [retailer] = await db.query(
        `SELECT retailer_id, shop_name, contact_person, phone, market_location,
                payment_pattern, outstanding_balance, credit_limit, credit_days, gst_vat_number
         FROM retailers
         WHERE retailer_id = ? AND IFNULL(is_deleted, 0) = 0 AND organization_id = ?`,
        [args.retailer_id, orgId]
      )
      if (!retailer) return { error: `Retailer #${args.retailer_id} not found.` }

      const invoices = await db.query(
        `SELECT invoice_id, invoice_number, invoice_date, due_date,
                total_amount, amount_paid,
                GREATEST(total_amount - amount_paid, 0) AS balance_due,
                CASE WHEN status <> 'paid' AND due_date < CURDATE() THEN 'overdue' ELSE status END AS effective_status
         FROM invoices
         WHERE retailer_id = ? AND organization_id = ?
         ORDER BY invoice_date DESC, invoice_id DESC
         LIMIT 50`,
        [args.retailer_id, orgId]
      )

      const payments = await db.query(
        `SELECT payment_id, invoice_id, amount_paid, payment_date, mode, reference_number
         FROM payments
         WHERE retailer_id = ? AND organization_id = ?
         ORDER BY payment_date DESC, payment_id DESC
         LIMIT 30`,
        [args.retailer_id, orgId]
      )

      const creditLimit = Number(retailer.credit_limit || 0)
      const outstanding = Number(retailer.outstanding_balance || 0)
      return {
        retailer,
        summary: {
          credit_limit: creditLimit,
          outstanding_balance: outstanding,
          available_credit: creditLimit > 0 ? Math.max(0, creditLimit - outstanding) : null,
          credit_days: Number(retailer.credit_days || 30),
        },
        invoices,
        payments,
      }
    }
  }
]
