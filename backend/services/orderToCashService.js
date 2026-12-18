/**
 * orderToCashService.js — Shared Textile ERP Order-to-Cash Domain Helpers
 *
 * Centralizes tenant-scoped order creation, credit limit validation, tax invoice
 * generation, and invoice payment reconciliation so routes and AI agent tools
 * share one consistent transactional source of truth.
 */

export async function getOrgBillingConfig(conn, orgId) {
    const [org] = await conn.query(
        `SELECT organization_id, name, slug, currency, tax_rate, invoice_prefix, logo_url, plan, phone, email, address
         FROM organizations WHERE organization_id = ? LIMIT 1`,
        [orgId]
    );
    return org || {
        organization_id: orgId,
        name: 'KT Impex',
        slug: 'kt-impex',
        currency: 'NPR',
        tax_rate: 18.00,
        invoice_prefix: 'KTI',
        logo_url: null,
        plan: 'starter',
        phone: null,
        email: null,
        address: null,
    };
}

/**
 * Resolve linked retailer row for a customer (direct FK first, then name/phone fallback).
 */
export async function findRetailerForCustomer(conn, orgId, customerId) {
    if (!customerId) return null;
    const [direct] = await conn.query(
        `SELECT retailer_id, shop_name, credit_limit, credit_days, outstanding_balance,
                payment_pattern, gst_vat_number
         FROM retailers
         WHERE customer_id = ? AND organization_id = ?
           AND (is_deleted = 0 OR is_deleted IS NULL)
         LIMIT 1`,
        [customerId, orgId]
    );
    if (direct) return direct;

    const [cust] = await conn.query(
        `SELECT customer_name, contact_phone FROM customers
         WHERE customer_id = ? AND organization_id = ? LIMIT 1`,
        [customerId, orgId]
    );
    if (!cust) return null;

    const [matched] = await conn.query(
        `SELECT retailer_id, shop_name, credit_limit, credit_days, outstanding_balance,
                payment_pattern, gst_vat_number
         FROM retailers
         WHERE organization_id = ?
           AND (is_deleted = 0 OR is_deleted IS NULL)
           AND (shop_name = ? OR (? IS NOT NULL AND phone = ?))
         LIMIT 1`,
        [orgId, cust.customer_name, cust.contact_phone || null, cust.contact_phone || null]
    );
    return matched || null;
}

/**
 * Check whether adding `additionalAmount` to credit exposure breaches retailer's credit_limit.
 */
export async function checkRetailerCredit(conn, orgId, retailerId, additionalAmount = 0) {
    if (!retailerId) {
        return {
            retailer: null,
            creditLimit: null,
            creditDays: 30,
            currentOutstanding: 0,
            projectedOutstanding: 0,
            exceedsLimit: false,
        };
    }

    const [retailer] = await conn.query(
        `SELECT retailer_id, shop_name, credit_limit, credit_days, outstanding_balance,
                payment_pattern, gst_vat_number
         FROM retailers
         WHERE retailer_id = ? AND organization_id = ?
           AND (is_deleted = 0 OR is_deleted IS NULL)
         LIMIT 1`,
        [retailerId, orgId]
    );
    if (!retailer) {
        return {
            retailer: null,
            creditLimit: null,
            creditDays: 30,
            currentOutstanding: 0,
            projectedOutstanding: 0,
            exceedsLimit: false,
        };
    }

    const creditLimit = retailer.credit_limit !== null ? Number(retailer.credit_limit) : null;
    const currentOutstanding = Number(retailer.outstanding_balance || 0);
    const projectedOutstanding = Math.round((currentOutstanding + Number(additionalAmount || 0)) * 100) / 100;
    const exceedsLimit = creditLimit !== null && creditLimit > 0 && projectedOutstanding > creditLimit;

    return {
        retailer,
        creditLimit,
        creditDays: Number(retailer.credit_days || 30),
        currentOutstanding,
        projectedOutstanding,
        exceedsLimit,
    };
}

/**
 * Idempotently ensure an `orders` row exists for an accepted quotation.
 */
