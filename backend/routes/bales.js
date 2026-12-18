import express from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { invalidate } from '../middleware/cacheMiddleware.js';
import { cache } from '../middleware/cacheMiddleware.js';
import { flush } from '../cache.js';
import { getOrgId } from '../tenantContext.js';
import { auditFromReq } from '../services/auditService.js';
import { invalidatePortalCaches } from '../services/cacheInvalidation.js';

const router = express.Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ── POST /api/bales ───────────────────────────────────────────────────────────
router.post('/', checkPermission('MANAGE_PRODUCTS'), invalidate('dashboard'), async (req, res) => {
    const {
        bale_code, supplier_id, factory_name, arrival_date,
        purchase_cost, transport_cost, total_rolls,
        fabric_category, purchase_invoice,
        po_id, expected_meters, partial_delivery = false
    } = req.body;

    if (!bale_code || !arrival_date || !purchase_cost || !total_rolls || !fabric_category)
        return res.status(400).json({ error: 'bale_code, arrival_date, purchase_cost, total_rolls, fabric_category are required' });
    if (Number(purchase_cost) < 0 || Number(transport_cost || 0) < 0)
        return res.status(400).json({ error: 'Costs cannot be negative' });
    if (!Number.isInteger(Number(total_rolls)) || Number(total_rolls) < 1)
        return res.status(400).json({ error: 'total_rolls must be a positive integer' });

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [existing] = await conn.query('SELECT bale_id FROM bales WHERE bale_code = ? AND organization_id = ?', [bale_code.trim(), orgId]);
        if (existing) { await conn.rollback(); return res.status(409).json({ error: 'Bale code already exists' }); }

        let resolvedSupplierId = supplier_id || null;
        let resolvedExpectedMeters = expected_meters !== undefined && expected_meters !== '' && expected_meters !== null
            ? Number(expected_meters) : null;

        if (po_id) {
            const [po] = await conn.query(
                `SELECT po_id, supplier_id, expected_meters FROM purchase_orders
                 WHERE po_id = ? AND organization_id = ? FOR UPDATE`,
                [po_id, orgId]
            );
            if (!po) { await conn.rollback(); return res.status(404).json({ error: 'Purchase order not found' }); }
            if (!resolvedSupplierId) resolvedSupplierId = po.supplier_id;
            if (resolvedExpectedMeters === null && Number(po.expected_meters) > 0) {
                resolvedExpectedMeters = Number(po.expected_meters);
            }
        }

        const result = await conn.query(
            `INSERT INTO bales
                (organization_id, bale_code, supplier_id, factory_name, arrival_date, purchase_cost,
                 transport_cost, total_rolls, fabric_category, purchase_invoice, po_id, expected_meters, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received')`,
            [
                orgId, bale_code.trim(), resolvedSupplierId, factory_name?.trim() || null,
                arrival_date, Number(purchase_cost), Number(transport_cost || 0),
                Number(total_rolls), fabric_category.trim(), purchase_invoice?.trim() || null,
                po_id ? Number(po_id) : null, resolvedExpectedMeters
            ]
        );

        if (po_id) {
            await conn.query(
                `UPDATE purchase_orders SET status = ?, updated_at = NOW()
                 WHERE po_id = ? AND organization_id = ?`,
                [partial_delivery ? 'partial' : 'received', Number(po_id), orgId]
            );
        }

        await conn.commit();
        invalidatePortalCaches(orgId);
        res.status(201).json({ success: true, bale_id: Number(result.insertId) });
    } catch (err) {
        if (conn) await conn.rollback();
        res.status(500).json({ error: err.message });
    }
    finally { if (conn) conn.release(); }
});

