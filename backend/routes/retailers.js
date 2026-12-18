/**
 * /api/retailers
 *
 * Phase 5 fixes applied:
 *  3. preferred_categories_json now returned in GET / and GET /:id
 *  7. Soft deletes: DELETE now sets is_deleted=1 + deleted_at instead of hard-DELETE
 *  9. assigned_user_id FK: salespeople filter to their own retailers unless admin
 *
 * Column name mapping (route → DB):
 *   owner_name    → contact_person
 *   contact_phone → phone
 *   city          → N/A (not in schema)
 *   credit_limit  → N/A (not in schema)
 */
import { Router } from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import logger from '../logger.js';
import { getOrgId } from '../tenantContext.js';
import { recordPaymentOnInvoice } from '../services/orderToCashService.js';
import { invalidatePortalCaches } from '../services/cacheInvalidation.js';

const router = Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// Used in SELECT queries that alias the table as `r`
const SOFT_DELETE_FILTER = `(r.is_deleted = 0 OR r.is_deleted IS NULL)`;
// Used in UPDATE/DELETE queries with no alias
const SOFT_DELETE_FILTER_NO_ALIAS = `(is_deleted = 0 OR is_deleted IS NULL)`;

// ── GET /api/retailers ─────────────────────────────────────────────────────────
router.get('/', checkPermission('VIEW_RETAILERS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();

        const isAdmin = req.user.role === 'admin' || req.user.role === 'owner';
        const userClause = isAdmin ? '' : 'AND (r.assigned_user_id = ? OR r.assigned_user_id IS NULL)';
        const userParam  = isAdmin ? [orgId] : [orgId, req.user.user_id];

        const rows = await conn.query(
            `SELECT r.retailer_id, r.shop_name,
                    r.contact_person, r.phone,
                    r.market_location, r.payment_pattern,
                    r.preferred_categories, r.preferred_price_segment,
                    r.preferred_categories_json,
                    r.outstanding_balance,
                    r.credit_limit, r.credit_days, r.gst_vat_number,
                    r.average_order_size, r.seasonal_trends, r.notes,
                    r.assigned_user_id,
                    u.username AS assigned_to,
                    r.created_at
             FROM retailers r
             LEFT JOIN users u ON u.user_id = r.assigned_user_id
             WHERE r.organization_id = ? AND ${SOFT_DELETE_FILTER} ${userClause}
             ORDER BY r.shop_name`,
            userParam
        );

        const parsed = rows.map(r => ({
            ...r,
            preferred_categories_json: tryParseJson(r.preferred_categories_json)
        }));

        res.json(parsed);
    } catch (err) {
        logger.error({ err }, '[retailers] GET /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/retailers/:id/ledger — Full invoices & payment statement ────────
router.get('/:id/ledger', checkPermission('VIEW_RETAILERS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        const retailerId = Number(req.params.id);
        conn = await pool.getConnection();
        const [retailer] = await conn.query(
            `SELECT r.retailer_id, r.shop_name, r.contact_person, r.phone, r.market_location,
                    r.payment_pattern, r.outstanding_balance, r.credit_limit, r.credit_days,
                    r.gst_vat_number
             FROM retailers r
             WHERE r.retailer_id = ? AND r.organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [retailerId, orgId]
        );
        if (!retailer) return res.status(404).json({ error: 'Retailer not found' });

        const invoices = await conn.query(
            `SELECT inv.*,
                    GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                    CASE
                        WHEN inv.status <> 'paid' AND inv.due_date < CURDATE() THEN 'overdue'
                        ELSE inv.status
                    END AS effective_status,
                    DATEDIFF(CURDATE(), inv.due_date) AS days_past_due,
                    o.order_number, q.quotation_number
             FROM invoices inv
             LEFT JOIN orders o     ON o.order_id     = inv.order_id     AND o.organization_id = inv.organization_id
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = inv.organization_id
             WHERE inv.retailer_id = ? AND inv.organization_id = ?
             ORDER BY inv.invoice_date DESC, inv.invoice_id DESC`,
            [retailerId, orgId]
        );

        const payments = await conn.query(
            `SELECT p.*, inv.invoice_number
             FROM payments p
             LEFT JOIN invoices inv ON inv.invoice_id = p.invoice_id AND inv.organization_id = p.organization_id
             WHERE p.retailer_id = ? AND p.organization_id = ?
             ORDER BY p.payment_date DESC, p.payment_id DESC
             LIMIT 100`,
            [retailerId, orgId]
        );

        const totalInvoiced = invoices.reduce((s, i) => s + Number(i.total_amount || 0), 0);
        const totalPaid = payments.reduce((s, p) => s + Number(p.amount_paid || 0), 0);
        const overdueAmount = invoices
            .filter(i => i.effective_status === 'overdue')
            .reduce((s, i) => s + Number(i.balance_due || 0), 0);
        const openInvoiceCount = invoices.filter(i => i.status !== 'paid').length;

        res.json({
            retailer,
            invoices,
            payments,
            summary: {
                total_invoiced: Math.round(totalInvoiced * 100) / 100,
                total_paid: Math.round(totalPaid * 100) / 100,
                overdue_amount: Math.round(overdueAmount * 100) / 100,
                open_invoice_count: openInvoiceCount,
                outstanding_balance: Number(retailer.outstanding_balance || 0),
            },
        });
    } catch (err) {
        logger.error({ err }, '[retailers] GET /:id/ledger');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/retailers/:id/payments — Record payment (invoice or FIFO) ───────
router.post('/:id/payments', checkPermission('RECORD_PAYMENT'), async (req, res) => {
    const { invoice_id, amount_paid, payment_date, mode = 'cash', reference_number, notes } = req.body;
    const retailerId = Number(req.params.id);
    const totalAmt = Math.round(Number(amount_paid || 0) * 100) / 100;

    if (!(totalAmt > 0)) {
        return res.status(400).json({ error: 'amount_paid must be greater than 0' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [retailer] = await conn.query(
            `SELECT retailer_id, outstanding_balance FROM retailers
             WHERE retailer_id = ? AND organization_id = ? AND ${SOFT_DELETE_FILTER_NO_ALIAS}
             FOR UPDATE`,
            [retailerId, orgId]
        );
        if (!retailer) {
            await conn.rollback();
            return res.status(404).json({ error: 'Retailer not found' });
        }

        const allocations = [];
        if (invoice_id) {
            const alloc = await recordPaymentOnInvoice(conn, orgId, Number(invoice_id), {
                amount_paid: totalAmt,
                payment_date,
                mode,
                reference_number,
                notes,
            });
            allocations.push(alloc);
        } else {
            // Auto-FIFO across oldest open invoices for this retailer
            const openInvoices = await conn.query(
                `SELECT invoice_id, total_amount, amount_paid
                 FROM invoices
                 WHERE retailer_id = ? AND organization_id = ? AND status <> 'paid'
                 ORDER BY due_date ASC, invoice_id ASC
                 FOR UPDATE`,
                [retailerId, orgId]
            );

            let remainingToAllocate = totalAmt;
            for (const inv of openInvoices) {
                if (remainingToAllocate <= 0.005) break;
                const due = Math.round((Number(inv.total_amount) - Number(inv.amount_paid || 0)) * 100) / 100;
                if (due <= 0) continue;
                const payThis = Math.min(remainingToAllocate, due);
                const alloc = await recordPaymentOnInvoice(conn, orgId, inv.invoice_id, {
                    amount_paid: payThis,
                    payment_date,
                    mode,
                    reference_number,
                    notes: notes || 'FIFO ledger collection',
                });
                allocations.push(alloc);
                remainingToAllocate = Math.round((remainingToAllocate - payThis) * 100) / 100;
            }

            // Any leftover settles pre-invoice opening outstanding_balance
            if (remainingToAllocate > 0.005) {
                await conn.query(
                    `UPDATE retailers
                     SET outstanding_balance = GREATEST(outstanding_balance - ?, 0)
                     WHERE retailer_id = ? AND organization_id = ?`,
                    [remainingToAllocate, retailerId, orgId]
                );
            }
        }

        const [updatedRetailer] = await conn.query(
            `SELECT outstanding_balance FROM retailers WHERE retailer_id = ? AND organization_id = ?`,
            [retailerId, orgId]
        );

        await conn.commit();
        invalidatePortalCaches(orgId);
        res.status(201).json({
            success: true,
            amount_paid: totalAmt,
            allocations,
            outstanding_balance: Number(updatedRetailer?.outstanding_balance || 0),
        });
    } catch (err) {
        if (conn) await conn.rollback();
        const code = err.statusCode || 500;
        if (code >= 500) logger.error({ err }, '[retailers] POST /:id/payments');
        res.status(code).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/retailers/:id ────────────────────────────────────────────────
router.get('/:id', checkPermission('VIEW_RETAILERS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [retailer] = await conn.query(
            `SELECT r.*,
                    u.username AS assigned_to
             FROM retailers r
             LEFT JOIN users u ON u.user_id = r.assigned_user_id
             WHERE r.retailer_id = ? AND r.organization_id = ? AND ${SOFT_DELETE_FILTER}`,
            [req.params.id, orgId]
        );
        if (!retailer) return res.status(404).json({ error: 'Retailer not found' });

        retailer.preferred_categories_json = tryParseJson(retailer.preferred_categories_json);
        res.json(retailer);
    } catch (err) {
        logger.error({ err }, '[retailers] GET /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/retailers ─────────────────────────────────────────────────────
router.post('/', checkPermission('CREATE_RETAILER'), async (req, res) => {
    const {
        shop_name, contact_person, phone, market_location,
        payment_pattern, preferred_categories, preferred_price_segment,
        outstanding_balance, credit_limit, credit_days, gst_vat_number,
        assigned_user_id, notes
    } = req.body;

    if (!shop_name?.trim()) return res.status(400).json({ error: 'shop_name is required' });

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `INSERT INTO retailers
                (organization_id, shop_name, contact_person, phone, market_location,
                 payment_pattern, preferred_categories, preferred_price_segment,
                 outstanding_balance, credit_limit, credit_days, gst_vat_number,
                 assigned_user_id, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                shop_name.trim(),
                contact_person?.trim() || null,
                phone?.trim() || null,
                market_location?.trim() || null,
                payment_pattern || 'on_delivery',
                preferred_categories || null,
                preferred_price_segment || 'mixed',
                outstanding_balance || 0,
                credit_limit !== undefined && credit_limit !== '' && credit_limit !== null ? Number(credit_limit) : null,
                credit_days !== undefined && credit_days !== '' && credit_days !== null ? Number(credit_days) : 30,
                gst_vat_number?.trim() || null,
                assigned_user_id || req.user.user_id,
                notes?.trim() || null
            ]
        );
        res.status(201).json({ success: true, retailer_id: Number(result.insertId) });
    } catch (err) {
        logger.error({ err }, '[retailers] POST /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── PUT /api/retailers/:id ────────────────────────────────────────────────────
router.put('/:id', checkPermission('UPDATE_RETAILER'), async (req, res) => {
    const {
        shop_name, contact_person, phone, market_location,
        payment_pattern, preferred_categories, preferred_price_segment,
        outstanding_balance, credit_limit, credit_days, gst_vat_number,
        assigned_user_id, notes
    } = req.body;

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const parsedCreditLimit = credit_limit === '' ? null : (credit_limit !== undefined ? credit_limit : undefined);
        const result = await conn.query(
            `UPDATE retailers SET
                shop_name              = COALESCE(?, shop_name),
                contact_person         = COALESCE(?, contact_person),
                phone                  = COALESCE(?, phone),
                market_location        = COALESCE(?, market_location),
                payment_pattern        = COALESCE(?, payment_pattern),
                preferred_categories   = COALESCE(?, preferred_categories),
                preferred_price_segment= COALESCE(?, preferred_price_segment),
                outstanding_balance    = COALESCE(?, outstanding_balance),
                credit_limit           = ${parsedCreditLimit === null ? 'NULL' : 'COALESCE(?, credit_limit)'},
                credit_days            = COALESCE(?, credit_days),
                gst_vat_number         = COALESCE(?, gst_vat_number),
                assigned_user_id       = COALESCE(?, assigned_user_id),
                notes                  = COALESCE(?, notes)
             WHERE retailer_id = ? AND organization_id = ? AND ${SOFT_DELETE_FILTER_NO_ALIAS}`,
            [
                shop_name || null, contact_person || null, phone || null,
                market_location || null, payment_pattern || null,
                preferred_categories || null, preferred_price_segment || null,
                outstanding_balance ?? null,
                ...(parsedCreditLimit === null ? [] : [parsedCreditLimit ?? null]),
                credit_days !== undefined && credit_days !== '' ? Number(credit_days) : null,
                gst_vat_number !== undefined ? (gst_vat_number?.trim() || null) : null,
                assigned_user_id || null,
                notes || null,
                req.params.id,
                orgId
            ]
        );
        if (Number(result.affectedRows) === 0) {
            return res.status(404).json({ error: 'Retailer not found or access denied' });
        }
        res.json({ success: true });
    } catch (err) {
        logger.error({ err }, '[retailers] PUT /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── DELETE /api/retailers/:id — SOFT DELETE ────────────────────────────────────
router.delete('/:id', checkPermission('DELETE_RETAILER'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `UPDATE retailers
             SET is_deleted = 1,
                 deleted_at  = NOW(),
                 deleted_by  = ?
             WHERE retailer_id = ? AND organization_id = ? AND ${SOFT_DELETE_FILTER_NO_ALIAS}`,
            [req.user.user_id, req.params.id, orgId]
        );
        if (Number(result.affectedRows) === 0) {
            return res.status(404).json({ error: 'Retailer not found or already deleted' });
        }
        res.json({ success: true, message: 'Retailer soft-deleted. History preserved.' });
    } catch (err) {
        logger.error({ err }, '[retailers] DELETE /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── helper ───────────────────────────────────────────────────────────────────────────
function tryParseJson(val) {
    if (!val) return null;
    if (typeof val === 'object') return val;
    try { return JSON.parse(val); } catch { return val; }
}

export default router;
