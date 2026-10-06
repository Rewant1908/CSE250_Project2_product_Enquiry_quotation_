/**
 * /api/transactions
 *
 * Phase 5 fixes applied:
 *  2. Dead-stock threshold unified: 60 days (was 60 here, 90 in recalculateSpeeds — now both 60)
 *  4. product_id added to transactions INSERT (was missing — caused NULL product_id on every sale)
 */
import express from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { del } from '../cache.js';
import logger from '../logger.js';
import { getOrgId } from '../tenantContext.js';

const router = express.Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ─── DEAD_DAYS constant — single source of truth ─────────────────────────────
// Phase 5 fix #2: was 60 here vs 90 in recalculateSpeeds — unified to 60.
// The DB trigger and recalculateSpeeds() in operations.js also use this threshold.
export const DEAD_DAYS = 60;

// ─── movement_speed classifier ───────────────────────────────────────────────
// Called after every sale. Reads the than's full history and re-classifies:
//   dead   : remaining_stock > 0  AND  no stock_out in 60+ days  (DEAD_DAYS)
//   slow   : last sale was 30–59 days ago
//   medium : last sale was 8–29 days ago
//   fast   : last sale was within 7 days
//   new    : never sold yet (no stock_out at all)
async function refreshMovementSpeed(conn, thanId, orgId) {
    const [than] = await conn.query(
        'SELECT remaining_stock, created_at FROM thans WHERE than_id = ? AND organization_id = ?',
        [thanId, orgId]
    );
    if (!than) return;

    const [lastOut] = await conn.query(
        `SELECT MAX(movement_date) AS last_out
         FROM inventory_movements
         WHERE than_id = ? AND organization_id = ? AND movement_type = 'stock_out'`,
        [thanId, orgId]
    );

    const remaining = Number(than.remaining_stock);

    if (remaining <= 0) {
        await conn.query(
            `UPDATE thans SET movement_speed = 'fast', status = 'sold_out' WHERE than_id = ? AND organization_id = ?`,
            [thanId, orgId]
        );
        return;
    }

    if (!lastOut?.last_out) {
        await conn.query(
            `UPDATE thans SET movement_speed = 'new' WHERE than_id = ? AND organization_id = ?`,
            [thanId, orgId]
        );
        return;
    }

    const daysSinceLastSale = Math.floor(
        (Date.now() - new Date(lastOut.last_out).getTime()) / 86_400_000
    );

    let speed;
    if (daysSinceLastSale >= DEAD_DAYS) speed = 'dead';   // Phase 5 fix #2: was hardcoded 60
    else if (daysSinceLastSale >= 30)   speed = 'slow';
    else if (daysSinceLastSale >= 8)    speed = 'medium';
    else                                speed = 'fast';

    await conn.query(
        'UPDATE thans SET movement_speed = ? WHERE than_id = ? AND organization_id = ?',
        [speed, thanId, orgId]
    );
}

// GET /api/transactions — full sale history
router.get('/', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT tx.transaction_id, tx.than_id, tx.retailer_id, tx.product_id,
                    tx.transaction_date AS sale_date,
                    tx.quantity, tx.price, tx.discount, tx.margin,
                    tx.payment_status, tx.notes,
                    t.than_code, t.fabric_type, t.color, t.design,
                    p.product_name, p.category,
                    r.shop_name, r.market_location
             FROM transactions tx
             LEFT JOIN thans    t ON tx.than_id     = t.than_id AND t.organization_id = tx.organization_id
             LEFT JOIN products p ON tx.product_id  = p.product_id AND p.organization_id = tx.organization_id
             LEFT JOIN retailers r ON tx.retailer_id = r.retailer_id AND r.organization_id = tx.organization_id
             WHERE tx.organization_id = ?
             ORDER BY tx.transaction_date DESC, tx.transaction_id DESC
             LIMIT 200`,
            [orgId]
        );
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// POST /api/transactions — record a sale
router.post('/', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { than_id, retailer_id, quantity, price, discount, payment_status, notes, sale_date } = req.body;

    if (!than_id || !quantity || !price)
        return res.status(400).json({ error: 'than_id, quantity and price are required' });
    if (Number(quantity) <= 0)
        return res.status(400).json({ error: 'quantity must be > 0' });
    if (Number(price) <= 0)
        return res.status(400).json({ error: 'price must be > 0' });

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        // Phase 5 fix #4: fetch product_id from thans so it is never NULL in transactions
        const [than] = await conn.query(
            `SELECT than_id, remaining_stock, cost_per_meter,
                    warehouse_location, product_id
             FROM thans WHERE than_id = ? AND organization_id = ?`,
            [than_id, orgId]
        );
        if (!than) { await conn.rollback(); return res.status(404).json({ error: 'Than not found' }); }
        if (Number(than.remaining_stock) < Number(quantity)) {
            await conn.rollback();
            return res.status(400).json({
                error: `Only ${than.remaining_stock}m available, cannot sell ${quantity}m`
            });
        }

        const disc    = Number(discount || 0);
        const margin  = (Number(price) - Number(than.cost_per_meter)) * Number(quantity) - disc;
        const pStatus = payment_status || 'paid';
        const txDate  = sale_date || new Date().toISOString().slice(0, 10);

        // Phase 5 fix #4: product_id column is now included in INSERT
        const result = await conn.query(
            `INSERT INTO transactions
                (organization_id, than_id, product_id, retailer_id, transaction_date,
                 quantity, price, discount, margin, payment_status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                than_id,
                than.product_id || null,    // ← was missing; caused NULL product_id on all sales
                retailer_id || null, txDate,
                Number(quantity), Number(price), disc,
                margin, pStatus, notes?.trim() || null
            ]
        );

        await conn.query(
            'UPDATE thans SET remaining_stock = remaining_stock - ? WHERE than_id = ? AND organization_id = ?',
            [Number(quantity), than_id, orgId]
        );

        await conn.query(
            `INSERT INTO inventory_movements
                (organization_id, than_id, movement_type, quantity, from_location, to_location,
                 reference_type, reference_id, notes, movement_date)
             VALUES (?, ?, 'stock_out', ?, ?, NULL, 'transaction', ?, ?, current_timestamp())`,
            [
                orgId,
                than_id, Number(quantity),
                than.warehouse_location || null,
                Number(result.insertId),
                `Sale to retailer ${retailer_id || 'walk-in'}`
            ]
        );

        await refreshMovementSpeed(conn, than_id, orgId);

        if (retailer_id && pStatus !== 'paid') {
            const saleTotal = Number(price) * Number(quantity) - disc;
            await conn.query(
                `UPDATE retailers
                 SET outstanding_balance = outstanding_balance + ?
                 WHERE retailer_id = ? AND organization_id = ?`,
                [saleTotal, retailer_id, orgId]
            );
        }

        await conn.commit();
        del(`t:${orgId}:dashboard`).catch(() => {});
        del('dashboard').catch(() => {});

        res.status(201).json({ success: true, transaction_id: Number(result.insertId), margin });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[transactions] POST /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
