/**
 * /api/orders — Admin Textile Order Fulfillment & Dispatch Management
 *
 * Activates the `orders` and `dispatches` tables for Admin Portal workflow:
 *   GET  /api/orders                     → List all orders (with dispatch + invoice status)
 *   GET  /api/orders/:id                 → Order detail with items, dispatch log, and invoice
 *   POST /api/orders/from-quotation/:qId → Ensure order exists for accepted quotation
 *   PATCH /api/orders/:id/status         → Advance order status (confirmed→processing→packed→dispatched→delivered)
 *   POST /api/orders/:id/dispatch        → Create/update dispatch with Transporter / LR / Bilty details
 */

import { Router } from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { getOrgId } from '../tenantContext.js';
import logger from '../logger.js';
import { ensureOrderForQuotation } from '../services/orderToCashService.js';
import { invalidatePortalCaches } from '../services/cacheInvalidation.js';
import { auditFromReq } from '../services/auditService.js';

const router = Router();

const VALID_ORDER_STATUSES = ['confirmed', 'processing', 'packed', 'partially_dispatched', 'dispatched', 'delivered', 'cancelled'];
const VALID_DELIVERY_STATUSES = ['preparing', 'in_transit', 'out_for_delivery', 'delivered', 'returned'];

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ── GET /api/orders ───────────────────────────────────────────────────────────
router.get('/', checkPermission('MANAGE_ORDERS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        const { status } = req.query;
        const clauses = ['o.organization_id = ?'];
        const params = [orgId];

        if (status && VALID_ORDER_STATUSES.includes(status)) {
            clauses.push('o.status = ?');
            params.push(status);
        }

        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT o.order_id, o.order_number, o.quotation_id, o.transaction_id,
                    o.customer_id, o.retailer_id, o.status, o.expected_dispatch, o.notes,
                    o.ordered_meters, o.dispatched_meters,
                    o.created_at, o.updated_at,
                    q.quotation_number, q.total_amount AS quotation_amount,
                    COALESCE(c.customer_name, r.shop_name) AS customer_name,
                    COALESCE(c.contact_phone, r.phone)     AS contact_phone,
                    r.shop_name, r.market_location,
                    d.dispatch_id, d.transporter_name, d.lr_number, d.vehicle_number,
                    d.driver_name, d.tracking_number, d.bale_count, d.freight_charges,
                    d.dispatch_date, d.expected_delivery, d.delivery_status,
                    inv.invoice_id, inv.invoice_number, inv.status AS invoice_status,
                    inv.total_amount AS invoice_total, inv.amount_paid AS invoice_paid
             FROM orders o
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
             LEFT JOIN customers c  ON c.customer_id  = o.customer_id  AND c.organization_id = o.organization_id
             LEFT JOIN retailers r  ON r.retailer_id  = o.retailer_id  AND r.organization_id = o.organization_id
             LEFT JOIN dispatches d ON d.order_id     = o.order_id     AND d.organization_id = o.organization_id
             LEFT JOIN invoices inv ON inv.order_id   = o.order_id     AND inv.organization_id = o.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY o.created_at DESC, o.order_id DESC
             LIMIT 200`,
            params
        );
        res.json(rows);
    } catch (err) {
        logger.error({ err }, '[orders] GET /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/orders/:id ───────────────────────────────────────────────────────
router.get('/:id', checkPermission('MANAGE_ORDERS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [order] = await conn.query(
            `SELECT o.*, q.quotation_number, q.total_amount AS quotation_amount,
                    COALESCE(c.customer_name, r.shop_name) AS customer_name,
                    COALESCE(c.contact_phone, r.phone)     AS contact_phone,
                    r.shop_name, r.market_location, r.gst_vat_number
             FROM orders o
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
             LEFT JOIN customers c  ON c.customer_id  = o.customer_id  AND c.organization_id = o.organization_id
             LEFT JOIN retailers r  ON r.retailer_id  = o.retailer_id  AND r.organization_id = o.organization_id
             WHERE o.order_id = ? AND o.organization_id = ?`,
            [req.params.id, orgId]
        );
        if (!order) return res.status(404).json({ error: 'Order not found' });

        let items = [];
        if (order.quotation_id) {
            items = await conn.query(
                `SELECT qi.item_id, qi.product_id, qi.than_id,
                        COALESCE(p.product_name, t.fabric_type, 'Item') AS product_name,
                        t.than_code, t.color, t.design, t.warehouse_location,
                        qi.quantity, qi.unit_price_at_time,
                        (qi.quantity * qi.unit_price_at_time) AS line_total
                 FROM quotation_items qi
                 LEFT JOIN products p ON p.product_id = qi.product_id AND p.organization_id = qi.organization_id
                 LEFT JOIN thans    t ON t.than_id    = qi.than_id    AND t.organization_id = qi.organization_id
                 WHERE qi.quotation_id = ? AND qi.organization_id = ?
                 ORDER BY qi.item_id`,
                [order.quotation_id, orgId]
            );
        }

        const dispatches = await conn.query(
            `SELECT * FROM dispatches
             WHERE order_id = ? AND organization_id = ?
             ORDER BY dispatch_date DESC, dispatch_id DESC`,
            [order.order_id, orgId]
        );

        const [invoice] = await conn.query(
            `SELECT * FROM invoices WHERE order_id = ? AND organization_id = ? LIMIT 1`,
            [order.order_id, orgId]
        );

        res.json({
            ...order,
            items,
            dispatch: dispatches[0] || null,
            dispatches,
            invoice: invoice || null,
        });
    } catch (err) {
        logger.error({ err }, '[orders] GET /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/orders/from-quotation/:quotationId ──────────────────────────────
router.post('/from-quotation/:quotationId', checkPermission('MANAGE_ORDERS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [quot] = await conn.query(
            `SELECT quotation_id, status FROM quotations WHERE quotation_id = ? AND organization_id = ?`,
            [req.params.quotationId, orgId]
        );
        if (!quot) return res.status(404).json({ error: 'Quotation not found' });
        if (quot.status !== 'accepted') {
            return res.status(400).json({ error: 'Only accepted quotations can be converted to orders' });
        }

        await conn.beginTransaction();
        const { order, created } = await ensureOrderForQuotation(conn, orgId, quot.quotation_id, req.body || {});
        await conn.commit();
        invalidatePortalCaches(orgId);
        res.status(created ? 201 : 200).json({ success: true, created, order });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[orders] POST /from-quotation/:quotationId');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── PATCH /api/orders/:id/status ──────────────────────────────────────────────
router.patch('/:id/status', checkPermission('MANAGE_ORDERS'), async (req, res) => {
    const { status, expected_dispatch, notes } = req.body;
    if (!VALID_ORDER_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${VALID_ORDER_STATUSES.join(', ')}` });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [existingOrder] = await conn.query(
            `SELECT order_id, status FROM orders WHERE order_id = ? AND organization_id = ? FOR UPDATE`,
            [req.params.id, orgId]
        );
        if (!existingOrder) {
            await conn.rollback();
            return res.status(404).json({ error: 'Order not found' });
        }
        await conn.query(
            `UPDATE orders
             SET status            = ?,
                 expected_dispatch = COALESCE(?, expected_dispatch),
                 notes             = COALESCE(?, notes),
                 updated_at        = NOW()
             WHERE order_id = ? AND organization_id = ?`,
            [status, expected_dispatch || null, notes?.trim() || null, req.params.id, orgId]
        );
        await conn.commit();
        invalidatePortalCaches(orgId);
        res.json({ success: true, order_id: Number(req.params.id), status });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[orders] PATCH /:id/status');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/orders/:id/dispatch ─────────────────────────────────────────────
