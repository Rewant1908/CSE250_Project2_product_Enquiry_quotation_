// backend/agents/tools/quotationTools.js
// NULL SAFETY: All optional params use anyOf:[type, null].

import { getOrgId } from '../../tenantContext.js'
import { ensureOrderForQuotation } from '../../services/orderToCashService.js'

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
        `SELECT qi.*, t.fabric_type, t.color, t.design, p.product_name
         FROM quotation_items qi
         JOIN thans t ON t.than_id = qi.than_id
         JOIN products p ON p.product_id = t.product_id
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
  }
]
