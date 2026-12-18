/**
 * /api/invoices — Admin Tax Invoices & Payment Collection
 *
 * Activates the `invoices` and `payments` tables for Admin ERP Order-to-Cash:
 *   GET  /api/invoices               → List org invoices with overdue detection & balance
 *   GET  /api/invoices/:id           → Full invoice detail (org header, buyer GST, items, payments)
 *   POST /api/invoices               → Generate invoice from order_id, quotation_id, or transaction_id
 *   POST /api/invoices/:id/payments  → Record partial/full payment & update retailer outstanding_balance
 */

import { Router } from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { getOrgId } from '../tenantContext.js';
import logger from '../logger.js';
import {
    createInvoiceForSource,
    ensureOrderForQuotation,
    findRetailerForCustomer,
    getOrgBillingConfig,
    recordPaymentOnInvoice,
} from '../services/orderToCashService.js';

const router = Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ── GET /api/invoices ─────────────────────────────────────────────────────────
router.get('/', checkPermission('MANAGE_INVOICES'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        const { status, retailer_id } = req.query;
        const clauses = ['inv.organization_id = ?'];
        const params = [orgId];

        if (status) {
            if (status === 'overdue') {
                clauses.push(`inv.status IN ('unpaid','partial','overdue') AND inv.due_date < CURDATE()`);
            } else {
                clauses.push('inv.status = ?');
                params.push(status);
            }
        }
        if (retailer_id) {
            clauses.push('inv.retailer_id = ?');
            params.push(Number(retailer_id));
        }

        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT inv.*,
                    GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                    CASE
                        WHEN inv.status <> 'paid' AND inv.due_date < CURDATE() THEN 'overdue'
                        ELSE inv.status
                    END AS effective_status,
                    DATEDIFF(CURDATE(), inv.due_date) AS days_past_due,
                    o.order_number, o.quotation_id,
                    q.quotation_number,
                    COALESCE(r.shop_name, c.customer_name, 'Walk-in') AS party_name,
                    COALESCE(r.phone, c.contact_phone) AS party_phone,
                    r.gst_vat_number
             FROM invoices inv
             LEFT JOIN orders o     ON o.order_id = inv.order_id AND o.organization_id = inv.organization_id
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = inv.organization_id
             LEFT JOIN retailers r  ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
             LEFT JOIN customers c  ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY inv.invoice_date DESC, inv.invoice_id DESC
             LIMIT 250`,
            params
        );
        res.json(rows);
    } catch (err) {
        logger.error({ err }, '[invoices] GET /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/invoices/:id ─────────────────────────────────────────────────────
router.get('/:id', checkPermission('MANAGE_INVOICES'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [inv] = await conn.query(
            `SELECT inv.*,
                    GREATEST(inv.total_amount - inv.amount_paid, 0) AS balance_due,
                    CASE
                        WHEN inv.status <> 'paid' AND inv.due_date < CURDATE() THEN 'overdue'
                        ELSE inv.status
                    END AS effective_status,
                    o.order_number, o.quotation_id, o.status AS order_status,
                    q.quotation_number,
                    COALESCE(r.shop_name, c.customer_name, 'Walk-in Customer') AS party_name,
                    r.contact_person AS party_contact,
                    COALESCE(r.phone, c.contact_phone) AS party_phone,
                    r.market_location AS party_location,
                    r.gst_vat_number  AS party_gst_vat
             FROM invoices inv
             LEFT JOIN orders o     ON o.order_id = inv.order_id AND o.organization_id = inv.organization_id
             LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = inv.organization_id
             LEFT JOIN retailers r  ON r.retailer_id = inv.retailer_id AND r.organization_id = inv.organization_id
             LEFT JOIN customers c  ON c.customer_id = inv.customer_id AND c.organization_id = inv.organization_id
             WHERE inv.invoice_id = ? AND inv.organization_id = ?`,
            [req.params.id, orgId]
        );
        if (!inv) return res.status(404).json({ error: 'Invoice not found' });

        const org = await getOrgBillingConfig(conn, orgId);

        let items = [];
        if (inv.quotation_id) {
            items = await conn.query(
                `SELECT qi.item_id, qi.product_id, qi.than_id,
                        COALESCE(p.product_name, t.fabric_type, 'Fabric') AS product_name,
                        t.than_code, t.fabric_type, t.color, t.design,
                        qi.quantity, qi.unit_price_at_time AS unit_price,
                        ROUND(qi.quantity * qi.unit_price_at_time, 2) AS line_total
                 FROM quotation_items qi
                 LEFT JOIN products p ON p.product_id = qi.product_id AND p.organization_id = qi.organization_id
                 LEFT JOIN thans    t ON t.than_id    = qi.than_id    AND t.organization_id = qi.organization_id
                 WHERE qi.quotation_id = ? AND qi.organization_id = ?
                 ORDER BY qi.item_id`,
                [inv.quotation_id, orgId]
            );
        } else if (inv.transaction_id) {
            items = await conn.query(
                `SELECT tx.transaction_id AS item_id, tx.product_id, tx.than_id,
                        COALESCE(p.product_name, t.fabric_type, 'Fabric') AS product_name,
                        t.than_code, t.fabric_type, t.color, t.design,
                        tx.quantity, tx.price AS unit_price, tx.discount,
                        ROUND(tx.quantity * tx.price - tx.discount, 2) AS line_total
                 FROM transactions tx
                 LEFT JOIN products p ON p.product_id = tx.product_id AND p.organization_id = tx.organization_id
                 LEFT JOIN thans    t ON t.than_id    = tx.than_id    AND t.organization_id = tx.organization_id
                 WHERE tx.transaction_id = ? AND tx.organization_id = ?`,
                [inv.transaction_id, orgId]
            );
        }

        const payments = await conn.query(
            `SELECT * FROM payments
             WHERE invoice_id = ? AND organization_id = ?
             ORDER BY payment_date DESC, payment_id DESC`,
            [inv.invoice_id, orgId]
        );

        res.json({
            ...inv,
            organization: org,
            items,
            payments,
        });
    } catch (err) {
        logger.error({ err }, '[invoices] GET /:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/invoices ────────────────────────────────────────────────────────
// Body: { order_id? | quotation_id? | transaction_id?, tax_rate?, invoice_date?, credit_days?, initial_paid?, payment_mode?, notes? }
router.post('/', checkPermission('MANAGE_INVOICES'), async (req, res) => {
    const {
        order_id,
        quotation_id,
        transaction_id,
        tax_rate,
        invoice_date,
        credit_days,
        initial_paid = 0,
        payment_mode = 'cash',
        reference_number,
        notes,
    } = req.body;

    if (!order_id && !quotation_id && !transaction_id) {
        return res.status(400).json({ error: 'Provide order_id, quotation_id, or transaction_id' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        let targetOrderId = order_id ? Number(order_id) : null;
        let targetTxnId = transaction_id ? Number(transaction_id) : null;
        let retailerId = null;
        let customerId = null;
        let subtotal = 0;

        if (quotation_id && !targetOrderId) {
            const [q] = await conn.query(
                `SELECT quotation_id, status FROM quotations WHERE quotation_id = ? AND organization_id = ?`,
                [quotation_id, orgId]
            );
            if (!q) { await conn.rollback(); return res.status(404).json({ error: 'Quotation not found' }); }
            if (q.status !== 'accepted') {
                await conn.rollback();
                return res.status(400).json({ error: 'Quotation must be accepted before generating an invoice' });
            }
            const { order } = await ensureOrderForQuotation(conn, orgId, q.quotation_id);
            targetOrderId = order.order_id;
        }

        if (targetOrderId) {
            const [ord] = await conn.query(
                `SELECT o.*, q.total_amount AS quotation_amount
                 FROM orders o
                 LEFT JOIN quotations q ON q.quotation_id = o.quotation_id AND q.organization_id = o.organization_id
                 WHERE o.order_id = ? AND o.organization_id = ?`,
                [targetOrderId, orgId]
            );
            if (!ord) { await conn.rollback(); return res.status(404).json({ error: 'Order not found' }); }
            customerId = ord.customer_id || null;
            retailerId = ord.retailer_id || null;
            if (!retailerId && customerId) {
                const matched = await findRetailerForCustomer(conn, orgId, customerId);
                retailerId = matched?.retailer_id || null;
            }
            subtotal = Number(ord.quotation_amount || 0);
        } else if (targetTxnId) {
            const [tx] = await conn.query(
                `SELECT * FROM transactions WHERE transaction_id = ? AND organization_id = ?`,
                [targetTxnId, orgId]
            );
            if (!tx) { await conn.rollback(); return res.status(404).json({ error: 'Transaction not found' }); }
            retailerId = tx.retailer_id || null;
            subtotal = Math.max(0, Number(tx.price) * Number(tx.quantity) - Number(tx.discount || 0));
        }

        const { invoice, created } = await createInvoiceForSource(conn, orgId, {
            orderId: targetOrderId,
            transactionId: targetTxnId,
            retailerId,
            customerId,
            subtotal,
            taxRate: tax_rate,
            invoiceDate: invoice_date,
            creditDays: credit_days,
            initialPaid: initial_paid,
            paymentMode: payment_mode,
            referenceNumber: reference_number,
            notes,
            updateRetailerBalance: true,
        });

        await conn.commit();
        res.status(created ? 201 : 200).json({ success: true, created, invoice });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[invoices] POST /');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/invoices/:id/payments ───────────────────────────────────────────
router.post('/:id/payments', checkPermission('RECORD_PAYMENT'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const result = await recordPaymentOnInvoice(conn, orgId, Number(req.params.id), req.body || {});
        await conn.commit();
        res.status(201).json({ success: true, ...result });
    } catch (err) {
        if (conn) await conn.rollback();
        const code = err.statusCode || 500;
        if (code >= 500) logger.error({ err }, '[invoices] POST /:id/payments');
        res.status(code).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
