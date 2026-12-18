/**
 * /api/operations, /api/thans, /api/inventory
 *
 * Phase 7 additions:
 *  1. retailerSignals — affinity_category + affinity_score per retailer
 *  2. seasonalMovement — monthly sold meters + 3-month rolling avg per category
 *  3. recalculateSpeeds() — reads dead_stock_days from app_settings
 */
import express from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { cache } from '../middleware/cacheMiddleware.js';
import { flush } from '../cache.js';
import { DEAD_DAYS } from './sales.js';
import { getDeadStockDays } from './settings.js';
import logger from '../logger.js';
import { getOrgId } from '../tenantContext.js';

const router = express.Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ── GET /api/thans ────────────────────────────────────────────────────────────────────────────────
router.get('/thans',
    checkPermission('VIEW_OPERATIONS'),
    cache((req) => `thans:${JSON.stringify(req.query)}`, 30),
    async (req, res) => {
        const orgId = currentOrgId(req);
        const { fabric_type, color, design, movement_speed, status, min_stock, shade_lot, remnants_only } = req.query;
        const clauses = ['t.organization_id = ?'];
        const params  = [orgId];

        if (fabric_type)    { clauses.push('t.fabric_type    LIKE ?'); params.push(`%${fabric_type}%`); }
        if (color)          { clauses.push('t.color          LIKE ?'); params.push(`%${color}%`); }
        if (design)         { clauses.push('t.design         LIKE ?'); params.push(`%${design}%`); }
        if (shade_lot)      { clauses.push('t.shade_lot      LIKE ?'); params.push(`%${shade_lot}%`); }
        if (movement_speed) { clauses.push('t.movement_speed  = ?');  params.push(movement_speed); }
        if (status)         { clauses.push('t.status          = ?');  params.push(status); }
        if (min_stock)      { clauses.push('t.remaining_stock >= ?'); params.push(Number(min_stock)); }
        if (remnants_only === 'true' || remnants_only === '1') {
            clauses.push('(t.is_remnant = 1 OR (t.remaining_stock > 0 AND t.remaining_stock < 3))');
        }

        const where = `WHERE ${clauses.join(' AND ')}`;
        let conn;
        try {
            conn = await pool.getConnection();
            const rows = await conn.query(
                `SELECT t.than_id, t.than_code, t.bale_id, t.fabric_type, t.color, t.design,
                        t.gsm, t.shade_lot, t.width_inches, t.shrinkage_pct, t.finish_type, t.is_remnant,
                        t.meter_length, t.remaining_stock, t.cost_per_meter,
                        t.selling_price, t.warehouse_location, t.movement_speed, t.status,
                        t.image_url,
                        ROUND(t.selling_price - t.cost_per_meter, 2) AS margin_per_meter,
                        p.product_name, p.category,
                        b.bale_code, b.arrival_date
                 FROM thans t
                 LEFT JOIN products p ON t.product_id = p.product_id AND p.organization_id = t.organization_id
                 LEFT JOIN bales   b ON t.bale_id     = b.bale_id AND b.organization_id = t.organization_id
                 ${where}
                 ORDER BY
                    CASE t.movement_speed
                        WHEN 'fast'   THEN 0
                        WHEN 'medium' THEN 1
                        WHEN 'slow'   THEN 2
                        WHEN 'new'    THEN 3
                        WHEN 'dead'   THEN 4
                    END,
                    t.remaining_stock DESC
                 LIMIT 200`,
                params
            );
            res.json(rows);
        } catch (err) { res.status(500).json({ error: err.message }); }
        finally { if (conn) conn.release(); }
    }
);

