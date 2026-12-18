import express from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { cache } from '../middleware/cacheMiddleware.js';
import { getOrgId } from '../tenantContext.js';

const router = express.Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ── GET /api/analytics/top-retailers ─────────────────────────────────────────
router.get('/top-retailers',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:top-retailers', 120),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT
                    r.retailer_id,
                    r.shop_name,
                    r.market_location,
                    r.payment_pattern,
                    r.outstanding_balance,
                    r.preferred_categories,
                    COUNT(tx.transaction_id)                               AS order_count,
                    COALESCE(SUM(tx.quantity), 0)                          AS meters_bought,
                    COALESCE(SUM(tx.price * tx.quantity - tx.discount), 0) AS revenue,
                    COALESCE(SUM(tx.margin), 0)                            AS margin,
                    ROUND(
                        COALESCE(SUM(tx.margin), 0) /
                        NULLIF(COALESCE(SUM(tx.price * tx.quantity - tx.discount), 0), 0) * 100,
                        1
                    ) AS margin_pct
                 FROM retailers r
                 LEFT JOIN transactions tx ON r.retailer_id = tx.retailer_id AND tx.organization_id = r.organization_id
                 WHERE r.organization_id = ?
                 GROUP BY
                    r.retailer_id, r.shop_name, r.market_location, r.payment_pattern,
                    r.outstanding_balance, r.preferred_categories
                 HAVING revenue > 0
                 ORDER BY revenue DESC
                 LIMIT 10`,
                [orgId]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/margin-per-supplier ─────────────────────────────────
router.get('/margin-per-supplier',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:margin-per-supplier', 120),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT
                    s.supplier_id,
                    s.supplier_name,
                    s.quality_rating,
                    s.delay_frequency,
                    s.trend_alignment,
                    COUNT(DISTINCT b.bale_id)     AS bales_received,
                    COUNT(DISTINCT t.than_id)     AS thans_created,
                    COALESCE(SUM(tx.quantity), 0) AS meters_sold,
                    COALESCE(SUM(tx.margin), 0)   AS realized_margin,
                    ROUND(
                        COALESCE(SUM(tx.margin), 0) /
                        NULLIF(COALESCE(SUM(tx.quantity), 0), 0),
                        2
                    ) AS margin_per_meter,
                    ROUND(
                        COALESCE(SUM(tx.margin), 0) /
                        NULLIF(COALESCE(SUM(tx.margin), 0) + COALESCE(SUM(t.remaining_stock * t.cost_per_meter), 0), 0) * 100,
                        1
                    ) AS capital_efficiency_pct
                 FROM suppliers s
                 LEFT JOIN bales b ON s.supplier_id = b.supplier_id AND b.organization_id = s.organization_id
                 LEFT JOIN thans t ON b.bale_id = t.bale_id AND t.organization_id = s.organization_id
                 LEFT JOIN (
                    SELECT than_id,
                           SUM(quantity) AS quantity,
                           SUM(margin)   AS margin
                    FROM transactions
                    WHERE organization_id = ?
                    GROUP BY than_id
                 ) tx ON t.than_id = tx.than_id
                 WHERE s.organization_id = ?
                 GROUP BY
                    s.supplier_id, s.supplier_name, s.quality_rating,
                    s.delay_frequency, s.trend_alignment
                 ORDER BY realized_margin DESC`,
                [orgId, orgId]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/margin-per-retailer ─────────────────────────────────
router.get('/margin-per-retailer',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:margin-per-retailer', 120),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT
                    r.retailer_id,
                    r.shop_name,
                    r.market_location,
                    r.payment_pattern,
                    r.outstanding_balance,
                    r.preferred_categories,
                    COUNT(tx.transaction_id)                               AS order_count,
                    COALESCE(SUM(tx.quantity), 0)                          AS meters_bought,
                    COALESCE(SUM(tx.price * tx.quantity - tx.discount), 0) AS revenue,
                    COALESCE(SUM(tx.margin), 0)                            AS total_margin,
                    ROUND(
                        COALESCE(SUM(tx.margin), 0) /
                        NULLIF(COUNT(tx.transaction_id), 0),
                        2
                    ) AS avg_margin_per_order,
                    ROUND(
                        COALESCE(SUM(tx.margin), 0) /
                        NULLIF(COALESCE(SUM(tx.price * tx.quantity - tx.discount), 0), 0) * 100,
                        1
                    ) AS margin_pct
                 FROM retailers r
                 LEFT JOIN transactions tx ON r.retailer_id = tx.retailer_id AND tx.organization_id = r.organization_id
                 WHERE r.organization_id = ?
                 GROUP BY
                    r.retailer_id, r.shop_name, r.market_location, r.payment_pattern,
                    r.outstanding_balance, r.preferred_categories
                 HAVING revenue > 0
                 ORDER BY total_margin DESC
                 LIMIT 15`,
                [orgId]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/bale-performance ─────────────────────────────────────
router.get('/bale-performance',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:bale-performance', 120),
    async (req, res) => {
        const mode     = req.query.mode === 'worst' ? 'worst' : 'best';
        const limit    = Math.min(parseInt(req.query.limit || '5', 10), 20);
        const orderDir = mode === 'best' ? 'DESC' : 'ASC';
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT
                    b.bale_id,
                    b.bale_code,
                    b.arrival_date,
                    s.supplier_name,
                    COUNT(DISTINCT t.than_id)               AS than_count,
                    COALESCE(SUM(tx.quantity), 0)           AS meters_sold,
                    COALESCE(SUM(t.remaining_stock), 0)     AS meters_remaining,
                    COALESCE(SUM(tx.revenue_tx), 0)         AS revenue,
                    COALESCE(SUM(tx.margin), 0)             AS total_margin,
                    ROUND(
                        COALESCE(SUM(tx.margin), 0) /
                        NULLIF(COALESCE(SUM(tx.revenue_tx), 0), 0) * 100,
                        1
                    ) AS margin_pct,
                    ROUND(
                        COALESCE(SUM(tx.quantity), 0) /
                        NULLIF(COALESCE(SUM(tx.quantity), 0) + COALESCE(SUM(t.remaining_stock), 0), 0) * 100,
                        1
                    ) AS sell_through_pct,
                    DATEDIFF(CURDATE(), DATE(b.arrival_date)) AS days_since_arrival
                 FROM bales b
                 LEFT JOIN suppliers s  ON b.supplier_id = s.supplier_id AND s.organization_id = b.organization_id
                 LEFT JOIN thans t      ON t.bale_id     = b.bale_id AND t.organization_id = b.organization_id
                 LEFT JOIN (
                    SELECT than_id,
                           SUM(quantity)                    AS quantity,
                           SUM(margin)                      AS margin,
                           SUM(price * quantity - discount) AS revenue_tx
                    FROM transactions
                    WHERE organization_id = ?
                    GROUP BY than_id
                 ) tx ON t.than_id = tx.than_id
                 WHERE b.organization_id = ?
                 GROUP BY b.bale_id, b.bale_code, b.arrival_date, s.supplier_name
                 HAVING meters_sold > 0
                 ORDER BY total_margin ${orderDir}
                 LIMIT ?`,
                [orgId, orgId, limit]
            );
            res.json({ mode, rows });
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/payment-aging ─────────────────────────────────────────
router.get('/payment-aging',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:payment-aging', 120),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            // Bucket unpaid transactions per retailer by days since transaction_date
            const rows = await conn.query(
                `SELECT
                    r.retailer_id,
                    r.shop_name,
                    r.market_location,
                    r.payment_pattern,
                    r.outstanding_balance,
                    COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), tx.transaction_date) <= 30
                                     THEN tx.price * tx.quantity - tx.discount ELSE 0 END), 0) AS bucket_0_30,
                    COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), tx.transaction_date) BETWEEN 31 AND 60
                                     THEN tx.price * tx.quantity - tx.discount ELSE 0 END), 0) AS bucket_31_60,
                    COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), tx.transaction_date) > 60
                                     THEN tx.price * tx.quantity - tx.discount ELSE 0 END), 0) AS bucket_60_plus,
                    COUNT(CASE WHEN tx.payment_status = 'unpaid' THEN 1 END)                    AS unpaid_count,
                    MAX(tx.transaction_date)                                                    AS last_transaction
                 FROM retailers r
                 LEFT JOIN transactions tx
                        ON r.retailer_id = tx.retailer_id
                       AND tx.organization_id = r.organization_id
                       AND tx.payment_status IN ('unpaid', 'partial')
                 WHERE r.organization_id = ?
                 GROUP BY r.retailer_id, r.shop_name, r.market_location,
                          r.payment_pattern, r.outstanding_balance
                 HAVING r.outstanding_balance > 0 OR unpaid_count > 0
                 ORDER BY r.outstanding_balance DESC`,
                [orgId]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/monthly-pnl ────────────────────────────────────
router.get('/monthly-pnl',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:monthly-pnl', 120),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT
                    DATE_FORMAT(transaction_date, '%Y-%m') AS month,
                    COUNT(*)                               AS transactions,
                    COALESCE(SUM(price * quantity - discount), 0) AS revenue,
                    COALESCE(SUM(cost_per_meter_at_sale * quantity), 0) AS cogs,
                    COALESCE(SUM(margin), 0)               AS gross_profit,
                    ROUND(
                        COALESCE(SUM(margin), 0) /
                        NULLIF(COALESCE(SUM(price * quantity - discount), 0), 0) * 100,
                        1
                    ) AS margin_pct
                 FROM transactions
                 WHERE organization_id = ? AND transaction_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH)
                 GROUP BY DATE_FORMAT(transaction_date, '%Y-%m')
                 ORDER BY month ASC`,
                [orgId]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/dead-stock-by-location ─────────────────────────────
router.get('/dead-stock-by-location',
    checkPermission('VIEW_OPERATIONS'),
    cache('analytics:dead-stock-by-location', 120),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT
                    COALESCE(t.warehouse_location, 'Unassigned') AS location,
                    COUNT(*)                                      AS than_count,
                    SUM(t.remaining_stock)                        AS total_meters,
                    SUM(t.remaining_stock * t.cost_per_meter)     AS locked_capital,
                    AVG(DATEDIFF(CURDATE(),
                        COALESCE(
                            (SELECT MAX(im.movement_date)
                             FROM inventory_movements im
                             WHERE im.than_id = t.than_id
                               AND im.movement_type = 'stock_out'
                               AND im.organization_id = t.organization_id),
                            b.arrival_date
                        )
                    ))                                            AS avg_idle_days
                 FROM thans t
                 JOIN bales b ON t.bale_id = b.bale_id AND b.organization_id = t.organization_id
                 WHERE t.organization_id = ?
                   AND t.remaining_stock > 0
                   AND t.movement_speed IN ('slow', 'dead')
                 GROUP BY COALESCE(t.warehouse_location, 'Unassigned')
                 ORDER BY locked_capital DESC`,
                [orgId]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/tax-register — Sales GST/VAT Register, HSN & Purchase Register ──
router.get('/tax-register',
    checkPermission('VIEW_OPERATIONS'),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            const { from, to } = req.query;
            conn = await pool.getConnection();

            const invClauses = ['inv.organization_id = ?'];
            const invParams = [orgId];
            if (from) { invClauses.push('inv.invoice_date >= ?'); invParams.push(from); }
            if (to)   { invClauses.push('inv.invoice_date <= ?'); invParams.push(to); }

            const salesRegister = await conn.query(
                `SELECT inv.invoice_id, inv.invoice_number, inv.invoice_date, inv.due_date,
                        COALESCE(r.shop_name, c.customer_name, 'Walk-in') AS party_name,
                        r.gst_vat_number,
                        inv.subtotal_amount, inv.tax_rate, inv.tax_amount, inv.total_amount,
                        inv.amount_paid, inv.status
                 FROM invoices inv
                 LEFT JOIN retailers r ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
                 LEFT JOIN customers c ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
                 WHERE ${invClauses.join(' AND ')}
                 ORDER BY inv.invoice_date DESC, inv.invoice_id DESC
                 LIMIT 300`,
                invParams
            );

            const baleClauses = ['b.organization_id = ?'];
            const baleParams = [orgId];
            if (from) { baleClauses.push('b.arrival_date >= ?'); baleParams.push(from); }
            if (to)   { baleClauses.push('b.arrival_date <= ?'); baleParams.push(to); }

            const purchaseRegister = await conn.query(
                `SELECT b.bale_id, b.bale_code, b.arrival_date, b.purchase_invoice,
                        b.fabric_category, b.purchase_cost, b.transport_cost,
                        b.debit_note_amount, b.short_meters, b.status,
                        s.supplier_name
                 FROM bales b
                 LEFT JOIN suppliers s ON s.supplier_id = b.supplier_id AND s.organization_id = b.organization_id
                 WHERE ${baleClauses.join(' AND ')}
                 ORDER BY b.arrival_date DESC, b.bale_id DESC
                 LIMIT 300`,
                baleParams
            );

            const hsnSummary = await conn.query(
                `SELECT COALESCE(p.hsn_code, 'UNASSIGNED')        AS hsn_code,
                        COALESCE(p.category, t.fabric_type)       AS category,
                        COUNT(tx.transaction_id)                  AS txn_count,
                        ROUND(SUM(tx.quantity), 2)                AS meters_sold,
                        ROUND(SUM(tx.price * tx.quantity - tx.discount), 2) AS taxable_value
                 FROM transactions tx
                 LEFT JOIN products p ON p.product_id = tx.product_id AND p.organization_id = tx.organization_id
                 LEFT JOIN thans    t ON t.than_id    = tx.than_id    AND t.organization_id = tx.organization_id
                 WHERE tx.organization_id = ?
                 GROUP BY COALESCE(p.hsn_code, 'UNASSIGNED'), COALESCE(p.category, t.fabric_type)
                 ORDER BY taxable_value DESC`,
                [orgId]
            );

            const totals = {
                taxable_sales:     Math.round(salesRegister.reduce((s, r) => s + Number(r.subtotal_amount || 0), 0) * 100) / 100,
                tax_collected:     Math.round(salesRegister.reduce((s, r) => s + Number(r.tax_amount || 0), 0) * 100) / 100,
                total_billed:      Math.round(salesRegister.reduce((s, r) => s + Number(r.total_amount || 0), 0) * 100) / 100,
                total_purchases:   Math.round(purchaseRegister.reduce((s, b) => s + Number(b.purchase_cost || 0) + Number(b.transport_cost || 0), 0) * 100) / 100,
                total_debit_notes: Math.round(purchaseRegister.reduce((s, b) => s + Number(b.debit_note_amount || 0), 0) * 100) / 100,
            };

            res.json({ salesRegister, purchaseRegister, hsnSummary, totals });
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

// ── GET /api/analytics/festival-forecast — Seasonal Demand & Reorder Lead Signals ──
router.get('/festival-forecast',
    checkPermission('VIEW_OPERATIONS'),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();

            const seasonalSales = await conn.query(
                `SELECT COALESCE(tx.season, 'regular')           AS season,
                        COALESCE(tx.festival_name, 'General')     AS festival_name,
                        COALESCE(p.category, t.fabric_type)       AS category,
                        COUNT(*)                                  AS orders,
                        ROUND(SUM(tx.quantity), 2)                AS meters_sold,
                        ROUND(SUM(tx.price * tx.quantity - tx.discount), 2) AS revenue,
                        ROUND(SUM(tx.margin), 2)                  AS total_margin
                 FROM transactions tx
                 LEFT JOIN products p ON p.product_id = tx.product_id AND p.organization_id = tx.organization_id
                 LEFT JOIN thans    t ON t.than_id    = tx.than_id    AND t.organization_id = tx.organization_id
                 WHERE tx.organization_id = ?
                 GROUP BY COALESCE(tx.season, 'regular'),
                          COALESCE(tx.festival_name, 'General'),
                          COALESCE(p.category, t.fabric_type)
                 ORDER BY meters_sold DESC
                 LIMIT 40`,
                [orgId]
            );

            const categoryReadiness = await conn.query(
                `SELECT COALESCE(p.category, t.fabric_type) AS category,
                        COUNT(DISTINCT t.than_id)           AS active_thans,
                        ROUND(COALESCE(SUM(t.remaining_stock), 0), 2) AS remaining_meters,
                        MAX(CASE WHEN s.delay_frequency = 'high' THEN 'high'
                                 WHEN s.delay_frequency = 'medium' THEN 'medium'
                                 ELSE 'low' END)            AS supplier_delay_risk
                 FROM thans t
                 LEFT JOIN products p  ON p.product_id  = t.product_id AND p.organization_id = t.organization_id
                 LEFT JOIN bales b     ON b.bale_id     = t.bale_id    AND b.organization_id = t.organization_id
                 LEFT JOIN suppliers s ON s.supplier_id = b.supplier_id AND s.organization_id = t.organization_id
                 WHERE t.organization_id = ? AND t.remaining_stock > 0
                 GROUP BY COALESCE(p.category, t.fabric_type)
                 ORDER BY remaining_meters ASC`,
                [orgId]
            );

            res.json({ seasonalSales, categoryReadiness });
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

export default router;