// ── GET /api/bales ────────────────────────────────────────────────────────────
router.get('/', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT b.bale_id, b.bale_code, b.arrival_date, b.fabric_category,
                    b.purchase_cost, b.transport_cost,
                    ROUND(b.purchase_cost + b.transport_cost, 2) AS total_landed_cost,
                    b.total_rolls, b.status, b.po_id, po.po_number,
                    b.expected_meters, b.short_meters, b.return_reason, b.debit_note_amount,
                    b.purchase_invoice,
                    s.supplier_name,
                    COALESCE(b.factory_name, s.factory_name) AS factory_name,
                    COUNT(t.than_id) AS thans_created,
                    COALESCE(SUM(t.meter_length), 0) AS total_meters,
                    COALESCE(SUM(t.remaining_stock), 0) AS total_remaining
             FROM bales b
             LEFT JOIN purchase_orders po ON b.po_id = po.po_id AND po.organization_id = b.organization_id
             LEFT JOIN suppliers s ON b.supplier_id = s.supplier_id AND s.organization_id = b.organization_id
             LEFT JOIN thans t ON t.bale_id = b.bale_id AND t.organization_id = b.organization_id
             WHERE b.organization_id = ?
             GROUP BY
                b.bale_id, b.bale_code, b.arrival_date, b.fabric_category,
                b.purchase_cost, b.transport_cost, b.total_rolls, b.status,
                b.po_id, po.po_number, b.expected_meters, b.short_meters,
                b.return_reason, b.debit_note_amount,
                b.purchase_invoice, s.supplier_name, b.factory_name
             ORDER BY b.arrival_date DESC, b.bale_id DESC`,
            [orgId]
        );
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── GET /api/bales/:id ────────────────────────────────────────────────────────
router.get('/:id', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    const baleId = Number(req.params.id);
    if (!Number.isInteger(baleId) || baleId <= 0)
        return res.status(400).json({ error: 'Invalid bale ID' });
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [bale] = await conn.query(
            `SELECT b.*, s.supplier_name,
                    COALESCE(b.factory_name, s.factory_name) AS resolved_factory
             FROM bales b
             LEFT JOIN suppliers s ON b.supplier_id = s.supplier_id AND s.organization_id = b.organization_id
             WHERE b.bale_id = ? AND b.organization_id = ?`,
            [baleId, orgId]
        );
        if (!bale) return res.status(404).json({ error: 'Bale not found' });
        res.json(bale);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── POST /api/bales/:id/thans — breakdown bale into thans ─────────────────────
router.post('/:id/thans', checkPermission('MANAGE_PRODUCTS'), invalidate('dashboard'), async (req, res) => {
    const baleId = Number(req.params.id);
    if (!Number.isInteger(baleId) || baleId <= 0)
        return res.status(400).json({ error: 'Invalid bale ID' });

    const { thans } = req.body;
    if (!Array.isArray(thans) || thans.length === 0)
        return res.status(400).json({ error: 'thans array is required and must not be empty' });

    for (let i = 0; i < thans.length; i++) {
        const t = thans[i];
        if (!t.than_code || !t.fabric_type)
            return res.status(400).json({ error: `Row ${i + 1}: than_code and fabric_type are required` });
        if (!t.cost_per_meter || Number(t.cost_per_meter) <= 0)
            return res.status(400).json({ error: `Row ${i + 1}: cost_per_meter must be > 0` });
        if (!t.selling_price || Number(t.selling_price) <= 0)
            return res.status(400).json({ error: `Row ${i + 1}: selling_price must be > 0` });
        if (!t.meter_length || Number(t.meter_length) <= 0)
            return res.status(400).json({ error: `Row ${i + 1}: meter_length must be > 0` });
        if (Number(t.selling_price) < Number(t.cost_per_meter))
            return res.status(400).json({
                error: `Row ${i + 1}: selling_price (${t.selling_price}) is below cost (${t.cost_per_meter}) — please confirm`
            });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [bale] = await conn.query(
            'SELECT bale_id, status, expected_meters FROM bales WHERE bale_id = ? AND organization_id = ?',
            [baleId, orgId]
        );
        if (!bale) return res.status(404).json({ error: 'Bale not found' });

        await conn.beginTransaction();
        const insertedIds = [];

        for (const t of thans) {
            const [dup] = await conn.query('SELECT than_id FROM thans WHERE than_code = ? AND organization_id = ?', [t.than_code.trim(), orgId]);
            if (dup) {
                await conn.rollback();
                return res.status(409).json({ error: `than_code "${t.than_code}" already exists — rolled back` });
            }

            const meterLength = Number(t.meter_length);
            const isRemnant = t.is_remnant ? 1 : (meterLength < 3 ? 1 : 0);
            const result = await conn.query(
                `INSERT INTO thans
                    (organization_id, than_code, bale_id, product_id, fabric_type, color, design, gsm,
                     shade_lot, width_inches, shrinkage_pct, finish_type, is_remnant,
                     meter_length, cost_per_meter, selling_price, remaining_stock,
                     warehouse_location, movement_speed, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 'available')`,
                [
                    orgId, t.than_code.trim(), baleId, t.product_id || null,
                    t.fabric_type.trim(), t.color?.trim() || null, t.design?.trim() || null,
                    t.gsm ? Number(t.gsm) : null,
                    t.shade_lot?.trim() || null,
                    t.width_inches !== undefined && t.width_inches !== '' && t.width_inches !== null ? Number(t.width_inches) : null,
                    t.shrinkage_pct !== undefined && t.shrinkage_pct !== '' && t.shrinkage_pct !== null ? Number(t.shrinkage_pct) : null,
                    t.finish_type?.trim() || null,
                    isRemnant,
                    meterLength,
                    Number(t.cost_per_meter), Number(t.selling_price), meterLength,
                    t.warehouse_location?.trim() || null
                ]
            );
            const thanId = Number(result.insertId);
            insertedIds.push(thanId);

            await conn.query(
                `INSERT INTO inventory_movements
                    (organization_id, than_id, movement_type, quantity, from_location, to_location,
                     reference_type, reference_id, notes, movement_date)
                 VALUES (?, ?, 'stock_in', ?, NULL, ?, 'bale', ?, ?, current_timestamp())`,
                [orgId, thanId, meterLength, t.warehouse_location?.trim() || null, baleId, `Breakdown from bale ${baleId}`]
            );
        }

        await conn.query(
            `UPDATE bales SET status = 'opened' WHERE bale_id = ? AND organization_id = ? AND status = 'received'`,
            [baleId, orgId]
        );

        let shortMeters = null;
        if (bale.expected_meters !== null && Number(bale.expected_meters) > 0) {
            const [agg] = await conn.query(
                `SELECT COALESCE(SUM(meter_length), 0) AS total_m FROM thans WHERE bale_id = ? AND organization_id = ?`,
                [baleId, orgId]
            );
            shortMeters = Math.max(0, Math.round((Number(bale.expected_meters) - Number(agg?.total_m || 0)) * 100) / 100);
            await conn.query(
                `UPDATE bales SET short_meters = ? WHERE bale_id = ? AND organization_id = ?`,
                [shortMeters, baleId, orgId]
            );
        }

        await conn.commit();
        auditFromReq(req, {
            action: 'bale.breakdown',
            resourceType: 'bale',
            resourceId: baleId,
            details: { inserted: insertedIds.length, short_meters: shortMeters },
        });
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});

        res.status(201).json({ success: true, inserted: insertedIds.length, than_ids: insertedIds, short_meters: shortMeters });
    } catch (err) {
        if (conn) await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/bales/:id/thans ──────────────────────────────────────────────────
router.get('/:id/thans', checkPermission('VIEW_OPERATIONS'), async (req, res) => {
    const baleId = Number(req.params.id);
    if (!Number.isInteger(baleId) || baleId <= 0)
        return res.status(400).json({ error: 'Invalid bale ID' });
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT t.than_id, t.than_code, t.fabric_type, t.color, t.design,
                    t.gsm, t.shade_lot, t.width_inches, t.shrinkage_pct, t.finish_type, t.is_remnant,
                    t.meter_length, t.cost_per_meter, t.selling_price,
                    t.remaining_stock, t.warehouse_location, t.movement_speed,
                    t.status, p.product_name, p.category, b.bale_code,
                    ROUND(t.selling_price - t.cost_per_meter, 2) AS margin_per_meter
             FROM thans t
             LEFT JOIN products p ON t.product_id = p.product_id AND p.organization_id = t.organization_id
             LEFT JOIN bales    b ON t.bale_id    = b.bale_id    AND b.organization_id = t.organization_id
             WHERE t.bale_id = ? AND t.organization_id = ?
             ORDER BY t.than_id`,
            [baleId, orgId]
        );
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── POST /api/bales/:id/return — Mill Bale Return / Debit Note ────────────────
router.post('/:id/return', checkPermission('MANAGE_PRODUCTS'), invalidate('dashboard'), async (req, res) => {
    const baleId = Number(req.params.id);
    const { reason, debit_note_amount } = req.body;
    if (!reason?.trim()) return res.status(400).json({ error: 'Return reason is required' });

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [bale] = await conn.query(
            `SELECT bale_id, bale_code, supplier_id, purchase_cost, status
             FROM bales WHERE bale_id = ? AND organization_id = ? FOR UPDATE`,
            [baleId, orgId]
        );
        if (!bale) { await conn.rollback(); return res.status(404).json({ error: 'Bale not found' }); }
        if (bale.status === 'returned') {
            await conn.rollback();
            return res.status(400).json({ error: 'Bale is already marked returned' });
        }

        const debitAmt = debit_note_amount !== undefined && debit_note_amount !== '' && debit_note_amount !== null
            ? Number(debit_note_amount)
            : Number(bale.purchase_cost || 0);

        await conn.query(
            `UPDATE bales
             SET status = 'returned', return_reason = ?, debit_note_amount = ?
             WHERE bale_id = ? AND organization_id = ?`,
            [reason.trim(), debitAmt, baleId, orgId]
        );

        const openThans = await conn.query(
            `SELECT than_id, remaining_stock, warehouse_location
             FROM thans WHERE bale_id = ? AND organization_id = ? AND remaining_stock > 0`,
            [baleId, orgId]
        );

        for (const t of openThans) {
            await conn.query(
                `UPDATE thans SET remaining_stock = 0, status = 'returned', updated_at = NOW()
                 WHERE than_id = ? AND organization_id = ?`,
                [t.than_id, orgId]
            );
            await conn.query(
                `INSERT INTO inventory_movements
                    (organization_id, than_id, movement_type, quantity, from_location, to_location,
                     reference_type, reference_id, notes, movement_date)
                 VALUES (?, ?, 'return', ?, ?, NULL, 'bale_return', ?, ?, current_timestamp())`,
                [orgId, t.than_id, Number(t.remaining_stock), t.warehouse_location || null, baleId, `Mill return: ${reason.trim()}`]
            );
        }

        if (bale.supplier_id) {
            await conn.query(
                `UPDATE suppliers
                 SET return_issues = TRIM(BOTH '; ' FROM CONCAT(COALESCE(return_issues, ''), '; ', ?))
                 WHERE supplier_id = ? AND organization_id = ?`,
                [`Bale ${bale.bale_code}: ${reason.trim()}`, bale.supplier_id, orgId]
            );
        }

        await conn.commit();
        auditFromReq(req, {
            action: 'bale.mill_return',
            resourceType: 'bale',
            resourceId: baleId,
            details: { debit_note_amount: debitAmt, reason: reason.trim(), returned_thans: openThans.length },
        });
        flush(`t:${orgId}:thans:*`).catch(() => {});
        flush('thans:*').catch(() => {});
        res.json({
            success: true,
            bale_id: baleId,
            status: 'returned',
            debit_note_amount: debitAmt,
            returned_thans: openThans.length,
        });
    } catch (err) {
        if (conn) await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