export async function ensureOrderForQuotation(conn, orgId, quotationId, opts = {}) {
    const [existing] = await conn.query(
        `SELECT * FROM orders WHERE quotation_id = ? AND organization_id = ? LIMIT 1`,
        [quotationId, orgId]
    );
    if (existing) return { order: existing, created: false };

    const [quot] = await conn.query(
        `SELECT quotation_id, customer_id, total_amount, status
         FROM quotations WHERE quotation_id = ? AND organization_id = ? LIMIT 1`,
        [quotationId, orgId]
    );
    if (!quot) {
        throw new Error(`Quotation #${quotationId} not found`);
    }

    const retailer = opts.retailerId
        ? { retailer_id: opts.retailerId }
        : await findRetailerForCustomer(conn, orgId, quot.customer_id);

    const res = await conn.query(
        `INSERT INTO orders
            (organization_id, quotation_id, customer_id, retailer_id, status, expected_dispatch, notes)
         VALUES (?, ?, ?, ?, 'confirmed', ?, ?)`,
        [
            orgId,
            quotationId,
            quot.customer_id || null,
            retailer?.retailer_id || null,
            opts.expected_dispatch || null,
            opts.notes?.trim() || 'Auto-created on quotation acceptance',
        ]
    );
    const orderId = Number(res.insertId);
    const year = new Date().getFullYear();
    const orderNumber = `KTO-${year}-${String(orderId).padStart(6, '0')}`;
    await conn.query(
        `UPDATE orders SET order_number = ? WHERE order_id = ? AND organization_id = ?`,
        [orderNumber, orderId, orgId]
    );

    const [createdOrder] = await conn.query(
        `SELECT * FROM orders WHERE order_id = ? AND organization_id = ?`,
        [orderId, orgId]
    );
    return { order: createdOrder, created: true };
}

function addDaysIso(dateStr, days) {
    const base = dateStr ? new Date(`${dateStr}T00:00:00Z`) : new Date();
    base.setUTCDate(base.getUTCDate() + Number(days || 30));
    return base.toISOString().slice(0, 10);
}

/**
 * Create a Tax Invoice from either an `orderId` or a direct `transactionId`.
 */
