// backend/agents/tools/transactionTools.js
// Real DB schema for transactions:
//   TABLE: transactions
//     transaction_id, retailer_id, than_id, price, quantity,
//     margin, payment_method, discount, created_at
//
// NULL SAFETY: All optional params use anyOf:[type, null].

import { getOrgId } from '../../tenantContext.js'
import { recordPaymentOnInvoice } from '../../services/orderToCashService.js'

export const transactionTools = [
  {
    name: 'get_recent_transactions',
    description:
      'Returns recent sales transactions. Optionally filter by retailer or than. ' +
      'Use when asked about recent sales, what was sold, or transaction history.',
    parameters: {
      type: 'object',
      properties: {
        retailer_id: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Filter by retailer. Pass null to get all retailers.'
        },
        than_id: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Filter by specific than/bale. Pass null for all.'
        },
        limit: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Max records. Default 20.'
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = (args.limit != null) ? args.limit : 20
      const where = ['tx.organization_id = ?']
      const params = [orgId]
      if (args.retailer_id != null) { where.push('tx.retailer_id = ?'); params.push(args.retailer_id) }
      if (args.than_id     != null) { where.push('tx.than_id = ?');     params.push(args.than_id)     }
      const whereClause = `WHERE ${where.join(' AND ')}`
      params.push(limit)
      const rows = await db.query(
        `SELECT tx.transaction_id, tx.price, tx.quantity, tx.margin,
                tx.payment_method, tx.discount, tx.created_at,
                r.shop_name, r.market_location,
                t.fabric_type, t.color, t.design,
                p.product_name, p.category
         FROM transactions tx
         JOIN retailers r ON r.retailer_id = tx.retailer_id
         JOIN thans t     ON t.than_id     = tx.than_id
         JOIN products p  ON p.product_id  = t.product_id
         ${whereClause}
         ORDER BY tx.created_at DESC
         LIMIT ?`,
        params
      )
      return { transactions: rows, count: rows.length }
    }
  },

  {
    name: 'get_outstanding_balances',
    description:
      'Returns retailers with outstanding (unpaid) balances, sorted by amount descending. ' +
      'Use when asked about overdue payments, who owes money, or receivables.',
    parameters: {
      type: 'object',
      properties: {
        min_balance: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Minimum outstanding_balance to include. Default 1.'
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const min = (args.min_balance != null) ? args.min_balance : 1
      const rows = await db.query(
        `SELECT r.retailer_id, r.shop_name, r.market_location,
                r.outstanding_balance, r.payment_pattern
         FROM retailers r
         WHERE r.outstanding_balance >= ? AND r.is_deleted = 0 AND r.organization_id = ?
         ORDER BY r.outstanding_balance DESC
         LIMIT 50`,
        [min, orgId]
      )
      const total = rows.reduce((s, r) => s + Number(r.outstanding_balance), 0)
      return { retailers_with_dues: rows, count: rows.length, total_outstanding: total }
    }
  },

  {
    name: 'record_payment',
    description:
      'Record a payment received from a retailer (reduces outstanding_balance). ' +
      'Use when user says retailer paid, record payment, or settle balance.',
    parameters: {
      type: 'object',
      properties: {
        retailer_id:    { type: 'number' },
        amount:         { type: 'number' },
        payment_method: {
          anyOf: [{ type: 'string' }, { type: 'null' }],
          description: 'cash | upi | bank_transfer | cheque. Default cash.'
        },
        notes: {
          anyOf: [{ type: 'string' }, { type: 'null' }],
          description: 'Optional payment notes.'
        }
      },
      required: ['retailer_id', 'amount']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [retailer] = await db.query(
        'SELECT retailer_id, shop_name, outstanding_balance FROM retailers WHERE retailer_id = ? AND is_deleted = 0 AND organization_id = ?',
        [args.retailer_id, orgId]
      )
      if (!retailer) return { error: `Retailer #${args.retailer_id} not found.` }
      const newBalance = Math.max(0, Number(retailer.outstanding_balance) - Number(args.amount))
      await db.query(
        'UPDATE retailers SET outstanding_balance = ? WHERE retailer_id = ? AND organization_id = ?',
        [newBalance, args.retailer_id, orgId]
      )
      return {
        success: true,
        retailer_id: args.retailer_id,
        shop_name: retailer.shop_name,
        amount_received: args.amount,
        old_balance: Number(retailer.outstanding_balance),
        new_balance: newBalance
      }
    }
  },

  {
    name: 'get_margin_analysis',
    description:
      'Returns margin analysis grouped by product category over a time period. ' +
      'Use when asked about profitability, margins, or which products make more money.',
    parameters: {
      type: 'object',
      properties: {
        days: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Look-back window in days. Default 30.'
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const days = (args.days != null) ? args.days : 30
      const rows = await db.query(
        `SELECT p.category,
                COUNT(tx.transaction_id)               AS transactions,
                SUM(tx.quantity)                       AS units_sold,
                ROUND(SUM(tx.price * tx.quantity), 2)  AS revenue,
                ROUND(SUM(tx.margin * tx.quantity), 2) AS total_margin,
                ROUND(AVG(tx.margin), 2)               AS avg_margin_per_m,
                ROUND(
                  100 * SUM(tx.margin * tx.quantity) /
                  NULLIF(SUM(tx.price * tx.quantity), 0)
                , 1)                                   AS margin_pct
         FROM transactions tx
         JOIN thans t    ON t.than_id    = tx.than_id
         JOIN products p ON p.product_id = t.product_id
         WHERE tx.organization_id = ? AND tx.created_at >= NOW() - INTERVAL ? DAY
         GROUP BY p.category
         ORDER BY total_margin DESC`,
        [orgId, days]
      )
      return { margin_analysis: rows, period_days: days }
    }
  },

  {
    name: 'list_invoices',
    description: 'List tax invoices with status, due date, amount paid, and balance due. Filter optionally by status (unpaid, partial, paid, overdue).',
    parameters: {
      type: 'object',
      properties: {
        status: {
          anyOf: [{ type: 'string', enum: ['unpaid', 'partial', 'paid', 'overdue'] }, { type: 'null' }]
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = args.status === 'overdue'
        ? await db.query(
            `SELECT inv.invoice_id, inv.invoice_number, inv.invoice_date, inv.due_date,
                    inv.total_amount, inv.amount_paid,
                    GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                    COALESCE(r.shop_name, c.customer_name, 'Walk-in') AS party_name
             FROM invoices inv
             LEFT JOIN retailers r ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
             LEFT JOIN customers c ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
             WHERE inv.organization_id = ? AND inv.status <> 'paid' AND inv.due_date < CURDATE()
             ORDER BY inv.due_date ASC LIMIT 30`,
            [orgId]
          )
        : args.status
          ? await db.query(
              `SELECT inv.invoice_id, inv.invoice_number, inv.invoice_date, inv.due_date,
                      inv.total_amount, inv.amount_paid, inv.status,
                      GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                      COALESCE(r.shop_name, c.customer_name, 'Walk-in') AS party_name
               FROM invoices inv
               LEFT JOIN retailers r ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
               LEFT JOIN customers c ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
               WHERE inv.organization_id = ? AND inv.status = ?
               ORDER BY inv.invoice_date DESC LIMIT 30`,
              [orgId, args.status]
            )
          : await db.query(
              `SELECT inv.invoice_id, inv.invoice_number, inv.invoice_date, inv.due_date,
                      inv.total_amount, inv.amount_paid, inv.status,
                      GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                      COALESCE(r.shop_name, c.customer_name, 'Walk-in') AS party_name
               FROM invoices inv
               LEFT JOIN retailers r ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
               LEFT JOIN customers c ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
               WHERE inv.organization_id = ?
               ORDER BY inv.invoice_date DESC LIMIT 30`,
              [orgId]
            )
      return { invoices: rows, count: rows.length }
    }
  },

  {
    name: 'collect_invoice_payment',
    description: 'Record a partial or full payment against an invoice_id and reduce the retailer outstanding balance.',
    parameters: {
      type: 'object',
      properties: {
        invoice_id:       { type: 'number', description: 'Invoice ID to settle.' },
        amount_paid:      { type: 'number', description: 'Amount collected.' },
        mode:             { anyOf: [{ type: 'string', enum: ['cash', 'bank', 'upi', 'cheque', 'mixed'] }, { type: 'null' }] },
        reference_number: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        notes:            { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: ['invoice_id', 'amount_paid']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const conn = await db.getConnection()
      try {
        await conn.beginTransaction()
        const res = await recordPaymentOnInvoice(conn, orgId, args.invoice_id, {
          amount_paid: args.amount_paid,
          mode: args.mode || 'cash',
          reference_number: args.reference_number,
          notes: args.notes
        })
        await conn.commit()
        return { success: true, ...res }
      } catch (err) {
        await conn.rollback()
        return { error: err.message }
      } finally {
        conn.release()
      }
    }
  }
]