// Upserts transport / Bilty (LR) details for an order and syncs order.status.
router.post('/:id/dispatch', checkPermission('MANAGE_ORDERS'), async (req, res) => {
    const {
        transporter_name,
        lr_number,
        vehicle_number,
        driver_name,
        tracking_number,
        bale_count,
        freight_charges,
        dispatched_meters,
        roll_codes,
        is_partial = false,
        dispatch_date,
        expected_delivery,
        delivery_status = 'in_transit',
        notes,
    } = req.body;

    if (!VALID_DELIVERY_STATUSES.includes(delivery_status)) {
        return res.status(400).json({ error: `delivery_status must be one of: ${VALID_DELIVERY_STATUSES.join(', ')}` });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        const orderId = Number(req.params.id);
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [order] = await conn.query(
            `SELECT order_id, quotation_id, status, ordered_meters, dispatched_meters
             FROM orders WHERE order_id = ? AND organization_id = ? FOR UPDATE`,
            [orderId, orgId]
        );
        if (!order) {
            await conn.rollback();
            return res.status(404).json({ error: 'Order not found' });
        }
        if (order.status === 'cancelled') {
            await conn.rollback();
            return res.status(409).json({ error: 'Cannot dispatch a cancelled order' });
        }
        const dDate = dispatch_date || new Date().toISOString().slice(0, 10);

        let orderedMeters = order.ordered_meters != null ? Number(order.ordered_meters) : null;
        if (orderedMeters === null && order.quotation_id) {
            const [agg] = await conn.query(
                `SELECT COALESCE(SUM(quantity), 0) AS qty_sum FROM quotation_items WHERE quotation_id = ? AND organization_id = ?`,
                [order.quotation_id, orgId]
            );
            orderedMeters = Number(agg?.qty_sum || 0);
        }

        const [existingDispatch] = is_partial
            ? [null]
            : await conn.query(
                `SELECT dispatch_id FROM dispatches WHERE order_id = ? AND organization_id = ? LIMIT 1`,
                [orderId, orgId]
            );

        const legMeters = dispatched_meters !== undefined && dispatched_meters !== '' && dispatched_meters !== null
            ? Number(dispatched_meters)
            : null;

        let dispatchId;
        if (existingDispatch) {
            dispatchId = existingDispatch.dispatch_id;
            await conn.query(
                `UPDATE dispatches
                 SET transporter_name  = COALESCE(?, transporter_name),
                     lr_number         = COALESCE(?, lr_number),
                     vehicle_number    = COALESCE(?, vehicle_number),
                     driver_name       = COALESCE(?, driver_name),
                     tracking_number   = COALESCE(?, tracking_number),
                     bale_count        = COALESCE(?, bale_count),
                     freight_charges   = COALESCE(?, freight_charges),
                     dispatched_meters = COALESCE(?, dispatched_meters),
                     roll_codes        = COALESCE(?, roll_codes),
                     dispatch_date     = ?,
                     expected_delivery = COALESCE(?, expected_delivery),
                     delivery_status   = ?,
                     notes             = COALESCE(?, notes),
                     updated_at        = NOW()
                 WHERE dispatch_id = ? AND organization_id = ?`,
                [
                    transporter_name?.trim() || null,
                    lr_number?.trim() || null,
                    vehicle_number?.trim() || null,
                    driver_name?.trim() || null,
                    tracking_number?.trim() || lr_number?.trim() || null,
                    bale_count !== undefined && bale_count !== '' ? Number(bale_count) : null,
                    freight_charges !== undefined && freight_charges !== '' ? Number(freight_charges) : null,
                    legMeters,
                    roll_codes?.trim() || null,
                    dDate,
                    expected_delivery || null,
                    delivery_status,
                    notes?.trim() || null,
                    dispatchId,
                    orgId,
                ]
            );
        } else {
            const ins = await conn.query(
                `INSERT INTO dispatches
                    (organization_id, order_id, transporter_name, lr_number, vehicle_number,
                     driver_name, tracking_number, bale_count, freight_charges,
                     dispatched_meters, roll_codes,
                     dispatch_date, expected_delivery, delivery_status, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    orgId,
                    orderId,
                    transporter_name?.trim() || null,
                    lr_number?.trim() || null,
                    vehicle_number?.trim() || null,
                    driver_name?.trim() || null,
                    tracking_number?.trim() || lr_number?.trim() || null,
                    bale_count ? Number(bale_count) : null,
                    Number(freight_charges || 0),
                    legMeters,
                    roll_codes?.trim() || null,
                    dDate,
                    expected_delivery || null,
                    delivery_status,
                    notes?.trim() || null,
                ]
            );
            dispatchId = Number(ins.insertId);
        }

        const [dispAgg] = await conn.query(
            `SELECT COALESCE(SUM(dispatched_meters), 0) AS total_disp FROM dispatches WHERE order_id = ? AND organization_id = ?`,
            [orderId, orgId]
        );
        const totalDispatched = Math.round(Number(dispAgg?.total_disp || 0) * 100) / 100;

        // Sync order.status cleanly with partial or full dispatch progress
        let nextOrderStatus = order.status;
        if (delivery_status === 'preparing' && order.status === 'confirmed') {
            nextOrderStatus = 'packed';
        } else if (delivery_status === 'delivered') {
            nextOrderStatus = 'delivered';
        } else if (is_partial && orderedMeters > 0 && totalDispatched > 0 && totalDispatched < orderedMeters) {
            nextOrderStatus = 'partially_dispatched';
        } else if (delivery_status === 'in_transit' || delivery_status === 'out_for_delivery') {
            nextOrderStatus = 'dispatched';
        }

        await conn.query(
            `UPDATE orders
             SET status = ?, ordered_meters = COALESCE(ordered_meters, ?), dispatched_meters = ?, updated_at = NOW()
             WHERE order_id = ? AND organization_id = ?`,
            [nextOrderStatus, orderedMeters, totalDispatched, orderId, orgId]
        );

        await conn.commit();
        invalidatePortalCaches(orgId);
        const [saved] = await conn.query(
            `SELECT * FROM dispatches WHERE dispatch_id = ? AND organization_id = ?`,
            [dispatchId, orgId]
        );
        auditFromReq(req, {
            action: is_partial ? 'order.dispatch.partial' : 'order.dispatch',
            resourceType: 'order',
            resourceId: orderId,
            details: { lr_number, transporter_name, dispatched_meters: legMeters, order_status: nextOrderStatus },
        });
        res.status(existingDispatch ? 200 : 201).json({
            success: true,
            dispatch: saved,
            order_status: nextOrderStatus,
        });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[orders] POST /:id/dispatch');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
