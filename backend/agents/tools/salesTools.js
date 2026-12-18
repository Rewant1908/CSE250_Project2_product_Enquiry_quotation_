// backend/agents/tools/salesTools.js
// Real DB schema for transactions (verified from memoryManager + sales route):
//   TABLE: transactions
//     transaction_id, retailer_id, than_id, price, quantity,
//     margin, payment_method, discount, created_at
//   NO: total_amount, transaction_type, transaction_date,
//       payment_status, amount_paid, product_id
//
//   TABLE: retailers
//     retailer_id, shop_name, market_location, payment_pattern,
//     outstanding_balance, preferred_price_segment, is_deleted
//   NO: name, city, phone, credit_limit, status columns

import { getOrgId } from '../../tenantContext.js'

export const salesTools = [
  {
    name: 'get_sales_summary',
    description:
      'Returns total revenue, units sold, and transaction count for a given period. ' +
      'Use when asked for weekly/monthly sales summary, total revenue, or sales performance.',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'this_week', 'this_month', 'last_month', 'last_30_days', 'last_90_days'],
          description: 'Time period for the summary.',
        },
      },
      required: ['period'],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const periodMap = {
        today:        'DATE(created_at) = CURDATE()',
        this_week:    'YEARWEEK(created_at, 1) = YEARWEEK(NOW(), 1)',
        this_month:   'MONTH(created_at) = MONTH(NOW()) AND YEAR(created_at) = YEAR(NOW())',
        last_month:   'MONTH(created_at) = MONTH(NOW() - INTERVAL 1 MONTH) AND YEAR(created_at) = YEAR(NOW() - INTERVAL 1 MONTH)',
        last_30_days: 'created_at >= NOW() - INTERVAL 30 DAY',
        last_90_days: 'created_at >= NOW() - INTERVAL 90 DAY',
      }
      const condition = periodMap[args.period] || periodMap['this_month']
      const rows = await db.query(
        `SELECT COUNT(*)                            AS transaction_count,
                ROUND(SUM(price * quantity), 2)     AS total_revenue,
                SUM(quantity)                       AS total_units_sold,
                ROUND(AVG(price * quantity), 2)     AS avg_transaction_value,
                ROUND(SUM(margin * quantity), 2)    AS total_margin
         FROM   transactions
         WHERE  organization_id = ? AND (${condition})`,
        [orgId]
      )
      return { period: args.period, summary: rows[0] }
    },
  },

  {
    name: 'get_top_selling_products',
    description:
      'Returns the best-selling products by revenue or quantity. ' +
      'Use when asked what is selling best, top performers, or bestsellers.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of products to return. Default 10.' },
        days:  { type: 'number', description: 'Look-back window in days. Default 30.' },
      },
      required: [],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = args.limit ?? 10
      const days  = args.days  ?? 30
      const rows = await db.query(
        `SELECT p.product_name, p.category,
                SUM(tx.quantity)                   AS total_units_sold,
                ROUND(SUM(tx.price * tx.quantity), 2) AS total_revenue,
                COUNT(tx.transaction_id)           AS transaction_count
         FROM   transactions tx
         JOIN   thans th ON th.than_id = tx.than_id
         JOIN   products p ON p.product_id = th.product_id
         WHERE  tx.organization_id = ? AND tx.created_at >= NOW() - INTERVAL ? DAY
         GROUP  BY p.product_id, p.product_name, p.category
         ORDER  BY total_revenue DESC
         LIMIT  ?`,
        [orgId, days, limit]
      )
      return { top_products: rows, days, limit }
    },
  },

  {
    name: 'get_sales_by_retailer',
    description:
      'Returns sales breakdown per retailer for a given period. ' +
      'Use when asked which retailers are buying most, or retailer-wise revenue.',
    parameters: {
      type: 'object',
      properties: {
        days:  { type: 'number', description: 'Look-back window in days. Default 30.' },
        limit: { type: 'number', description: 'Number of retailers. Default 10.' },
      },
      required: [],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const days  = args.days  ?? 30
      const limit = args.limit ?? 10
      const rows = await db.query(
        `SELECT r.retailer_id, r.shop_name AS retailer_name, r.market_location,
                ROUND(SUM(tx.price * tx.quantity), 2) AS total_purchases,
                COUNT(tx.transaction_id)              AS transaction_count,
                SUM(tx.quantity)                      AS total_units
         FROM   transactions tx
         JOIN   retailers r ON r.retailer_id = tx.retailer_id
         WHERE  tx.organization_id = ? AND tx.created_at >= NOW() - INTERVAL ? DAY
         GROUP  BY r.retailer_id, r.shop_name, r.market_location
         ORDER  BY total_purchases DESC
         LIMIT  ?`,
        [orgId, days, limit]
      )
      return { retailer_sales: rows, days, limit }
    },
  },

  {
    name: 'get_daily_sales_trend',
    description:
      'Returns day-by-day revenue and unit totals for the past N days. ' +
      'Use to identify sales trends, spikes, or slow days.',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of past days to return. Default 14.' },
      },
      required: [],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const days = args.days ?? 14
      const rows = await db.query(
        `SELECT DATE(created_at)                      AS sale_date,
                ROUND(SUM(price * quantity), 2)       AS revenue,
                SUM(quantity)                         AS units_sold,
                COUNT(*)                              AS transactions
         FROM   transactions
         WHERE  organization_id = ? AND created_at >= NOW() - INTERVAL ? DAY
         GROUP  BY sale_date
         ORDER  BY sale_date ASC`,
        [orgId, days]
      )
      return { daily_trend: rows, days }
    },
  },

  {
    name: 'get_outstanding_payments',
    description:
      'Returns retailers with outstanding balance > 0. ' +
      'Use when asked about dues, outstanding payments, or credit exposure.',
    parameters: {
      type: 'object',
      properties: {
        min_amount: { type: 'number', description: 'Minimum outstanding balance to include. Default 0.' },
      },
      required: [],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const minAmount = args.min_amount ?? 0
      const rows = await db.query(
        `SELECT retailer_id, shop_name AS retailer_name,
                market_location, outstanding_balance, payment_pattern
         FROM   retailers
         WHERE  organization_id = ?
           AND  outstanding_balance > ?
           AND  (is_deleted = 0 OR is_deleted IS NULL)
         ORDER  BY outstanding_balance DESC
         LIMIT  50`,
        [orgId, minAmount]
      )
      return { outstanding_payments: rows, count: rows.length }
    },
  },

  {
    name: 'get_tax_register_summary',
    description:
      'Get GST/VAT Sales Tax Register, Purchase Register, Debit Notes, and HSN-wise taxable turnover summary. Optionally filter by from/to dates (YYYY-MM-DD).',
    parameters: {
      type: 'object',
      properties: {
        from: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Start date YYYY-MM-DD' },
        to:   { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'End date YYYY-MM-DD' }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const invClauses = ['inv.organization_id = ?']
      const invParams = [orgId]
      if (args.from) { invClauses.push('inv.invoice_date >= ?'); invParams.push(args.from) }
      if (args.to)   { invClauses.push('inv.invoice_date <= ?'); invParams.push(args.to) }

      const salesRegister = await db.query(
        `SELECT inv.invoice_id, inv.invoice_number, inv.invoice_date,
                COALESCE(r.shop_name, c.customer_name, 'Walk-in') AS party_name,
                r.gst_vat_number,
                inv.subtotal_amount, inv.tax_rate, inv.tax_amount, inv.total_amount, inv.status
         FROM invoices inv
         LEFT JOIN retailers r ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
         LEFT JOIN customers c ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
         WHERE ${invClauses.join(' AND ')}
         ORDER BY inv.invoice_date DESC LIMIT 50`,
        invParams
      )

      const baleClauses = ['b.organization_id = ?']
      const baleParams = [orgId]
      if (args.from) { baleClauses.push('b.arrival_date >= ?'); baleParams.push(args.from) }
      if (args.to)   { baleClauses.push('b.arrival_date <= ?'); baleParams.push(args.to) }

      const purchaseAgg = await db.query(
        `SELECT COALESCE(SUM(b.purchase_cost + COALESCE(b.transport_cost, 0)), 0) AS total_purchases,
                COALESCE(SUM(b.debit_note_amount), 0) AS total_debit_notes
         FROM bales b WHERE ${baleClauses.join(' AND ')}`,
        baleParams
      )

      const hsnSummary = await db.query(
        `SELECT COALESCE(p.hsn_code, 'UNASSIGNED') AS hsn_code,
                COALESCE(p.category, t.fabric_type) AS category,
                ROUND(SUM(tx.quantity), 2) AS meters_sold,
                ROUND(SUM(tx.price * tx.quantity - COALESCE(tx.discount, 0)), 2) AS taxable_value
         FROM transactions tx
         LEFT JOIN products p ON p.product_id = tx.product_id AND p.organization_id = tx.organization_id
         LEFT JOIN thans    t ON t.than_id    = tx.than_id    AND t.organization_id = tx.organization_id
         WHERE tx.organization_id = ?
         GROUP BY COALESCE(p.hsn_code, 'UNASSIGNED'), COALESCE(p.category, t.fabric_type)
         ORDER BY taxable_value DESC LIMIT 20`,
        [orgId]
      )

      const totals = {
        taxable_sales:     Math.round(salesRegister.reduce((s, r) => s + Number(r.subtotal_amount || 0), 0) * 100) / 100,
        tax_collected:     Math.round(salesRegister.reduce((s, r) => s + Number(r.tax_amount || 0), 0) * 100) / 100,
        total_billed:      Math.round(salesRegister.reduce((s, r) => s + Number(r.total_amount || 0), 0) * 100) / 100,
        total_purchases:   Number(purchaseAgg[0]?.total_purchases || 0),
        total_debit_notes: Number(purchaseAgg[0]?.total_debit_notes || 0),
      }
      return { totals, invoice_count: salesRegister.length, hsn_summary: hsnSummary, recent_invoices: salesRegister.slice(0, 15) }
    }
  },

  {
    name: 'get_festival_demand_forecast',
    description:
      'Analyze seasonal and festival textile demand patterns (e.g. Dashain, Tihar, Wedding, Eid) alongside current category stock readiness and supplier delay risk.',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: async (_args, db) => {
      const orgId = getOrgId(1)
      const seasonalSales = await db.query(
        `SELECT COALESCE(tx.season, 'regular')       AS season,
                COALESCE(tx.festival_name, 'General') AS festival_name,
                COALESCE(p.category, t.fabric_type)   AS category,
                COUNT(*)                              AS orders,
                ROUND(SUM(tx.quantity), 2)            AS meters_sold,
                ROUND(SUM(tx.price * tx.quantity - COALESCE(tx.discount, 0)), 2) AS revenue
         FROM transactions tx
         LEFT JOIN products p ON p.product_id = tx.product_id AND p.organization_id = tx.organization_id
         LEFT JOIN thans    t ON t.than_id    = tx.than_id    AND t.organization_id = tx.organization_id
         WHERE tx.organization_id = ?
         GROUP BY COALESCE(tx.season, 'regular'), COALESCE(tx.festival_name, 'General'), COALESCE(p.category, t.fabric_type)
         ORDER BY meters_sold DESC LIMIT 25`,
        [orgId]
      )
      const categoryReadiness = await db.query(
        `SELECT COALESCE(p.category, t.fabric_type) AS category,
                COUNT(DISTINCT t.than_id)           AS active_thans,
                ROUND(COALESCE(SUM(t.remaining_stock), 0), 2) AS remaining_meters,
                MAX(CASE WHEN s.delay_frequency = 'high' THEN 'high'
                         WHEN s.delay_frequency = 'medium' THEN 'medium'
                         ELSE 'low' END)            AS supplier_delay_risk
         FROM thans t
         LEFT JOIN products  p ON p.product_id  = t.product_id  AND p.organization_id = t.organization_id
         LEFT JOIN bales     b ON b.bale_id     = t.bale_id     AND b.organization_id = t.organization_id
         LEFT JOIN suppliers s ON s.supplier_id = b.supplier_id AND s.organization_id = t.organization_id
         WHERE t.organization_id = ? AND t.remaining_stock > 0
         GROUP BY COALESCE(p.category, t.fabric_type)
         ORDER BY remaining_meters ASC`,
        [orgId]
      )
      return { seasonal_sales: seasonalSales, category_readiness: categoryReadiness }
    }
  }
]
