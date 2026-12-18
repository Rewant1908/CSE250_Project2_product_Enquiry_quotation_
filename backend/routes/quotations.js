/**
 * /api/quotations
 *
 * Phase 5 fixes applied:
 *  1. quotation_number column: auto-generated as KTQ-{YYYY}-{6-digit-padded-id}
 *     written back after INSERT (MariaDB has no GENERATED ALWAYS for non-trivial exprs)
 *  2. status ENUM extended: draft | sent | accepted | declined
 *     (old: pending | accepted | declined  — 'pending' kept as alias for 'draft' on reads)
 *  8. quotations.status lifecycle now matches sales.MEMORY.md:
 *     draft → sent → accepted / declined
 *  8b. WhatsApp notification sent via sendQuotationNotification():
 *     - on POST /  (new quotation created) → notifies customer + dealer if phones exist
 *     - on PATCH /:id/status → sent        → notifies customer when salesperson marks as sent
 *     - on PATCH /:id/status → accepted    → notifies dealer when admin approves quote
 *
 * Schema columns (verified + extended):
 *   quotations      : quotation_id, quotation_number, customer_id, user_id, status,
 *                     total_amount, decline_reason, created_at, updated_at
 *   quotation_items : item_id, quotation_id, product_id, than_id,
 *                     quantity, unit_price_at_time
 *   customers       : customer_id, customer_name, contact_phone, email
 */

import { Router } from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import logger from '../logger.js';
import { sendQuotationNotification } from '../services/whatsappService.js';
import { enqueue, QUEUES, JOBS } from '../queue/index.js';
import { getOrgId } from '../tenantContext.js';
import { ensureOrderForQuotation } from '../services/orderToCashService.js';
import { auditFromReq } from '../services/auditService.js';

const router = Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// Valid lifecycle statuses — matches sales.MEMORY.md draft→sent→accepted/declined
const VALID_STATUSES = ['draft', 'sent', 'accepted', 'declined'];
// backward-compat alias: the old ENUM used 'pending' — treat it as 'draft'
function normaliseStatus(s) {
    return s === 'pending' ? 'draft' : s;
}

/**
 * dispatchNotification(to, template, logLabel)
 * Milestone 1: queued on BullMQ (5 attempts, exponential backoff) so a Meta
 * outage or an API restart no longer loses the message. Falls back to a
 * fire-and-forget inline send when Redis is unavailable.
 * Non-blocking — errors are logged but never bubble up to the HTTP response.
 */
function dispatchNotification(to, template, logLabel, orgId = getOrgId(1)) {
    enqueue(QUEUES.WHATSAPP, JOBS.NOTIFY_QUOTATION, { to, template, logLabel, orgId })
        .then((queued) => {
            if (queued) {
                logger.info({ to, orgId }, `[quotations] WhatsApp notification queued (${logLabel})`);
                return;
            }
            return sendQuotationNotification(to, template, orgId)
                .then(() => logger.info({ to, orgId }, `[quotations] WhatsApp notification sent (${logLabel})`));
        })
        .catch(err => logger.warn({ err, to }, `[quotations] WhatsApp notification failed (${logLabel}) — non-critical`));
}

/**
 * notifyCustomer(phone, logLabel, templateData)
 * Sends a quotation notification for a phone number (strips leading + if present).
 */
async function notifyCustomer(phone, logLabel, templateData = null, orgId = getOrgId(1)) {
    if (!phone) return;
    // Normalise: remove +, spaces, dashes
    const to = String(phone).replace(/[\s\-+]/g, '');
    const template = templateData ? buildQuotationTemplatePayload(templateData) : {}
    dispatchNotification(to, template, logLabel, orgId);
}

async function notifyDealer(phone, logLabel, templateName, templateData, orgId = getOrgId(1)) {
    if (!phone) return;
    const to = String(phone).replace(/[\s\-+]/g, '');
    const template = buildDealerQuoteTemplatePayload(templateName, templateData);
    dispatchNotification(to, template, `dealer ${logLabel}`, orgId);
}

function buildQuotationTemplateData({ customer_name, quotation_number, total_amount }) {
    return {
        customer_name: String(customer_name || 'Customer'),
        quotation_number: String(quotation_number || ''),
        total_amount: Number(total_amount || 0).toFixed(2),
    };
}

