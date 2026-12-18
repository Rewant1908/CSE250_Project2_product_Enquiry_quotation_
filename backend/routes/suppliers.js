/**
 * /api/suppliers
 *
 * Actual schema:
 *   suppliers: supplier_id, supplier_name, factory_name, product_specialization,
 *              quality_rating, delay_frequency, price_range, popular_categories,
 *              return_issues, trend_alignment, created_at, is_deleted, deleted_at, deleted_by
 *
 *   thans: than_id, bale_id (FK→bales), meter_length, remaining_stock, ...
 *   bales: bale_id, supplier_id (FK→suppliers), ...
 *
 *   So supplier → bales → thans (two hops)
 */
import { Router } from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import logger from '../logger.js';
import { getOrgId } from '../tenantContext.js';

const router = Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

const SOFT_DELETE_FILTER = `(IFNULL(s.is_deleted, 0) = 0)`;

const SELECT_COLS = `
    s.supplier_id, s.supplier_name, s.factory_name, s.product_specialization,
    s.quality_rating, s.delay_frequency, s.price_range, s.popular_categories,
    s.return_issues, s.trend_alignment, s.created_at`;

// GET /api/suppliers/full — enriched with than counts via bales join
// Must be before /:id so Express doesn't treat "full" as an id param
router.get('/full', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT ${SELECT_COLS},
                    COUNT(t.than_id)                        AS total_thans,
                    COALESCE(SUM(t.meter_length), 0)        AS total_meters,
                    COALESCE(SUM(t.remaining_stock), 0)     AS remaining_stock
             FROM suppliers s
             LEFT JOIN bales b    ON b.supplier_id = s.supplier_id AND b.organization_id = s.organization_id
             LEFT JOIN thans t    ON t.bale_id     = b.bale_id AND t.organization_id = s.organization_id
             WHERE s.organization_id = ? AND ${SOFT_DELETE_FILTER}
             GROUP BY s.supplier_id
             ORDER BY s.supplier_name`,
            [orgId]
        );
        res.json(rows);
    } catch (err) {
        logger.error({ err }, '[suppliers] GET /full');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

router.get('/', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT ${SELECT_COLS}
             FROM suppliers s
             WHERE s.organization_id = ? AND ${SOFT_DELETE_FILTER}
             ORDER BY s.supplier_name`,
            [orgId]
        );
        res.json(rows);
    } catch (err) {
        logger.error({ err }, '[suppliers] GET /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/suppliers/purchase-orders ────────────────────────────────────────
router.get('/purchase-orders', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT po.*, s.supplier_name, s.factory_name, s.delay_frequency,
                    COUNT(DISTINCT b.bale_id) AS bales_received,
                    COALESCE(SUM(b.short_meters), 0) AS total_short_meters
             FROM purchase_orders po
             JOIN suppliers s ON s.supplier_id = po.supplier_id AND s.organization_id = po.organization_id
             LEFT JOIN bales b ON b.po_id = po.po_id AND b.organization_id = po.organization_id
             WHERE po.organization_id = ?
             GROUP BY po.po_id
             ORDER BY po.created_at DESC, po.po_id DESC
             LIMIT 100`,
            [orgId]
        );
        res.json(rows);
    } catch (err) {
        logger.error({ err }, '[suppliers] GET /purchase-orders');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/suppliers/purchase-orders ───────────────────────────────────────
router.post('/purchase-orders', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const {
        supplier_id,
        fabric_category,
        expected_rolls = 1,
        expected_meters = 0,
        expected_cost = 0,
        expected_arrival,
        notes,
    } = req.body;

    if (!supplier_id || !fabric_category?.trim()) {
        return res.status(400).json({ error: 'supplier_id and fabric_category are required' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [sup] = await conn.query(
            `SELECT supplier_id FROM suppliers WHERE supplier_id = ? AND organization_id = ? AND ${SOFT_DELETE_FILTER.replace(/s\./g, '')}`,
            [supplier_id, orgId]
        );
        if (!sup) return res.status(404).json({ error: 'Supplier not found' });

        await conn.beginTransaction();
        const tempNo = `KTPO-TMP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const ins = await conn.query(
            `INSERT INTO purchase_orders
                (organization_id, po_number, supplier_id, fabric_category,
                 expected_rolls, expected_meters, expected_cost, expected_arrival, status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ordered', ?)`,
            [
                orgId,
                tempNo,
                Number(supplier_id),
                fabric_category.trim(),
                Number(expected_rolls || 1),
                Number(expected_meters || 0),
                Number(expected_cost || 0),
                expected_arrival || null,
                notes?.trim() || null,
            ]
        );
        const poId = Number(ins.insertId);
        const poNumber = `KTPO-${new Date().getFullYear()}-${String(poId).padStart(6, '0')}`;
        await conn.query(
            `UPDATE purchase_orders SET po_number = ? WHERE po_id = ? AND organization_id = ?`,
            [poNumber, poId, orgId]
        );
        await conn.commit();

        const [created] = await conn.query(
            `SELECT * FROM purchase_orders WHERE po_id = ? AND organization_id = ?`,
            [poId, orgId]
        );
        res.status(201).json({ success: true, purchase_order: created });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[suppliers] POST /purchase-orders');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── PATCH /api/suppliers/purchase-orders/:poId/status ─────────────────────────
router.patch('/purchase-orders/:poId/status', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { status } = req.body;
    const valid = ['ordered', 'partial', 'received', 'cancelled'];
    if (!valid.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${valid.join(', ')}` });
    }
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `UPDATE purchase_orders SET status = ?, updated_at = NOW()
             WHERE po_id = ? AND organization_id = ?`,
            [status, req.params.poId, orgId]
        );
        if (Number(result.affectedRows) === 0) {
            return res.status(404).json({ error: 'Purchase order not found' });
        }
        res.json({ success: true, po_id: Number(req.params.poId), status });
    } catch (err) {
        logger.error({ err }, '[suppliers] PATCH /purchase-orders/:poId/status');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

router.get('/:id', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [supplier] = await conn.query(
            `SELECT ${SELECT_COLS}
             FROM suppliers s
             WHERE s.supplier_id = ? AND s.organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [req.params.id, orgId]
        );
        if (!supplier) return res.status(404).json({ error: 'Supplier not found' });
        res.json(supplier);
    } catch (err) {
        logger.error({ err }, '[suppliers] GET /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

router.post('/', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { supplier_name, factory_name, product_specialization,
            quality_rating, delay_frequency, price_range,
            popular_categories, return_issues, trend_alignment } = req.body;
    if (!supplier_name?.trim()) return res.status(400).json({ error: 'supplier_name is required' });
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `INSERT INTO suppliers
                (organization_id, supplier_name, factory_name, product_specialization,
                 quality_rating, delay_frequency, price_range,
                 popular_categories, return_issues, trend_alignment)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                supplier_name.trim(),
                factory_name?.trim()           || null,
                product_specialization?.trim() || null,
                quality_rating                 || null,
                delay_frequency                || 'medium',
                price_range?.trim()            || null,
                popular_categories?.trim()     || null,
                return_issues?.trim()          || null,
                trend_alignment                || 'average',
            ]
        );
        res.status(201).json({ success: true, supplier_id: Number(result.insertId) });
    } catch (err) {
        logger.error({ err }, '[suppliers] POST /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

router.put('/:id', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { supplier_name, factory_name, product_specialization,
            quality_rating, delay_frequency, price_range,
            popular_categories, return_issues, trend_alignment } = req.body;
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `UPDATE suppliers SET
                supplier_name          = COALESCE(?, supplier_name),
                factory_name           = COALESCE(?, factory_name),
                product_specialization = COALESCE(?, product_specialization),
                quality_rating         = COALESCE(?, quality_rating),
                delay_frequency        = COALESCE(?, delay_frequency),
                price_range            = COALESCE(?, price_range),
                popular_categories     = COALESCE(?, popular_categories),
                return_issues          = COALESCE(?, return_issues),
                trend_alignment        = COALESCE(?, trend_alignment)
             WHERE supplier_id = ? AND organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [
                supplier_name          || null,
                factory_name           || null,
                product_specialization || null,
                quality_rating         || null,
                delay_frequency        || null,
                price_range            || null,
                popular_categories     || null,
                return_issues          || null,
                trend_alignment        || null,
                req.params.id,
                orgId,
            ]
        );
        if (Number(result.affectedRows) === 0) {
            return res.status(404).json({ error: 'Supplier not found or access denied' });
        }
        res.json({ success: true });
    } catch (err) {
        logger.error({ err }, '[suppliers] PUT /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

router.delete('/:id', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `UPDATE suppliers
             SET is_deleted = 1, deleted_at = NOW(), deleted_by = ?
             WHERE supplier_id = ? AND organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [req.user.user_id, req.params.id, orgId]
        );
        if (Number(result.affectedRows) === 0) {
            return res.status(404).json({ error: 'Supplier not found or already deleted' });
        }
        res.json({ success: true, message: 'Supplier soft-deleted. Than history preserved.' });
    } catch (err) {
        logger.error({ err }, '[suppliers] DELETE /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/suppliers/:id/ledger — Supplier Payables Ledger ──────────────────
router.get('/:id/ledger', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        const supplierId = Number(req.params.id);
        conn = await pool.getConnection();

        const [supplier] = await conn.query(
            `SELECT ${SELECT_COLS}
             FROM suppliers s
             WHERE s.supplier_id = ? AND s.organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [supplierId, orgId]
        );
        if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

        const bales = await conn.query(
            `SELECT bale_id, bale_code, arrival_date, purchase_invoice, fabric_category,
                    purchase_cost, transport_cost, debit_note_amount, short_meters, status
             FROM bales
             WHERE supplier_id = ? AND organization_id = ?
             ORDER BY arrival_date DESC, bale_id DESC`,
            [supplierId, orgId]
        );

        const payments = await conn.query(
            `SELECT sp.*, b.bale_code
             FROM supplier_payments sp
             LEFT JOIN bales b ON b.bale_id = sp.bale_id AND b.organization_id = sp.organization_id
             WHERE sp.supplier_id = ? AND sp.organization_id = ?
             ORDER BY sp.payment_date DESC, sp.supplier_payment_id DESC`,
            [supplierId, orgId]
        );

        const totalPurchases = Math.round(
            bales.reduce((s, b) => s + Number(b.purchase_cost || 0) + Number(b.transport_cost || 0), 0) * 100
        ) / 100;
        const totalDebitNotes = Math.round(
            bales.reduce((s, b) => s + Number(b.debit_note_amount || 0), 0) * 100
        ) / 100;
        const totalPaid = Math.round(
            payments.reduce((s, p) => s + Number(p.amount_paid || 0), 0) * 100
        ) / 100;
        const balancePayable = Math.max(0, Math.round((totalPurchases - totalDebitNotes - totalPaid) * 100) / 100);

        res.json({
            supplier,
            summary: {
                total_purchases: totalPurchases,
                total_debit_notes: totalDebitNotes,
                total_paid: totalPaid,
                balance_payable: balancePayable,
            },
            bales,
            payments,
        });
    } catch (err) {
        logger.error({ err }, '[suppliers] GET /:id/ledger');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/suppliers/:id/payments — Record Mill Payment ────────────────────
router.post('/:id/payments', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { bale_id, amount_paid, payment_date, mode = 'bank', reference_number, notes } = req.body;
    const supplierId = Number(req.params.id);
    const amt = Math.round(Number(amount_paid || 0) * 100) / 100;
    if (!(amt > 0)) return res.status(400).json({ error: 'amount_paid must be greater than 0' });

    const validModes = ['cash', 'bank', 'upi', 'cheque', 'mixed'];
    const safeMode = validModes.includes(mode) ? mode : 'bank';
    const pDate = payment_date || new Date().toISOString().slice(0, 10);

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();

        const [supplier] = await conn.query(
            `SELECT supplier_id FROM suppliers s
             WHERE s.supplier_id = ? AND s.organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [supplierId, orgId]
        );
        if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

        const ins = await conn.query(
            `INSERT INTO supplier_payments
                (organization_id, supplier_id, bale_id, amount_paid, payment_date, mode, reference_number, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [orgId, supplierId, bale_id ? Number(bale_id) : null, amt, pDate, safeMode, reference_number?.trim() || null, notes?.trim() || null]
        );
        const [saved] = await conn.query(
            `SELECT * FROM supplier_payments WHERE supplier_payment_id = ? AND organization_id = ?`,
            [Number(ins.insertId), orgId]
        );
        res.status(201).json({ success: true, payment: saved });
    } catch (err) {
        logger.error({ err }, '[suppliers] POST /:id/payments');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