export async function createInvoiceForSource(conn, orgId, {
    orderId = null,
    transactionId = null,
    retailerId = null,
    customerId = null,
    subtotal,
    taxRate = null,
    invoiceDate = null,
    creditDays = null,
    initialPaid = 0,
    paymentMode = 'cash',
    referenceNumber = null,
    notes = null,
    updateRetailerBalance = true,
}) {
    if (orderId) {
        const [dupOrderInv] = await conn.query(
            `SELECT * FROM invoices WHERE order_id = ? AND organization_id = ? LIMIT 1`,
            [orderId, orgId]
        );
        if (dupOrderInv) return { invoice: dupOrderInv, created: false };
    }
    if (transactionId) {
        const [dupTxnInv] = await conn.query(
            `SELECT * FROM invoices WHERE transaction_id = ? AND organization_id = ? LIMIT 1`,
            [transactionId, orgId]
        );
        if (dupTxnInv) return { invoice: dupTxnInv, created: false };
    }

    const orgConfig = await getOrgBillingConfig(conn, orgId);
    const effectiveTaxRate = taxRate !== null && taxRate !== undefined && !isNaN(Number(taxRate))
        ? Number(taxRate)
        : Number(orgConfig.tax_rate ?? 18.00);

    const sub = Math.round(Number(subtotal || 0) * 100) / 100;
    const taxAmt = Math.round((sub * effectiveTaxRate / 100) * 100) / 100;
    const totalAmt = Math.round((sub + taxAmt) * 100) / 100;

    let effectiveCreditDays = Number(creditDays ?? 30);
    if (retailerId && creditDays === null) {
        const [ret] = await conn.query(
            `SELECT credit_days FROM retailers WHERE retailer_id = ? AND organization_id = ? LIMIT 1`,
            [retailerId, orgId]
        );
        if (ret?.credit_days !== undefined && ret?.credit_days !== null) {
            effectiveCreditDays = Number(ret.credit_days);
        }
    }

    const invDate = invoiceDate || new Date().toISOString().slice(0, 10);
    const dueDate = addDaysIso(invDate, effectiveCreditDays);

    const paid = Math.min(Math.max(Number(initialPaid || 0), 0), totalAmt);
    const status = paid >= totalAmt && totalAmt > 0
        ? 'paid'
        : paid > 0
            ? 'partial'
            : 'unpaid';

    const tempNumber = `KTI-TMP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const res = await conn.query(
        `INSERT INTO invoices
            (organization_id, order_id, transaction_id, retailer_id, customer_id,
             invoice_number, invoice_date, due_date,
             subtotal_amount, tax_rate, tax_amount, total_amount, amount_paid, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            orgId,
            orderId || null,
            transactionId || null,
            retailerId || null,
            customerId || null,
            tempNumber,
            invDate,
            dueDate,
            sub,
            effectiveTaxRate,
            taxAmt,
            totalAmt,
            paid,
            status,
            notes?.trim() || null,
        ]
    );

    const invoiceId = Number(res.insertId);
    const year = new Date(`${invDate}T00:00:00Z`).getUTCFullYear();
    const prefix = String(orgConfig.invoice_prefix || 'KTI').replace(/[^A-Z0-9-]/gi, '').toUpperCase() || 'KTI';
    const invoiceNumber = `${prefix}-${year}-${String(invoiceId).padStart(6, '0')}`;
    await conn.query(
        `UPDATE invoices SET invoice_number = ? WHERE invoice_id = ? AND organization_id = ?`,
        [invoiceNumber, invoiceId, orgId]
    );

    if (paid > 0) {
        const validModes = ['cash', 'bank', 'upi', 'cheque', 'mixed'];
        const mode = validModes.includes(paymentMode) ? paymentMode : 'cash';
        await conn.query(
            `INSERT INTO payments
                (organization_id, invoice_id, retailer_id, amount_paid, payment_date, mode, reference_number, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                invoiceId,
                retailerId || null,
                paid,
                invDate,
                mode,
                referenceNumber?.trim() || null,
                'Initial payment on invoice',
            ]
        );
    }

    const unpaidBalance = Math.round((totalAmt - paid) * 100) / 100;
    if (updateRetailerBalance && retailerId && unpaidBalance > 0) {
        await conn.query(
            `UPDATE retailers
             SET outstanding_balance = outstanding_balance + ?
             WHERE retailer_id = ? AND organization_id = ?`,
            [unpaidBalance, retailerId, orgId]
        );
    }

    const [createdInvoice] = await conn.query(
        `SELECT * FROM invoices WHERE invoice_id = ? AND organization_id = ?`,
        [invoiceId, orgId]
    );
    return { invoice: createdInvoice, created: true };
}

/**
 * Record a payment against a specific invoice and update retailer outstanding balance.
 */
export async function recordPaymentOnInvoice(conn, orgId, invoiceId, {
    amount_paid,
    payment_date = null,
    mode = 'cash',
    reference_number = null,
    notes = null,
}) {
    const [inv] = await conn.query(
        `SELECT * FROM invoices WHERE invoice_id = ? AND organization_id = ? FOR UPDATE`,
        [invoiceId, orgId]
    );
    if (!inv) {
        const err = new Error('Invoice not found');
        err.statusCode = 404;
        throw err;
    }

    const amt = Math.round(Number(amount_paid || 0) * 100) / 100;
    if (!(amt > 0)) {
        const err = new Error('amount_paid must be greater than 0');
        err.statusCode = 400;
        throw err;
    }

    const totalAmt = Number(inv.total_amount);
    const alreadyPaid = Number(inv.amount_paid || 0);
    const remaining = Math.round((totalAmt - alreadyPaid) * 100) / 100;
    if (remaining <= 0) {
        const err = new Error('Invoice is already fully paid');
        err.statusCode = 400;
        throw err;
    }
    if (amt > remaining + 0.01) {
        const err = new Error(`Payment (${amt}) exceeds remaining balance (${remaining})`);
        err.statusCode = 400;
        throw err;
    }

    const validModes = ['cash', 'bank', 'upi', 'cheque', 'mixed'];
    const safeMode = validModes.includes(mode) ? mode : 'cash';
    const pDate = payment_date || new Date().toISOString().slice(0, 10);

    const payRes = await conn.query(
        `INSERT INTO payments
            (organization_id, invoice_id, retailer_id, amount_paid, payment_date, mode, reference_number, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            orgId,
            invoiceId,
            inv.retailer_id || null,
            amt,
            pDate,
            safeMode,
            reference_number?.trim() || null,
            notes?.trim() || null,
        ]
    );

    const newPaid = Math.min(totalAmt, Math.round((alreadyPaid + amt) * 100) / 100);
    const newStatus = newPaid >= totalAmt - 0.005 ? 'paid' : 'partial';

    await conn.query(
        `UPDATE invoices SET amount_paid = ?, status = ?, updated_at = NOW()
         WHERE invoice_id = ? AND organization_id = ?`,
        [newPaid, newStatus, invoiceId, orgId]
    );

    if (inv.retailer_id) {
        await conn.query(
            `UPDATE retailers
             SET outstanding_balance = GREATEST(outstanding_balance - ?, 0)
             WHERE retailer_id = ? AND organization_id = ?`,
            [amt, inv.retailer_id, orgId]
        );
    }

    return {
        payment_id: Number(payRes.insertId),
        invoice_id: Number(invoiceId),
        amount_paid: amt,
        new_amount_paid: newPaid,
        remaining_balance: Math.max(0, Math.round((totalAmt - newPaid) * 100) / 100),
        invoice_status: newStatus,
    };
}
