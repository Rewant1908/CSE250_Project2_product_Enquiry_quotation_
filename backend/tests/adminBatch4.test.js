// backend/tests/adminBatch4.test.js
// Admin ERP Batch 4: Sales Returns / Credit Notes, Partial Dispatch / Backorders,
// Cut-Piece Lot Bundling, and Supplier Payables Ledger Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('Admin ERP Batch 4 (Credit Notes, Partial Dispatch, Cut-Piece Bundles, Supplier Payables)', () => {
    let server
    let baseUrl
    let org2Id
    let user1Id
    let user2Id
    let tokenOrg1
    let tokenOrg2

    let supplierId
    let baleId
    let productId
    let than1Id
    let than2Id
    let retailerId
    let customerId
    let quotationId
    let orderId
    let invoiceId
    let bundleId

    const nonce = `${Date.now()}_${Math.floor(Math.random() * 10000)}`

    before(async () => {
        await new Promise((resolve) => {
            server = app.listen(0, () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`
                resolve()
            })
        })

        const orgRes = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, is_active)
             VALUES (?, ?, 'NPR', 13.00, 1)`,
            [`Batch4 Org ${nonce}`, `b4-org-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`b4_adm1_${nonce}`, `b4_1_${nonce}@test.com`]
        )
        user1Id = Number(u1Res.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`b4_adm2_${nonce}`, `b4_2_${nonce}@test.com`, org2Id]
        )
        user2Id = Number(u2Res.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'owner'), (?, ?, 'admin')`,
            [user1Id, org2Id, user2Id]
        )

        tokenOrg1 = jwt.sign(
            { user_id: user1Id, username: `b4_adm1_${nonce}`, role: 'owner', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        tokenOrg2 = jwt.sign(
            { user_id: user2Id, username: `b4_adm2_${nonce}`, role: 'admin', org_id: org2Id, org_slug: `b4-org-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )

        const sRes = await pool.query(
            `INSERT INTO suppliers (organization_id, supplier_name, factory_name)
             VALUES (1, ?, 'Bhiwandi Mills')`,
            [`B4_Mill_${nonce}`]
        )
        supplierId = Number(sRes.insertId)

        const bRes = await pool.query(
            `INSERT INTO bales (organization_id, bale_code, supplier_id, arrival_date, purchase_cost, transport_cost, debit_note_amount, total_rolls, fabric_category, status)
             VALUES (1, ?, ?, CURDATE(), 15000, 1000, 2000, 2, 'Cotton', 'opened')`,
            [`B4_B_${nonce}`, supplierId]
        )
        baleId = Number(bRes.insertId)

        const pRes = await pool.query(
            `INSERT INTO products (organization_id, product_name, category, base_price)
             VALUES (1, ?, 'Cotton', 250)`,
            [`B4_Cotton_${nonce}`]
        )
        productId = Number(pRes.insertId)

        const t1Res = await pool.query(
            `INSERT INTO thans (organization_id, than_code, bale_id, product_id, fabric_type, color, remaining_stock, cost_per_meter, selling_price, is_remnant, status)
             VALUES (1, ?, ?, ?, 'Cotton', 'White', 120, 150, 250, 0, 'available')`,
            [`B4_T1_${nonce}`, baleId, productId]
        )
        than1Id = Number(t1Res.insertId)

        const t2Res = await pool.query(
            `INSERT INTO thans (organization_id, than_code, bale_id, product_id, fabric_type, color, remaining_stock, cost_per_meter, selling_price, is_remnant, status)
             VALUES (1, ?, ?, ?, 'Cotton', 'Cream', 4.5, 150, 250, 1, 'available')`,
            [`B4_T2_${nonce}`, baleId, productId]
        )
        than2Id = Number(t2Res.insertId)

        const cRes = await pool.query(
            `INSERT INTO customers (organization_id, customer_name, contact_phone) VALUES (1, ?, '9800778899')`,
            [`B4_Shop_${nonce}`]
        )
        customerId = Number(cRes.insertId)

        const rRes = await pool.query(
            `INSERT INTO retailers (organization_id, customer_id, shop_name, phone, payment_pattern, credit_limit)
             VALUES (1, ?, ?, '9800778899', 'credit_good', 100000)`,
            [customerId, `B4_Shop_${nonce}`]
        )
        retailerId = Number(rRes.insertId)

        const qRes = await pool.query(
            `INSERT INTO quotations (organization_id, quotation_number, customer_id, user_id, status, total_amount)
             VALUES (1, ?, ?, ?, 'sent', 25000)`,
            [`KTQ-B4-${String(Date.now()).slice(-7)}`, customerId, user1Id]
        )
        quotationId = Number(qRes.insertId)
        await pool.query(
            `INSERT INTO quotation_items (organization_id, quotation_id, product_id, than_id, quantity, unit_price_at_time)
             VALUES (1, ?, ?, ?, 100, 250)`,
            [quotationId, productId, than1Id]
        )
    })

    after(async () => {
        try {
            if (invoiceId) {
                await pool.query(`DELETE FROM credit_notes WHERE invoice_id = ?`, [invoiceId])
                await pool.query(`DELETE FROM payments WHERE invoice_id = ?`, [invoiceId])
                await pool.query(`DELETE FROM invoices WHERE invoice_id = ?`, [invoiceId])
            }
            if (orderId) {
                await pool.query(`DELETE FROM dispatches WHERE order_id = ?`, [orderId])
                await pool.query(`DELETE FROM orders WHERE order_id = ?`, [orderId])
            }
            await pool.query(`DELETE FROM inventory_movements WHERE than_id IN (?, ?)`, [than1Id || 0, than2Id || 0])
            await pool.query(`DELETE FROM thans WHERE than_id IN (?, ?)`, [than1Id || 0, than2Id || 0])
            await pool.query(`DELETE FROM cut_piece_bundles WHERE bundle_id = ?`, [bundleId || 0])
            await pool.query(`DELETE FROM supplier_payments WHERE supplier_id = ?`, [supplierId || 0])
            await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [baleId || 0])
            await pool.query(`DELETE FROM suppliers WHERE supplier_id = ?`, [supplierId || 0])
            await pool.query(`DELETE FROM quotation_items WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM quotations WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM retailers WHERE retailer_id = ?`, [retailerId || 0])
            await pool.query(`DELETE FROM customers WHERE customer_id = ?`, [customerId || 0])
            await pool.query(`DELETE FROM products WHERE product_id = ?`, [productId || 0])
            await pool.query(`DELETE FROM organization_members WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM users WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('supports Partial Dispatch legs (partially_dispatched -> dispatched)', async () => {
        const accRes = await fetch(`${baseUrl}/api/quotations/${quotationId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ status: 'accepted' })
        })
        assert.equal(accRes.status, 200)
        orderId = (await accRes.json()).order.order_id

        // Leg 1: 40m of 100m -> partially_dispatched
        const leg1 = await fetch(`${baseUrl}/api/orders/${orderId}/dispatch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                is_partial: true,
                dispatched_meters: 40,
                roll_codes: `B4_T1_${nonce}`,
                transporter_name: 'Fast Logistics',
                lr_number: `LR1-${nonce}`,
                bale_count: 1,
                delivery_status: 'in_transit'
            })
        })
        assert.equal(leg1.status, 201)
        const leg1Data = await leg1.json()
        assert.equal(leg1Data.order_status, 'partially_dispatched')

        // Leg 2: 60m -> total 100m -> dispatched
        const leg2 = await fetch(`${baseUrl}/api/orders/${orderId}/dispatch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                is_partial: true,
                dispatched_meters: 60,
                transporter_name: 'Fast Logistics',
                lr_number: `LR2-${nonce}`,
                bale_count: 1,
                delivery_status: 'in_transit'
            })
        })
        assert.equal(leg2.status, 201)
        const leg2Data = await leg2.json()
        assert.equal(leg2Data.order_status, 'dispatched')

        const detRes = await fetch(`${baseUrl}/api/orders/${orderId}`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        const det = await detRes.json()
        assert.equal(det.dispatches.length, 2)
        assert.equal(Number(det.dispatched_meters), 100)
    })

    it('issues a Sales Return Credit Note, restocks than meters, and reduces invoice/retailer balance', async () => {
        const invRes = await fetch(`${baseUrl}/api/invoices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ order_id: orderId })
        })
        assert.equal(invRes.status, 201)
        invoiceId = (await invRes.json()).invoice.invoice_id

        const cnRes = await fetch(`${baseUrl}/api/invoices/${invoiceId}/credit-notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                than_id: than1Id,
                return_qty: 10,
                rate: 250,
                reason: 'Edge stain on 10m cut',
                restock: true
            })
        })
        assert.equal(cnRes.status, 201)
        const cnData = await cnRes.json()
        assert.ok(cnData.credit_note.credit_note_number.startsWith('KTCN-'))
        assert.equal(Number(cnData.credit_note.subtotal_amount), 2500)
        assert.equal(cnData.invoice_status, 'partial')

        const [tRow] = await pool.query(`SELECT remaining_stock FROM thans WHERE than_id = ?`, [than1Id])
        assert.equal(Number(tRow.remaining_stock), 30) // 20 + 10 restocked

        const listCn = await fetch(`${baseUrl}/api/invoices/credit-notes`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(listCn.status, 200)
        const cnList = await listCn.json()
        assert.ok(cnList.some(c => c.credit_note_id === cnData.credit_note.credit_note_id))
    })

    it('creates and sells a Cut-Piece Lot Bundle and clears bundled remnant rolls', async () => {
        const createB = await fetch(`${baseUrl}/api/operations/bundles`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                bundle_code: `BND-${nonce}`,
                bundle_name: 'Ivory Cotton Remnant Pack',
                than_ids: [than2Id],
                bundle_price_per_meter: 190
            })
        })
        assert.equal(createB.status, 201)
        const bData = await createB.json()
        bundleId = bData.bundle.bundle_id
        assert.equal(Number(bData.bundle.total_meters), 4.5)

        const sellB = await fetch(`${baseUrl}/api/operations/bundles/${bundleId}/sell`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ payment_method: 'cash', notes: 'Cash counter clearance' })
        })
        assert.equal(sellB.status, 200)
        const sData = await sellB.json()
        assert.equal(sData.status, 'sold')
        assert.equal(Number(sData.total_value), 855)

        const [t2] = await pool.query(`SELECT remaining_stock, status FROM thans WHERE than_id = ?`, [than2Id])
        assert.equal(Number(t2.remaining_stock), 0)
        assert.equal(t2.status, 'sold_out')
    })

    it('tracks Supplier Payables Ledger (purchases - debit_notes - payments) and enforces tenant isolation', async () => {
        // B4 bale: purchase_cost 15000 + transport 1000 = 16000; debit_note = 2000 -> net payable 14000
        const payRes = await fetch(`${baseUrl}/api/suppliers/${supplierId}/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                bale_id: baleId,
                amount_paid: 6000,
                mode: 'bank',
                reference_number: `NEFT-${nonce}`
            })
        })
        assert.equal(payRes.status, 201)

        const ledRes = await fetch(`${baseUrl}/api/suppliers/${supplierId}/ledger`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(ledRes.status, 200)
        const led = await ledRes.json()
        assert.equal(led.summary.total_purchases, 16000)
        assert.equal(led.summary.total_debit_notes, 2000)
        assert.equal(led.summary.total_paid, 6000)
        assert.equal(led.summary.balance_payable, 8000)

        // Cross-tenant isolation (Org 2 -> 404)
        const leakCn = await fetch(`${baseUrl}/api/invoices/${invoiceId}/credit-notes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ return_qty: 1, reason: 'IDOR probe' })
        })
        assert.equal(leakCn.status, 404)

        const leakSup = await fetch(`${baseUrl}/api/suppliers/${supplierId}/ledger`, {
            headers: { Authorization: `Bearer ${tokenOrg2}` }
        })
        assert.equal(leakSup.status, 404)

        const leakBundle = await fetch(`${baseUrl}/api/operations/bundles/${bundleId}/sell`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({})
        })
        assert.equal(leakBundle.status, 404)
    })
})