function buildQuotationTemplatePayload(templateData) {
    return {
        components: [{
            type: 'body',
            parameters: [
                { type: 'text', text: String(templateData.customer_name || 'Customer') },
                { type: 'text', text: String(templateData.quotation_number || '') },
                { type: 'text', text: String(templateData.total_amount ?? '') },
            ]
        }]
    };
}

function buildDealerQuoteTemplatePayload(templateName, templateData) {
    return {
        name: templateName,
        language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || undefined,
        components: [{
            type: 'body',
            parameters: [
                { type: 'text', text: String(templateData.dealer_name || 'Dealer') },
                { type: 'text', text: String(templateData.quotation_number || '') },
                { type: 'text', text: String(templateData.total_amount ?? '') },
            ]
        }]
    };
}

async function getDealerNotificationTarget(conn, userId) {
    if (!userId) return null;
    try {
        const [dealer] = await conn.query(
            `SELECT
                u.user_id,
                COALESCE(u.username, r.shop_name, 'Dealer') AS dealer_name,
                r.phone AS dealer_phone
             FROM users u
             LEFT JOIN retailers r
                    ON r.assigned_user_id = u.user_id
                   AND (r.is_deleted = 0 OR r.is_deleted IS NULL)
             WHERE u.user_id = ?
             LIMIT 1`,
            [userId]
        );
        return dealer || null;
    } catch (err) {
        logger.warn({ err, userId }, '[quotations] dealer WhatsApp lookup failed — non-critical');
        return null;
    }
}

// Helper: COALESCE quotation_number so legacy rows (NULL) always get KTQ-YYYY-XXXXXX format
// Uses the row's created_at year if available, else current year.
const QN_EXPR = `COALESCE(q.quotation_number,
    CONCAT('KTQ-', YEAR(q.created_at), '-', LPAD(q.quotation_id, 6, '0')))
    AS quotation_number`;