// ── POST /api/thans/:id/image ─────────────────────────────────────────────────────────
router.post('/thans/:id/image', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { image_url } = req.body;
    const thanId = Number(req.params.id);
    if (!image_url?.trim()) return res.status(400).json({ error: 'image_url is required' });
    const isUrl    = /^https?:\/\//i.test(image_url);
    const isBase64 = /^data:image\//i.test(image_url);
    if (!isUrl && !isBase64)
        return res.status(400).json({ error: 'image_url must be a https:// URL or data:image/ URI' });
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            'UPDATE thans SET image_url = ? WHERE than_id = ? AND organization_id = ?',
            [image_url.trim(), thanId, orgId]
        );
        if (Number(result.affectedRows) === 0) return res.status(404).json({ error: 'Than not found or access denied' });
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        res.json({ success: true, than_id: thanId, image_url: image_url.trim() });
    } catch (err) {
        logger.error({ err }, '[thans] POST /:id/image');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/operations/thans/:id/movements ───────────────────────────────────
router.get('/thans/:id/movements', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        const thanId = Number(req.params.id);
        conn = await pool.getConnection();
        const [than] = await conn.query(
            `SELECT than_id, than_code, remaining_stock, warehouse_location, status, is_remnant
             FROM thans WHERE than_id = ? AND organization_id = ?`,
            [thanId, orgId]
        );
        if (!than) return res.status(404).json({ error: 'Than not found' });

        const movements = await conn.query(
            `SELECT movement_id, movement_type, quantity, from_location, to_location,
                    reference_type, reference_id, notes, movement_date
             FROM inventory_movements
             WHERE than_id = ? AND organization_id = ?
             ORDER BY movement_date DESC, movement_id DESC
             LIMIT 30`,
            [thanId, orgId]
        );
        res.json({ than, movements });
    } catch (err) {
        logger.error({ err }, '[thans] GET /:id/movements');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/operations/thans/:id/transfer — Rack-to-rack relocation ─────────
router.post('/thans/:id/transfer', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { to_location, notes } = req.body;
    const thanId = Number(req.params.id);
    if (!to_location?.trim()) return res.status(400).json({ error: 'to_location is required' });

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [than] = await conn.query(
            `SELECT than_id, than_code, warehouse_location, remaining_stock
             FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
            [thanId, orgId]
        );
        if (!than) { await conn.rollback(); return res.status(404).json({ error: 'Than not found' }); }

        const fromLoc = than.warehouse_location || null;
        const toLoc = to_location.trim();
        await conn.query(
            `UPDATE thans SET warehouse_location = ?, updated_at = NOW()
             WHERE than_id = ? AND organization_id = ?`,
            [toLoc, thanId, orgId]
        );

        const moveQty = Number(than.remaining_stock) > 0 ? Number(than.remaining_stock) : 1;
        await conn.query(
            `INSERT INTO inventory_movements
                (organization_id, than_id, movement_type, quantity, from_location, to_location,
                 reference_type, reference_id, notes, movement_date)
             VALUES (?, ?, 'transfer', ?, ?, ?, 'rack_transfer', ?, ?, current_timestamp())`,
            [orgId, thanId, moveQty, fromLoc, toLoc, thanId, notes?.trim() || `Moved from ${fromLoc || 'unassigned'} to ${toLoc}`]
        );

        await conn.commit();
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        flush(`t:${orgId}:dashboard`).catch(() => {});
        res.json({ success: true, than_id: thanId, from_location: fromLoc, to_location: toLoc });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[thans] POST /:id/transfer');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/operations/thans/:id/adjust — Shrinkage, damage, audit, remnant ─
router.post('/thans/:id/adjust', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { adjustment_type = 'adjustment', new_stock, deduct_meters, mark_remnant, notes } = req.body;
    const thanId = Number(req.params.id);
    const validTypes = ['adjustment', 'damage', 'return'];
    const dbMoveType = validTypes.includes(adjustment_type) ? adjustment_type : 'adjustment';

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [than] = await conn.query(
            `SELECT than_id, than_code, remaining_stock, warehouse_location, status, is_remnant
             FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
            [thanId, orgId]
        );
        if (!than) { await conn.rollback(); return res.status(404).json({ error: 'Than not found' }); }

        const oldStock = Number(than.remaining_stock);
        let targetStock = oldStock;
        if (deduct_meters !== undefined && deduct_meters !== null && deduct_meters !== '') {
            targetStock = Math.max(0, Math.round((oldStock - Number(deduct_meters)) * 100) / 100);
        } else if (new_stock !== undefined && new_stock !== null && new_stock !== '') {
            targetStock = Math.max(0, Math.round(Number(new_stock) * 100) / 100);
        }

        const delta = Math.round((targetStock - oldStock) * 100) / 100;
        const nextRemnant = mark_remnant !== undefined
            ? (mark_remnant ? 1 : 0)
            : (targetStock > 0 && targetStock < 3 ? 1 : than.is_remnant);

        let nextStatus = than.status;
        if (targetStock <= 0) {
            nextStatus = dbMoveType === 'damage' ? 'damaged' : 'sold_out';
        } else if (than.status === 'sold_out' || than.status === 'damaged') {
            nextStatus = 'available';
        }

        await conn.query(
            `UPDATE thans
             SET remaining_stock = ?, status = ?, is_remnant = ?, updated_at = NOW()
             WHERE than_id = ? AND organization_id = ?`,
            [targetStock, nextStatus, nextRemnant, thanId, orgId]
        );

        const loggedQty = Math.abs(delta) > 0 ? Math.abs(delta) : 0.01;
        const signPrefix = delta > 0 ? `+${delta}m` : (delta < 0 ? `${delta}m` : '0m');
        await conn.query(
            `INSERT INTO inventory_movements
                (organization_id, than_id, movement_type, quantity, from_location, to_location,
                 reference_type, reference_id, notes, movement_date)
             VALUES (?, ?, ?, ?, ?, NULL, 'stock_adjustment', ?, ?, current_timestamp())`,
            [
                orgId,
                thanId,
                dbMoveType,
                loggedQty,
                than.warehouse_location || null,
                thanId,
                `${dbMoveType} (${signPrefix}, old=${oldStock}m -> new=${targetStock}m)${notes?.trim() ? ': ' + notes.trim() : ''}`,
            ]
        );

        await conn.commit();
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        flush(`t:${orgId}:dashboard`).catch(() => {});
        flush('dashboard').catch(() => {});

        res.json({
            success: true,
            than_id: thanId,
            old_stock: oldStock,
            new_stock: targetStock,
            status: nextStatus,
            is_remnant: Boolean(nextRemnant),
        });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[thans] POST /:id/adjust');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/operations/thans/clearance — Dead-Stock Markdown Liquidation ────
router.post('/thans/clearance', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { than_ids, discount_pct, new_price } = req.body;
    const ids = Array.isArray(than_ids) ? than_ids.map(Number).filter(n => n > 0) : [];
    if (ids.length === 0) return res.status(400).json({ error: 'than_ids array is required' });
    if (discount_pct === undefined && new_price === undefined) {
        return res.status(400).json({ error: 'Provide discount_pct or new_price' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        let updated = 0;
        for (const thanId of ids) {
            const [than] = await conn.query(
                `SELECT than_id, selling_price, original_selling_price
                 FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
                [thanId, orgId]
            );
            if (!than) continue;

            const orig = Number(than.original_selling_price ?? than.selling_price);
            const nextPrice = new_price !== undefined && new_price !== '' && new_price !== null
                ? Math.max(0.01, Math.round(Number(new_price) * 100) / 100)
                : Math.max(0.01, Math.round(orig * (1 - Number(discount_pct) / 100) * 100) / 100);

            await conn.query(
                `UPDATE thans
                 SET original_selling_price = ?,
                     selling_price          = ?,
                     is_clearance           = 1,
                     updated_at             = NOW()
                 WHERE than_id = ? AND organization_id = ?`,
                [orig, nextPrice, thanId, orgId]
            );
            updated++;
        }

        if (updated === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'No matching thans found' });
        }

        await conn.commit();
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        flush(`t:${orgId}:dashboard`).catch(() => {});
        flush('dashboard').catch(() => {});
        res.json({ success: true, updated });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[thans] POST /thans/clearance');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/operations/dashboard ───────────────────────────────────────────────────────────
router.get('/dashboard',
    checkPermission('VIEW_OPERATIONS'),
    cache('dashboard', 60),
    async (req, res) => {
        let conn;
        try {
            const orgId = currentOrgId(req);
            conn = await pool.getConnection();

            const [summary] = await conn.query(
                `SELECT
                    COUNT(DISTINCT b.bale_id)  AS total_bales,
                    COUNT(DISTINCT t.than_id)  AS total_thans,
                    COALESCE(SUM(t.remaining_stock), 0)                                        AS available_meters,
                    COALESCE(SUM(t.remaining_stock * t.cost_per_meter), 0)                     AS stock_cost_value,
                    COALESCE(SUM(t.remaining_stock * t.selling_price), 0)                      AS stock_retail_value,
                    COALESCE(SUM((t.selling_price - t.cost_per_meter) * t.remaining_stock), 0) AS unrealized_margin,
                    SUM(CASE WHEN t.movement_speed = 'dead' THEN 1 ELSE 0 END)                 AS dead_than_count,
                    COALESCE(SUM(CASE WHEN t.movement_speed = 'dead'
                        THEN t.remaining_stock * t.cost_per_meter ELSE 0 END), 0)              AS dead_stock_value
                 FROM thans t
                 LEFT JOIN bales b ON t.bale_id = b.bale_id AND b.organization_id = t.organization_id
                 WHERE t.organization_id = ?`,
                [orgId]
            );

            const categoryMovement = await conn.query(
                `SELECT
                    COALESCE(p.category, t.fabric_type) AS category,
                    COUNT(DISTINCT t.than_id)            AS than_count,
                    COALESCE(SUM(t.remaining_stock), 0)  AS remaining_meters,
                    COALESCE(SUM(tx.quantity), 0)         AS sold_meters,
                    COALESCE(SUM(tx.margin), 0)           AS realized_margin,
                    ROUND(
                        COALESCE(SUM(tx.quantity), 0) /
                        NULLIF(COALESCE(SUM(tx.quantity), 0) + COALESCE(SUM(t.remaining_stock), 0), 0),
                        3
                    ) AS sell_through_rate
                 FROM thans t
                 LEFT JOIN products p ON t.product_id = p.product_id AND p.organization_id = t.organization_id
                 LEFT JOIN (
                    SELECT than_id, SUM(quantity) AS quantity, SUM(margin) AS margin
                    FROM transactions WHERE organization_id = ? GROUP BY than_id
                 ) tx ON tx.than_id = t.than_id
                 WHERE t.organization_id = ?
                 GROUP BY COALESCE(p.category, t.fabric_type)
                 ORDER BY sold_meters DESC, realized_margin DESC
                 LIMIT 8`,
                [orgId, orgId]
            );

            const deadStock = await conn.query(
                `SELECT
                    t.than_id, t.than_code, t.fabric_type, t.color, t.design,
                    t.remaining_stock, t.cost_per_meter, t.selling_price,
                    t.original_selling_price, t.is_clearance, t.image_url,
                    ROUND(t.remaining_stock * t.cost_per_meter, 2) AS cost_value,
                    t.warehouse_location, t.movement_speed,
                    DATEDIFF(CURDATE(), DATE(COALESCE(MAX(im.movement_date), t.created_at))) AS days_without_movement
                 FROM thans t
                 LEFT JOIN inventory_movements im ON im.than_id = t.than_id AND im.organization_id = t.organization_id
                 WHERE t.remaining_stock > 0 AND t.organization_id = ?
                 GROUP BY
                    t.than_id, t.than_code, t.fabric_type, t.color, t.design,
                    t.remaining_stock, t.cost_per_meter, t.selling_price,
                    t.original_selling_price, t.is_clearance,
                    t.image_url, t.warehouse_location, t.movement_speed, t.created_at
                 ORDER BY
                    CASE t.movement_speed WHEN 'dead' THEN 0 WHEN 'slow' THEN 1 WHEN 'new' THEN 2 ELSE 3 END,
                    days_without_movement DESC, t.remaining_stock DESC
                 LIMIT 25`,
                [orgId]
            );

            const retailerSignals = await conn.query(
                `SELECT
                    r.retailer_id, r.shop_name, r.market_location, r.payment_pattern,
                    r.preferred_categories, r.preferred_price_segment, r.outstanding_balance,
                    r.preferred_categories_json,
                    COUNT(tx.transaction_id)     AS order_count,
                    COALESCE(SUM(tx.quantity), 0) AS meters_bought,
                    COALESCE(SUM(tx.revenue), 0)  AS revenue,
                    COALESCE(SUM(tx.margin), 0)   AS margin,
                    aff.affinity_category,
                    ROUND(
                        COALESCE(aff.affinity_meters, 0) / NULLIF(COALESCE(SUM(tx.quantity), 0), 0),
                        3
                    ) AS affinity_score
                 FROM retailers r
                 LEFT JOIN (
                    SELECT transaction_id, retailer_id, quantity, margin,
                           (price * quantity - COALESCE(discount, 0)) AS revenue
                    FROM transactions WHERE organization_id = ?
                 ) tx ON r.retailer_id = tx.retailer_id
                 LEFT JOIN (
                    SELECT retailer_id, category AS affinity_category, cat_meters AS affinity_meters
                    FROM (
                        SELECT
                            tx2.retailer_id,
                            COALESCE(p2.category, t2.fabric_type) AS category,
                            SUM(tx2.quantity) AS cat_meters,
                            ROW_NUMBER() OVER (
                                PARTITION BY tx2.retailer_id
                                ORDER BY SUM(tx2.quantity) DESC
                            ) AS rn
                        FROM transactions tx2
                        LEFT JOIN thans    t2 ON tx2.than_id    = t2.than_id AND t2.organization_id = tx2.organization_id
                        LEFT JOIN products p2 ON tx2.product_id = p2.product_id AND p2.organization_id = tx2.organization_id
                        WHERE tx2.retailer_id IS NOT NULL AND tx2.organization_id = ?
                        GROUP BY tx2.retailer_id, COALESCE(p2.category, t2.fabric_type)
                    ) ranked
                    WHERE rn = 1
                 ) aff ON r.retailer_id = aff.retailer_id
                 WHERE r.organization_id = ?
                 GROUP BY
                    r.retailer_id, r.shop_name, r.market_location, r.payment_pattern,
                    r.preferred_categories, r.preferred_price_segment, r.outstanding_balance,
                    r.preferred_categories_json, aff.affinity_category, aff.affinity_meters
                 ORDER BY revenue DESC, meters_bought DESC
                 LIMIT 8`,
                [orgId, orgId, orgId]
            );

            const supplierSignals = await conn.query(
                `SELECT
                    s.supplier_id, s.supplier_name, s.quality_rating,
                    s.delay_frequency, s.trend_alignment,
                    COUNT(DISTINCT b.bale_id)     AS bales_received,
                    COUNT(DISTINCT t.than_id)     AS thans_created,
                    COALESCE(SUM(tx.quantity), 0)  AS meters_sold,
                    COALESCE(SUM(tx.margin), 0)    AS realized_margin
                 FROM suppliers s
                 LEFT JOIN bales b ON s.supplier_id = b.supplier_id AND b.organization_id = s.organization_id
                 LEFT JOIN thans t ON b.bale_id = t.bale_id AND t.organization_id = s.organization_id
                 LEFT JOIN (
                    SELECT than_id, SUM(quantity) AS quantity, SUM(margin) AS margin
                    FROM transactions WHERE organization_id = ? GROUP BY than_id
                 ) tx ON t.than_id = tx.than_id
                 WHERE s.organization_id = ? AND (IFNULL(s.is_deleted, 0) = 0)
                 GROUP BY s.supplier_id, s.supplier_name, s.quality_rating, s.delay_frequency, s.trend_alignment
                 ORDER BY realized_margin DESC, meters_sold DESC`,
                [orgId, orgId]
            );

            const seasonalRaw = await conn.query(
                `SELECT
                    COALESCE(p.category, t.fabric_type)       AS category,
                    DATE_FORMAT(tx.transaction_date, '%Y-%m') AS month,
                    SUM(tx.quantity)                           AS sold_meters
                 FROM transactions tx
                 LEFT JOIN thans    t ON tx.than_id    = t.than_id AND t.organization_id = tx.organization_id
                 LEFT JOIN products p ON tx.product_id = p.product_id AND p.organization_id = tx.organization_id
                 WHERE tx.organization_id = ? AND tx.transaction_date >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)
                 GROUP BY COALESCE(p.category, t.fabric_type), DATE_FORMAT(tx.transaction_date, '%Y-%m')
                 ORDER BY category, month`,
                [orgId]
            );

            const seasonalMovement = computeRolling(seasonalRaw);

            res.json({ summary, categoryMovement, deadStock, retailerSignals, supplierSignals, seasonalMovement });
        } catch (err) {
            res.status(500).json({ error: err.message });
        } finally { if (conn) conn.release(); }
    }
);

function computeRolling(rows) {
    const byCategory = {};
    for (const r of rows) {
        if (!byCategory[r.category]) byCategory[r.category] = [];
        byCategory[r.category].push({ month: r.month, sold_meters: Number(r.sold_meters) });
    }
    const result = [];
    for (const [category, months] of Object.entries(byCategory)) {
        for (let i = 0; i < months.length; i++) {
            const window = months.slice(Math.max(0, i - 2), i + 1);
            const avg    = window.reduce((s, m) => s + m.sold_meters, 0) / window.length;
            result.push({
                category,
                month:          months[i].month,
                sold_meters:    months[i].sold_meters,
                rolling_avg_3m: Math.round(avg * 100) / 100,
            });
        }
    }
    return result;
}

// ── GET /api/inventory/search ────────────────────────────────────────────────────────────────────
// server.js mounts this router at /api/inventory — so Express strips that prefix.
// The route must be /search (not /inventory/search) to match /api/inventory/search.
router.get('/search', checkPermission('VIEW_QUOTATIONS'), async (req, res) => {
    const orgId        = currentOrgId(req);
    const canSeeCost   = ['owner', 'admin'].includes(req.user?.role);
    const q            = String(req.query.q || '').trim();
    const maxPrice     = req.query.max_price ? Number(req.query.max_price) : null;
    const remnantsOnly = req.query.remnants_only === 'true' || req.query.remnants_only === '1';
    const params       = [orgId];
    const clauses      = ['t.remaining_stock > 0', 't.organization_id = ?', "t.status = 'available'"];
    if (q) {
        clauses.push(`(t.than_code LIKE ? OR t.fabric_type LIKE ? OR t.color LIKE ?
            OR t.design LIKE ? OR COALESCE(t.shade_lot, '') LIKE ?
            OR COALESCE(p.category, '') LIKE ? OR t.warehouse_location LIKE ?)`);
        const like = `%${q}%`;
        params.push(like, like, like, like, like, like, like);
    }
    if (maxPrice !== null && !isNaN(maxPrice)) { clauses.push('t.selling_price <= ?'); params.push(maxPrice); }
    if (remnantsOnly) {
        clauses.push('(t.is_remnant = 1 OR t.remaining_stock < 3)');
    }
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT t.than_id, t.than_code, t.fabric_type, t.color, t.design,
                    t.gsm, t.shade_lot, t.width_inches, t.shrinkage_pct, t.finish_type, t.is_remnant,
                    t.remaining_stock, t.selling_price,
                    ${canSeeCost ? 't.cost_per_meter, ROUND(t.selling_price - t.cost_per_meter, 2) AS margin_per_meter,' : ''}
                    t.warehouse_location, t.movement_speed, t.image_url,
                    p.product_name, p.category
             FROM thans t
             LEFT JOIN products p ON t.product_id = p.product_id AND p.organization_id = t.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY
                CASE t.movement_speed
                    WHEN 'fast' THEN 0 WHEN 'medium' THEN 1
                    WHEN 'slow' THEN 2 WHEN 'new'    THEN 3 WHEN 'dead' THEN 4
                END, t.remaining_stock DESC
             LIMIT 100`,
            params
        );
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── POST /api/admin/recalculate-speeds ─────────────────────────────────────────────────────────────
router.post('/admin/recalculate-speeds', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const orgId = currentOrgId(req);
    const updated = await recalculateSpeeds(orgId);
    flush(`t:${orgId}:thans:*`).catch(() => {});
    flush('thans:*').catch(() => {});
    flush(`t:${orgId}:dashboard`).catch(() => {});
    flush('dashboard').catch(() => {});
    res.json({ success: true, updated });
});

// ── GET /api/operations/bundles — Cut-Piece Lot Bundles ───────────────────────
router.get('/bundles', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const bundles = await conn.query(
            `SELECT b.*,
                    COUNT(t.than_id) AS item_count,
                    GROUP_CONCAT(t.than_code ORDER BY t.than_code SEPARATOR ', ') AS than_codes
             FROM cut_piece_bundles b
             LEFT JOIN thans t ON t.bundle_id = b.bundle_id AND t.organization_id = b.organization_id
             WHERE b.organization_id = ?
             GROUP BY b.bundle_id
             ORDER BY b.created_at DESC, b.bundle_id DESC
             LIMIT 100`,
            [orgId]
        );
        res.json(bundles);
    } catch (err) {
        logger.error({ err }, '[operations] GET /bundles');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/operations/bundles — Bundle Remnant / Cut-Piece Rolls ───────────
router.post('/bundles', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { bundle_code, bundle_name, than_ids, bundle_price_per_meter, fabric_category, notes } = req.body;
    const ids = Array.isArray(than_ids) ? than_ids.map(Number).filter(n => n > 0) : [];
    if (!bundle_name?.trim() || ids.length === 0) {
        return res.status(400).json({ error: 'bundle_name and non-empty than_ids are required' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const placeholders = ids.map(() => '?').join(',');
        const rolls = await conn.query(
            `SELECT than_id, than_code, fabric_type, remaining_stock, selling_price, bundle_id
             FROM thans
             WHERE than_id IN (${placeholders}) AND organization_id = ?
               AND remaining_stock > 0 AND status = 'available' AND bundle_id IS NULL
             FOR UPDATE`,
            [...ids, orgId]
        );
        if (rolls.length !== ids.length) {
            await conn.rollback();
            return res.status(409).json({ error: 'One or more thans were not found, already bundled, out of stock, or not sellable (must have status = available)' });
        }

        const totalMeters = Math.round(rolls.reduce((s, r) => s + Number(r.remaining_stock || 0), 0) * 100) / 100;
        const avgPrice = rolls.reduce((s, r) => s + Number(r.selling_price || 0), 0) / rolls.length;
        const pricePerM = bundle_price_per_meter !== undefined && bundle_price_per_meter !== ''
            ? Number(bundle_price_per_meter)
            : Math.round(avgPrice * 0.85 * 100) / 100;
        const code = bundle_code?.trim() || `BND-${String(Date.now()).slice(-6)}`;
        const category = fabric_category?.trim() || rolls[0].fabric_type || 'Mixed';

        const [dup] = await conn.query(
            `SELECT bundle_id FROM cut_piece_bundles WHERE bundle_code = ? AND organization_id = ?`,
            [code, orgId]
        );
        if (dup) {
            await conn.rollback();
            return res.status(409).json({ error: `Bundle code "${code}" already exists` });
        }

        const ins = await conn.query(
            `INSERT INTO cut_piece_bundles
                (organization_id, bundle_code, bundle_name, fabric_category, total_meters, bundle_price_per_meter, status, notes)
             VALUES (?, ?, ?, ?, ?, ?, 'available', ?)`,
            [orgId, code, bundle_name.trim(), category, totalMeters, pricePerM, notes?.trim() || null]
        );
        const bundleId = Number(ins.insertId);

        await conn.query(
            `UPDATE thans SET bundle_id = ?, is_remnant = 1, updated_at = NOW()
             WHERE than_id IN (${placeholders}) AND organization_id = ?`,
            [bundleId, ...ids, orgId]
        );

        await conn.commit();
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        const [saved] = await conn.query(
            `SELECT * FROM cut_piece_bundles WHERE bundle_id = ? AND organization_id = ?`,
            [bundleId, orgId]
        );
        res.status(201).json({ success: true, bundle: saved, bundled_thans: rolls.length });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[operations] POST /bundles');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/operations/bundles/:id/sell — Sell Entire Cut-Piece Lot Bundle ──
router.post('/bundles/:id/sell', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const bundleId = Number(req.params.id);
    const { retailer_id, payment_method = 'cash', notes } = req.body;
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [bundle] = await conn.query(
            `SELECT * FROM cut_piece_bundles WHERE bundle_id = ? AND organization_id = ? FOR UPDATE`,
            [bundleId, orgId]
        );
        if (!bundle) { await conn.rollback(); return res.status(404).json({ error: 'Bundle not found' }); }
        if (bundle.status === 'sold') {
            await conn.rollback();
            return res.status(400).json({ error: 'Bundle is already marked sold' });
        }

        const thans = await conn.query(
            `SELECT than_id, remaining_stock, warehouse_location
             FROM thans WHERE bundle_id = ? AND organization_id = ? AND remaining_stock > 0 FOR UPDATE`,
            [bundleId, orgId]
        );

        for (const t of thans) {
            await conn.query(
                `UPDATE thans SET remaining_stock = 0, status = 'sold_out', updated_at = NOW()
                 WHERE than_id = ? AND organization_id = ?`,
                [t.than_id, orgId]
            );
            await conn.query(
                `INSERT INTO inventory_movements
                    (organization_id, than_id, movement_type, quantity, from_location, to_location,
                     reference_type, reference_id, notes, movement_date)
                 VALUES (?, ?, 'stock_out', ?, ?, NULL, 'bundle_sale', ?, ?, current_timestamp())`,
                [orgId, t.than_id, Number(t.remaining_stock), t.warehouse_location || null, bundleId, notes?.trim() || `Sold in bundle ${bundle.bundle_code}`]
            );
        }

        const totalValue = Math.round(Number(bundle.total_meters || 0) * Number(bundle.bundle_price_per_meter || 0) * 100) / 100;
        if (retailer_id && payment_method === 'credit' && totalValue > 0) {
            await conn.query(
                `UPDATE retailers SET outstanding_balance = outstanding_balance + ?
                 WHERE retailer_id = ? AND organization_id = ?`,
                [totalValue, Number(retailer_id), orgId]
            );
        }

        await conn.query(
            `UPDATE cut_piece_bundles SET status = 'sold' WHERE bundle_id = ? AND organization_id = ?`,
            [bundleId, orgId]
        );

        await conn.commit();
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        res.json({ success: true, bundle_id: bundleId, status: 'sold', total_value: totalValue, cleared_thans: thans.length });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[operations] POST /bundles/:id/sell');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export async function recalculateSpeeds(explicitOrgId) {
    const orgId = explicitOrgId !== undefined && explicitOrgId !== null ? explicitOrgId : getOrgId(1);
    const deadDays = await getDeadStockDays(orgId);
    let conn;
    try {
        conn = await pool.getConnection();
        const thans = await conn.query(
            `SELECT t.than_id, t.remaining_stock,
                    DATEDIFF(CURDATE(), DATE(COALESCE(MAX(im.movement_date), t.created_at))) AS idle_days,
                    (SELECT COUNT(*) FROM inventory_movements
                     WHERE than_id = t.than_id AND movement_type = 'stock_out' AND organization_id = t.organization_id) AS sale_count
             FROM thans t
             LEFT JOIN inventory_movements im ON im.than_id = t.than_id AND im.organization_id = t.organization_id
             WHERE t.remaining_stock > 0 AND t.organization_id = ?
             GROUP BY t.than_id, t.remaining_stock, t.created_at`,
            [orgId]
        );
        let updated = 0;
        for (const row of thans) {
            const idle  = Number(row.idle_days  || 0);
            const sales = Number(row.sale_count || 0);
            let speed;
            if (sales === 0)          speed = 'new';
            else if (idle >= deadDays) speed = 'dead';
            else if (idle >= 30)       speed = 'slow';
            else if (idle >= 8)        speed = 'medium';
            else                       speed = 'fast';
            await conn.query('UPDATE thans SET movement_speed = ? WHERE than_id = ? AND organization_id = ?', [speed, row.than_id, orgId]);
            updated++;
        }
        return updated;
    } finally { if (conn) conn.release(); }
}

export default router;
