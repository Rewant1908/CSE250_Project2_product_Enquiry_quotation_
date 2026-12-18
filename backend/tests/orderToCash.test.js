// backend/tests/orderToCash.test.js
// Admin ERP Batch 1 — Order, Dispatch, Tax Invoice & Payment Reconciliation Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('Admin ERP Order-to-Cash (Orders, Dispatches, Invoices, Payments)', () => {
    let server
    let baseUrl
    let org1TaxRate = 18
    let org1Prefix = 'KTI'
    let org2Id
    let user1Id
    let user2Id
    let tokenOrg1
    let tokenOrg2

    let productId
    let baleId
    let thanId
    let retailerId
    let customerId
    let quotationId
    let orderId
    let quoteInvoiceId
    let saleTransactionId
    let saleInvoiceId

    const nonce = `${Date.now()}_${Math.floor(Math.random() * 10000)}`

    before(async () => {
        await new Promise((resolve) => {
            server = app.listen(0, () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`
                resolve()
            })
        })

        const [org1] = await pool.query(`SELECT tax_rate, invoice_prefix FROM organizations WHERE organization_id = 1 LIMIT 1`)
        if (org1?.tax_rate !== undefined && org1?.tax_rate !== null) {
            org1TaxRate = Number(org1.tax_rate)
        }
        if (org1?.invoice_prefix) {
            org1Prefix = String(org1.invoice_prefix).replace(/[^A-Z0-9-]/gi, '').toUpperCase() || 'KTI'
        }

        const orgRes = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, is_active)
             VALUES (?, ?, 'NPR', 13.00, 1)`,
            [`O2C Org ${nonce}`, `o2c-org-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`o2c_admin1_${nonce}`, `o2c_1_${nonce}@test.com`]
        )
        user1Id = Number(u1Res.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`o2c_admin2_${nonce}`, `o2c_2_${nonce}@test.com`, org2Id]
        )
        user2Id = Number(u2Res.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'owner'), (?, ?, 'admin')`,
            [user1Id, org2Id, user2Id]
        )

        tokenOrg1 = jwt.sign(
            { user_id: user1Id, username: `o2c_admin1_${nonce}`, role: 'owner', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        tokenOrg2 = jwt.sign(
            { user_id: user2Id, username: `o2c_admin2_${nonce}`, role: 'admin', org_id: org2Id, org_slug: `o2c-org-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )

        // Seed product, bale, than, customer, and retailer (with credit_limit = 5000) in Org 1
        const pRes = await pool.query(
            `INSERT INTO products (organization_id, product_name, category, base_price)
             VALUES (1, ?, 'Cotton', 200.00)`,
            [`O2C_Cotton_${nonce}`]
        )
        productId = Number(pRes.insertId)

        const bRes = await pool.query(
            `INSERT INTO bales (organization_id, bale_code, arrival_date, purchase_cost, total_rolls, fabric_category)
             VALUES (1, ?, CURDATE(), 20000, 5, 'Cotton')`,
            [`O2C_B_${nonce}`]
        )
        baleId = Number(bRes.insertId)

        const tRes = await pool.query(
            `INSERT INTO thans (organization_id, than_code, bale_id, product_id, fabric_type, color, remaining_stock, cost_per_meter, selling_price, status)
             VALUES (1, ?, ?, ?, 'Cotton', 'Ivory', 100, 120, 200, 'available')`,
            [`O2C_T_${nonce}`, baleId, productId]
        )
        thanId = Number(tRes.insertId)

        const cRes = await pool.query(
            `INSERT INTO customers (organization_id, customer_name, contact_phone)
             VALUES (1, ?, '9811111111')`,
            [`O2C_Shop_${nonce}`]
        )
        customerId = Number(cRes.insertId)

        const rRes = await fetch(`${baseUrl}/api/retailers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                shop_name: `O2C_Shop_${nonce}`,
                contact_person: 'Hari',
                phone: '9811111111',
                market_location: 'Birgunj',
                payment_pattern: 'credit_good',
                credit_limit: 5000,
                credit_days: 30,
                gst_vat_number: 'NP-VAT-9001',
            })
        })
        const rData = await rRes.json()
        assert.equal(rRes.status, 201)
        retailerId = rData.retailer_id
        await pool.query(`UPDATE retailers SET customer_id = ? WHERE retailer_id = ?`, [customerId, retailerId])

        const qRes = await pool.query(
            `INSERT INTO quotations (organization_id, quotation_number, customer_id, user_id, status, total_amount)
             VALUES (1, ?, ?, ?, 'sent', 2000.00)`,
            [`KTQ-O2C-${String(Date.now()).slice(-8)}`, customerId, user1Id]
        )
        quotationId = Number(qRes.insertId)
        await pool.query(
            `INSERT INTO quotation_items (organization_id, quotation_id, product_id, than_id, quantity, unit_price_at_time)
             VALUES (1, ?, ?, ?, 10, 200.00)`,
            [quotationId, productId, thanId]
        )
    })

    after(async () => {
        try {
            const invIds = [quoteInvoiceId || 0, saleInvoiceId || 0]
            await pool.query(`DELETE FROM payments WHERE invoice_id IN (?, ?)`, invIds)
            await pool.query(`DELETE FROM invoices WHERE invoice_id IN (?, ?)`, invIds)
            if (orderId) {
                await pool.query(`DELETE FROM dispatches WHERE order_id = ?`, [orderId])
                await pool.query(`DELETE FROM orders WHERE order_id = ?`, [orderId])
            }
            await pool.query(`DELETE FROM inventory_movements WHERE than_id = ?`, [thanId || 0])
            await pool.query(`DELETE FROM transactions WHERE quotation_id = ? OR transaction_id = ?`, [quotationId || 0, saleTransactionId || 0])
            await pool.query(`DELETE FROM quotation_items WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM quotations WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM retailers WHERE retailer_id = ?`, [retailerId || 0])
            await pool.query(`DELETE FROM customers WHERE customer_id = ?`, [customerId || 0])
            await pool.query(`DELETE FROM thans WHERE than_id = ?`, [thanId || 0])
            await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [baleId || 0])
            await pool.query(`DELETE FROM products WHERE product_id = ?`, [productId || 0])
            await pool.query(`DELETE FROM organization_members WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM users WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('accepting a quotation auto-creates a confirmed Order and supports Transporter/LR Dispatch', async () => {
        const acceptRes = await fetch(`${baseUrl}/api/quotations/${quotationId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ status: 'accepted' })
        })
        assert.equal(acceptRes.status, 200)
        const acceptBody = await acceptRes.json()
        assert.equal(acceptBody.success, true)
        assert.ok(acceptBody.order?.order_id, 'Order should be created automatically on quote acceptance')
        orderId = acceptBody.order.order_id
        assert.equal(acceptBody.order.status, 'confirmed')

        const dispRes = await fetch(`${baseUrl}/api/orders/${orderId}/dispatch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                transporter_name: 'Nepal Freight Co.',
                lr_number: `LR-${nonce}`,
                vehicle_number: 'Na 4 Kha 4567',
                bale_count: 2,
                delivery_status: 'in_transit',
            })
        })
        assert.equal(dispRes.status, 201)
        const dispBody = await dispRes.json()
        assert.equal(dispBody.order_status, 'dispatched')
        assert.equal(dispBody.dispatch.lr_number, `LR-${nonce}`)
    })

    it('generates a Tax Invoice for the order and updates retailer balance', async () => {
        const invRes = await fetch(`${baseUrl}/api/invoices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ order_id: orderId })
        })
        assert.equal(invRes.status, 201)
        const invBody = await invRes.json()
        quoteInvoiceId = invBody.invoice.invoice_id
        assert.ok(invBody.invoice.invoice_number.startsWith(`${org1Prefix}-`))
        const expectedQuoteTotal = Math.round(2000 * (1 + org1TaxRate / 100) * 100) / 100
        assert.equal(Number(invBody.invoice.subtotal_amount), 2000)
        assert.equal(Number(invBody.invoice.total_amount), expectedQuoteTotal)

        const ledgerRes = await fetch(`${baseUrl}/api/retailers/${retailerId}/ledger`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(ledgerRes.status, 200)
        const ledger = await ledgerRes.json()
        assert.equal(Number(ledger.summary.outstanding_balance), expectedQuoteTotal)
        assert.equal(ledger.invoices.length, 1)
    })

    it('enforces retailer credit limit on direct credit sale unless explicitly overridden', async () => {
        // Outstanding is 2360, limit is 5000. Trying to add 3000+tax (3540) -> 5900 > 5000 -> 409
        const blockedRes = await fetch(`${baseUrl}/api/transactions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                than_id: thanId,
                retailer_id: retailerId,
                quantity: 15,
                price: 200,
                payment_status: 'pending',
                payment_method: 'credit',
                generate_invoice: true,
            })
        })
        assert.equal(blockedRes.status, 409)
        const blockedBody = await blockedRes.json()
        assert.equal(blockedBody.code, 'CREDIT_LIMIT_EXCEEDED')

        // Retry with allow_credit_override: true -> 201 + invoice generated
        const okRes = await fetch(`${baseUrl}/api/transactions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                than_id: thanId,
                retailer_id: retailerId,
                quantity: 15,
                price: 200,
                payment_status: 'pending',
                payment_method: 'credit',
                generate_invoice: true,
                allow_credit_override: true,
            })
        })
        assert.equal(okRes.status, 201)
        const okBody = await okRes.json()
        saleTransactionId = okBody.transaction_id
        saleInvoiceId = okBody.invoice_id
        assert.ok(saleInvoiceId, 'Direct sale should create an invoice')
    })

    it('reconciles lump-sum payment via Auto-FIFO across invoices and lowers balance', async () => {
        // Total balance is 2360 (quoteInvoice) + 3540 (saleInvoice) = 5900.
        // Paying 3000 should fully pay quoteInvoice (2360) and partially pay saleInvoice (640), leaving 2900.
        const payRes = await fetch(`${baseUrl}/api/retailers/${retailerId}/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                amount_paid: 3000,
                mode: 'bank',
                reference_number: `UTR-${nonce}`,
            })
        })
        assert.equal(payRes.status, 201)
        const payBody = await payRes.json()
        const expectedQuoteTotal = Math.round(2000 * (1 + org1TaxRate / 100) * 100) / 100
        const expectedSaleTotal = Math.round(3000 * (1 + org1TaxRate / 100) * 100) / 100
        const expectedAfterFifo = Math.round((expectedQuoteTotal + expectedSaleTotal - 3000) * 100) / 100
        assert.equal(payBody.allocations.length, 2)
        assert.equal(Number(payBody.outstanding_balance), expectedAfterFifo)
    })

    it('isolates orders, invoices, and retailer ledgers across tenants (returns 404)', async () => {
        const ordLeak = await fetch(`${baseUrl}/api/orders/${orderId}`, {
            headers: { Authorization: `Bearer ${tokenOrg2}` }
        })
        assert.equal(ordLeak.status, 404)

        const invLeak = await fetch(`${baseUrl}/api/invoices/${quoteInvoiceId}`, {
            headers: { Authorization: `Bearer ${tokenOrg2}` }
        })
        assert.equal(invLeak.status, 404)

        const ledLeak = await fetch(`${baseUrl}/api/retailers/${retailerId}/ledger`, {
            headers: { Authorization: `Bearer ${tokenOrg2}` }
        })
        assert.equal(ledLeak.status, 404)
    })
})