/// ── GET /api/quotations ───────────────────────────────────────────────────────
router.get('/', checkPermission('VIEW_QUOTATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const isPrivileged = req.user.role === 'admin' || req.user.role === 'owner';
        const rows = isPrivileged
            ? await conn.query(`
                SELECT q.quotation_id, ${QN_EXPR},
                       q.user_id, c.customer_name, c.contact_phone,
                       q.total_amount, q.status, q.decline_reason, q.created_at,
                       o.order_id, o.order_number, o.status AS order_status, o.expected_dispatch,
                       d.dispatch_id, d.delivery_status, d.transporter_name, d.lr_number, d.vehicle_number, d.tracking_number,
                       inv.invoice_id, inv.invoice_number, inv.status AS invoice_status,
                       inv.total_amount AS invoice_total, inv.amount_paid AS invoice_paid
                FROM quotations q
                LEFT JOIN customers c  ON c.customer_id  = q.customer_id  AND c.organization_id = q.organization_id
                LEFT JOIN orders o     ON o.quotation_id = q.quotation_id AND o.organization_id = q.organization_id
                LEFT JOIN dispatches d ON d.order_id     = o.order_id     AND d.organization_id = q.organization_id
                LEFT JOIN invoices inv ON inv.order_id   = o.order_id     AND inv.organization_id = q.organization_id
                WHERE q.organization_id = ?
                ORDER BY q.created_at DESC`, [orgId])
            : await conn.query(`
                SELECT q.quotation_id, ${QN_EXPR},
                       q.user_id, c.customer_name, c.contact_phone,
                       q.total_amount, q.status, q.decline_reason, q.created_at,
                       o.order_id, o.order_number, o.status AS order_status,
                       d.delivery_status, d.transporter_name, d.lr_number, d.vehicle_number,
                       inv.invoice_id, inv.invoice_number, inv.status AS invoice_status
                FROM quotations q
                LEFT JOIN customers c  ON c.customer_id  = q.customer_id  AND c.organization_id = q.organization_id
                LEFT JOIN orders o     ON o.quotation_id = q.quotation_id AND o.organization_id = q.organization_id
                LEFT JOIN dispatches d ON d.order_id     = o.order_id     AND d.organization_id = q.organization_id
                LEFT JOIN invoices inv ON inv.order_id   = o.order_id     AND inv.organization_id = q.organization_id
                WHERE q.organization_id = ? AND q.user_id = ?
                ORDER BY q.created_at DESC`, [orgId, req.user.user_id]);

        res.json(rows.map(r => ({ ...r, status: normaliseStatus(r.status) })));
    } catch (err) {
        logger.error({ err }, '[quotations] GET /');
        res.status(500).json({ success: false, error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/quotations/:id ───────────────────────────────────────────────────
router.get('/:id', checkPermission('VIEW_QUOTATIONS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [quotation] = await conn.query(`
            SELECT q.quotation_id, ${QN_EXPR},
                   q.user_id, q.customer_id,
                   c.customer_name, c.contact_phone,
                   q.total_amount, q.status, q.decline_reason, q.created_at
            FROM quotations q
            LEFT JOIN customers c ON c.customer_id = q.customer_id AND c.organization_id = q.organization_id
            WHERE q.quotation_id = ? AND q.organization_id = ?`, [req.params.id, orgId]);

        if (!quotation) return res.status(404).json({ error: 'Quotation not found' });

        const items = await conn.query(`
            SELECT qi.item_id, qi.product_id, qi.than_id,
                   COALESCE(p.product_name, 'Unknown Product') AS product_name,
                   COALESCE(t.than_code, '')                   AS than_code,
                   COALESCE(t.fabric_type, '')                 AS fabric_type,
                   t.shade_lot, t.width_inches,
                   qi.quantity, qi.unit_price_at_time,
                   (qi.quantity * qi.unit_price_at_time)       AS line_total
            FROM quotation_items qi
            LEFT JOIN products p ON p.product_id = qi.product_id AND p.organization_id = qi.organization_id
            LEFT JOIN thans    t ON t.than_id    = qi.than_id AND t.organization_id = qi.organization_id
            WHERE qi.quotation_id = ? AND qi.organization_id = ?
            ORDER BY qi.item_id`, [req.params.id, orgId]);

        res.json({ ...quotation, status: normaliseStatus(quotation.status), items });
    } catch (err) {
        logger.error({ err }, '[quotations] GET /:id');
        res.status(500).json({ success: false, error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/quotations ──────────────────────────────────────────────────────
// Body: { customer_name, contact_phone?, items: [{ product_id, than_id?, quantity, unit_price_at_time }] }
router.post('/', checkPermission('CREATE_QUOTATION'), async (req, res) => {
    const { customer_name, contact_phone, items = [] } = req.body;

    if (!customer_name?.trim()) return res.status(400).json({ error: 'customer_name is required' });
    if (!items.length)          return res.status(400).json({ error: 'At least one item is required' });

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        // Upsert customer within tenant
        let [customer] = await conn.query(
            'SELECT customer_id FROM customers WHERE customer_name = ? AND organization_id = ?',
            [customer_name.trim(), orgId]
        );
        let customer_id;
        if (customer) {
            customer_id = customer.customer_id;
        } else {
            const r = await conn.query(
                'INSERT INTO customers (organization_id, customer_name, contact_phone) VALUES (?, ?, ?)',
                [orgId, customer_name.trim(), contact_phone?.trim() || null]
            );
            customer_id = Number(r.insertId);
        }

        const total_amount = items.reduce(
            (sum, i) => sum + (Number(i.quantity) * Number(i.unit_price_at_time || i.unit_price || 0)), 0
        );

        // Insert with status 'draft' (lifecycle start per sales.MEMORY.md)
        const result = await conn.query(
            `INSERT INTO quotations (organization_id, customer_id, user_id, status, total_amount)
             VALUES (?, ?, ?, 'draft', ?)`,
            [orgId, customer_id, req.user.user_id, total_amount]
        );
        const quotation_id = Number(result.insertId);

        // Generate quotation_number: KTQ-YYYY-000001
        const year = new Date().getFullYear();
        const quotation_number = `KTQ-${year}-${String(quotation_id).padStart(6, '0')}`;
        await conn.query(
            'UPDATE quotations SET quotation_number = ? WHERE quotation_id = ? AND organization_id = ?',
            [quotation_number, quotation_id, orgId]
        );

        for (const item of items) {
            await conn.query(
                `INSERT INTO quotation_items
                    (organization_id, quotation_id, product_id, than_id, quantity, unit_price_at_time)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    orgId,
                    quotation_id,
                    item.product_id || null,
                    item.than_id    || null,
                    Number(item.quantity),
                    Number(item.unit_price_at_time || item.unit_price || 0)
                ]
            );
        }

        await conn.commit();

        // ── WhatsApp: notify customer that a quotation has been created ──────
        // Fires after commit so HTTP response is never delayed by WhatsApp API.
        notifyCustomer(contact_phone, `POST quotation_id=${quotation_id}`,
            buildQuotationTemplateData({
                customer_name: customer_name.trim(),
                quotation_number,
                total_amount
            })
        );

        // ── WhatsApp: notify dealer that their quote has been raised ─────────
        const dealer = await getDealerNotificationTarget(conn, req.user.user_id);
        notifyDealer(
            dealer?.dealer_phone,
            `POST quotation_id=${quotation_id}`,
            process.env.WHATSAPP_QUOTE_RAISED_TEMPLATE || 'quote_raised',
            {
                dealer_name: dealer?.dealer_name || customer_name.trim(),
                quotation_number,
                total_amount: Number(total_amount || 0).toFixed(2),
            }
        );

        res.status(201).json({ success: true, quotation_id, quotation_number });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[quotations] POST /');
        res.status(500).json({ success: false, error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── PATCH /api/quotations/:id/status ─────────────────────────────────────────
// Lifecycle: draft → sent → accepted | declined
router.patch('/:id/status', checkPermission('MANAGE_QUOTATION_STATUS'), async (req, res) => {
    const rawStatus      = req.body.status;
    const decline_reason = req.body.decline_reason || '';
    const status         = normaliseStatus(rawStatus);

    if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({
            error: `status must be one of: ${VALID_STATUSES.join(', ')} (or 'pending' as alias for 'draft')`
        });
    }
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const updateResult = await conn.query(
            `UPDATE quotations SET status = ?, decline_reason = ?, updated_at = NOW()
             WHERE quotation_id = ? AND organization_id = ?`,
            [status, decline_reason, req.params.id, orgId]
        );
        if (Number(updateResult.affectedRows) === 0) {
            return res.status(404).json({ error: 'Quotation not found or access denied' });
        }

        auditFromReq(req, {
            action: `quotation.status.${status}`,
            resourceType: 'quotation',
            resourceId: req.params.id,
            details: { status, decline_reason },
        });

        let createdOrder = null;
        if (status === 'accepted') {
            const { order } = await ensureOrderForQuotation(conn, orgId, Number(req.params.id));
            createdOrder = order;
        }

        if (status === 'sent' || status === 'accepted') {
            const [row] = await conn.query(
                `SELECT q.user_id, c.contact_phone
                 FROM quotations q
                 LEFT JOIN customers c ON c.customer_id = q.customer_id AND c.organization_id = q.organization_id
                 WHERE q.quotation_id = ? AND q.organization_id = ?`,
                [req.params.id, orgId]
            );
            const [quotationMeta] = await conn.query(
                `SELECT ${QN_EXPR}, q.total_amount, c.customer_name
                 FROM quotations q
                 LEFT JOIN customers c ON c.customer_id = q.customer_id AND c.organization_id = q.organization_id
                 WHERE q.quotation_id = ? AND q.organization_id = ?`,
                [req.params.id, orgId]
            );

            const templateData = buildQuotationTemplateData({
                    customer_name: quotationMeta?.customer_name || 'Customer',
                    quotation_number: quotationMeta?.quotation_number || `#${req.params.id}`,
                    total_amount: quotationMeta?.total_amount || 0,
            });

            // ── WhatsApp: notify customer when salesperson marks quotation as 'sent' ──
            if (status === 'sent') {
                notifyCustomer(row?.contact_phone, `PATCH status=sent quotation_id=${req.params.id}`, templateData, orgId);
            }

            // ── WhatsApp: notify dealer when admin accepts/approves quotation ──
            if (status === 'accepted') {
                const dealer = await getDealerNotificationTarget(conn, row?.user_id);
                notifyDealer(
                    dealer?.dealer_phone,
                    `PATCH status=accepted quotation_id=${req.params.id}`,
                    process.env.WHATSAPP_QUOTE_APPROVED_TEMPLATE || 'quote_approved',
                    {
                        dealer_name: dealer?.dealer_name || templateData.customer_name,
                        quotation_number: templateData.quotation_number,
                        total_amount: templateData.total_amount,
                    },
                    orgId
                );
            }
        }

        res.json({ success: true, status, order: createdOrder });
    } catch (err) {
        logger.error({ err }, '[quotations] PATCH /:id/status');
        res.status(500).json({ success: false, error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
