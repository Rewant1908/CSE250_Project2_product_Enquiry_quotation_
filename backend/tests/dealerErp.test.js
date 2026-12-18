// backend/tests/dealerErp.test.js
// Dealer Portal Textile ERP Integration & Isolation Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('Dealer Portal Textile ERP Endpoints & Ownership Isolation', () => {
    let server
    let baseUrl

    let org2Id
    let adminUserId
    let dealer1UserId
    let dealer2UserId
    let org2UserId

    let adminToken
    let dealer1Token
    let dealer2Token
    let org2Token

    let productId
    let baleId
    let thanId
    let clearanceThanId
    let retailerId
    let customerId
    let quotationId
    let orderId
    let invoiceId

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
            [`DealerIso Org ${nonce}`, `dlr-iso-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const adminRes = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`dlr_admin_${nonce}`, `dlr_admin_${nonce}@test.com`]
        )
        adminUserId = Number(adminRes.insertId)

        const d1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'user', 1)`,
            [`dlr_u1_${nonce}`, `dlr_u1_${nonce}@test.com`]
        )
        dealer1UserId = Number(d1Res.insertId)

        const d2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'user', 1)`,
            [`dlr_u2_${nonce}`, `dlr_u2_${nonce}@test.com`]
        )
        dealer2UserId = Number(d2Res.insertId)

        const o2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'user', ?)`,
            [`dlr_o2_${nonce}`, `dlr_o2_${nonce}@test.com`, org2Id]
        )
        org2UserId = Number(o2Res.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'admin'), (1, ?, 'dealer'), (1, ?, 'dealer'), (?, ?, 'dealer')`,
            [adminUserId, dealer1UserId, dealer2UserId, org2Id, org2UserId]
        )

        adminToken = jwt.sign(
            { user_id: adminUserId, username: `dlr_admin_${nonce}`, role: 'admin', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        dealer1Token = jwt.sign(
            { user_id: dealer1UserId, username: `dlr_u1_${nonce}`, role: 'dealer', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        dealer2Token = jwt.sign(
            { user_id: dealer2UserId, username: `dlr_u2_${nonce}`, role: 'dealer', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        org2Token = jwt.sign(
            { user_id: org2UserId, username: `dlr_o2_${nonce}`, role: 'dealer', org_id: org2Id, org_slug: `dlr-iso-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )

        // Seed product, old bale (for ageing stock), active than, clearance than, and customer
        const pRes = await pool.query(
            `INSERT INTO products (organization_id, product_name, category, base_price)
             VALUES (1, ?, 'Suiting', 450.00)`,
            [`DLR_Suiting_${nonce}`]
        )
        productId = Number(pRes.insertId)

        const bRes = await pool.query(
            `INSERT INTO bales (organization_id, bale_code, arrival_date, purchase_cost, total_rolls, fabric_category)
             VALUES (1, ?, DATE_SUB(CURDATE(), INTERVAL 75 DAY), 30000, 2, 'Suiting')`,
            [`DLR_B_${nonce}`]
        )
        baleId = Number(bRes.insertId)

        const tRes = await pool.query(
            `INSERT INTO thans (organization_id, than_code, bale_id, product_id, fabric_type, color, shade_lot, width_inches, finish_type, remaining_stock, cost_per_meter, selling_price, status)
             VALUES (1, ?, ?, ?, 'Suiting', 'Charcoal', 'LOT-C9', 58, 'Matte', 120, 280, 450, 'available')`,
            [`DLR_T1_${nonce}`, baleId, productId]
        )
        thanId = Number(tRes.insertId)

        const cThanRes = await pool.query(
            `INSERT INTO thans (organization_id, than_code, bale_id, product_id, fabric_type, color, shade_lot, width_inches, finish_type, remaining_stock, cost_per_meter, selling_price, original_selling_price, is_clearance, is_remnant, status)
             VALUES (1, ?, ?, ?, 'Suiting', 'Navy', 'LOT-N4', 60, 'Twill', 35, 250, 320, 450, 1, 0, 'available')`,
            [`DLR_TC_${nonce}`, baleId, productId]
        )
        clearanceThanId = Number(cThanRes.insertId)

        const custRes = await pool.query(
            `INSERT INTO customers (organization_id, customer_name, contact_phone)
             VALUES (1, ?, '9800001234')`,
            [`Dealer1_Shop_${nonce}`]
        )
        customerId = Number(custRes.insertId)
    })

    after(async () => {
        try {
            if (invoiceId) {
                await pool.query(`DELETE FROM payments WHERE invoice_id = ?`, [invoiceId])
                await pool.query(`DELETE FROM invoices WHERE invoice_id = ?`, [invoiceId])
            }
            if (orderId) {
                await pool.query(`DELETE FROM dispatches WHERE order_id = ?`, [orderId])
                await pool.query(`DELETE FROM orders WHERE order_id = ?`, [orderId])
            }
            await pool.query(`DELETE FROM inventory_movements WHERE than_id IN (?, ?)`, [thanId || 0, clearanceThanId || 0])
            await pool.query(`DELETE FROM transactions WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM quotation_items WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM quotations WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM retailers WHERE retailer_id = ? OR assigned_user_id = ?`, [retailerId || 0, dealer1UserId || 0])
            await pool.query(`DELETE FROM customers WHERE customer_id = ?`, [customerId || 0])
            await pool.query(`DELETE FROM thans WHERE than_id IN (?, ?)`, [thanId || 0, clearanceThanId || 0])
            await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [baleId || 0])
            await pool.query(`DELETE FROM products WHERE product_id = ?`, [productId || 0])
            await pool.query(
                `DELETE FROM organization_members WHERE user_id IN (?, ?, ?, ?)`,
                [adminUserId, dealer1UserId, dealer2UserId, org2UserId]
            )
            await pool.query(
                `DELETE FROM users WHERE user_id IN (?, ?, ?, ?)`,
                [adminUserId, dealer1UserId, dealer2UserId, org2UserId]
            )
            await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('creates dealer profile with phone field (regression fix) and reads it back on /api/dealers/me', async () => {
        const regRes = await fetch(`${baseUrl}/api/dealers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dealer1Token}` },
            body: JSON.stringify({
                company_name: `Dealer1_Shop_${nonce}`,
                contact_number: '9800001234',
                address: 'Pokhara New Road'
            })
        })
        assert.equal(regRes.status, 201)
        const regData = await regRes.json()
        assert.equal(regData.success, true)
        assert.ok(regData.retailer_id)
        retailerId = regData.retailer_id

        await pool.query(
            `UPDATE retailers SET customer_id = ?, credit_limit = 50000, credit_days = 45, gst_vat_number = 'NP-VAT-777' WHERE retailer_id = ?`,
            [customerId, retailerId]
        )

        const meRes = await fetch(`${baseUrl}/api/dealers/me`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(meRes.status, 200)
        const meData = await meRes.json()
        assert.equal(meData.success, true)
        assert.equal(meData.profile.retailer_id, retailerId)
        assert.equal(meData.profile.phone, '9800001234')
        assert.equal(Number(meData.profile.credit_limit), 50000)
        assert.equal(Number(meData.profile.credit_days), 45)
        assert.equal(meData.profile.gst_vat_number, 'NP-VAT-777')
    })

    it('creates a roll-specific quotation as dealer and returns shade_lot & width_inches on detail', async () => {
        const qRes = await fetch(`${baseUrl}/api/quotations`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dealer1Token}` },
            body: JSON.stringify({
                user_id: dealer1UserId,
                customer_name: `Dealer1_Shop_${nonce}`,
                contact_phone: '9800001234',
                grand_total: 9000,
                items: [
                    {
                        product_id: productId,
                        than_id: thanId,
                        quantity: 20,
                        unit_price_at_time: 450,
                        unit_price: 450,
                        line_total: 9000
                    }
                ]
            })
        })
        assert.equal(qRes.status, 201)
        const qData = await qRes.json()
        assert.equal(qData.success, true)
        quotationId = qData.quotation_id

        const detailRes = await fetch(`${baseUrl}/api/quotations/${quotationId}`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(detailRes.status, 200)
        const detail = await detailRes.json()
        assert.equal(detail.items.length, 1)
        assert.equal(detail.items[0].than_id, thanId)
        assert.equal(detail.items[0].shade_lot, 'LOT-C9')
        assert.equal(Number(detail.items[0].width_inches), 58)
    })

    it('exposes org billing, credit exposure, receivables, Bilty/LR dispatches, and dealer-scoped invoice viewer after O2C fulfillment', async () => {
        // Admin accepts quotation -> auto creates order
        const accRes = await fetch(`${baseUrl}/api/quotations/${quotationId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ status: 'accepted' })
        })
        assert.equal(accRes.status, 200)
        const accData = await accRes.json()
        orderId = accData.order.order_id

        // Admin dispatches order with Bilty / LR
        const dispRes = await fetch(`${baseUrl}/api/orders/${orderId}/dispatch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
                transporter_name: 'Himalaya Logistics',
                lr_number: `LR-DLR-${nonce}`,
                vehicle_number: 'Ba 2 Kha 9988',
                bale_count: 1,
                delivery_status: 'in_transit'
            })
        })
        assert.equal(dispRes.status, 201)

        // Admin generates Tax Invoice + records partial payment of 4000
        const invRes = await fetch(`${baseUrl}/api/invoices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ order_id: orderId })
        })
        assert.equal(invRes.status, 201)
        const invData = await invRes.json()
        invoiceId = invData.invoice.invoice_id
        const totalInv = Number(invData.invoice.total_amount) // 9000 + org tax

        const payRes = await fetch(`${baseUrl}/api/invoices/${invoiceId}/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ amount_paid: 4000, mode: 'bank', reference_number: 'UTR-4000' })
        })
        assert.equal(payRes.status, 201)

        // 1. KPIs endpoint returns org config & credit exposure
        const kpiRes = await fetch(`${baseUrl}/api/dealers/cockpit/kpis`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(kpiRes.status, 200)
        const kpiData = await kpiRes.json()
        assert.equal(kpiData.success, true)
        assert.ok(kpiData.org?.currency)
        assert.ok(kpiData.org?.tax_rate !== undefined)
        assert.equal(Number(kpiData.credit.credit_limit), 50000)
        assert.ok(Number(kpiData.credit.outstanding_balance) > 0)
        assert.equal(Number(kpiData.credit.retailer_count), 1)

        // 2. Receivables endpoint joins invoice & order balance_due
        const recRes = await fetch(`${baseUrl}/api/dealers/cockpit/receivables`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(recRes.status, 200)
        const recData = await recRes.json()
        const recRow = recData.rows.find((r) => r.invoice_id === invoiceId)
        assert.ok(recRow, 'Dealer receivables should include the generated invoice')
        assert.equal(recRow.invoice_status, 'partial')
        assert.equal(Number(recRow.balance_due), Number((totalInv - 4000).toFixed(2)))

        // 3. Dispatches endpoint returns transporter, LR, bale_count & invoice link
        const dDispRes = await fetch(`${baseUrl}/api/dealers/cockpit/dispatches`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(dDispRes.status, 200)
        const dDispData = await dDispRes.json()
        const dDispRow = dDispData.rows.find((r) => r.quotation_id === quotationId)
        assert.ok(dDispRow, 'Dealer dispatches should include the dispatched order')
        assert.equal(dDispRow.transporter_name, 'Himalaya Logistics')
        assert.equal(dDispRow.lr_number, `LR-DLR-${nonce}`)
        assert.equal(Number(dDispRow.bale_count), 1)
        assert.equal(dDispRow.invoice_status, 'partial')

        // 4. Owning dealer can fetch formal invoice details
        const ownInvRes = await fetch(`${baseUrl}/api/dealers/cockpit/invoices/${invoiceId}`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(ownInvRes.status, 200)
        const ownInvData = await ownInvRes.json()
        assert.equal(ownInvData.invoice_id, invoiceId)
        assert.ok(ownInvData.organization?.name)
        assert.equal(ownInvData.payments.length, 1)

        // 5. Cross-dealer isolation within same org -> 404
        const otherDealerInvRes = await fetch(`${baseUrl}/api/dealers/cockpit/invoices/${invoiceId}`, {
            headers: { Authorization: `Bearer ${dealer2Token}` }
        })
        assert.equal(otherDealerInvRes.status, 404)

        // 6. Cross-tenant isolation across orgs -> 404
        const otherOrgInvRes = await fetch(`${baseUrl}/api/dealers/cockpit/invoices/${invoiceId}`, {
            headers: { Authorization: `Bearer ${org2Token}` }
        })
        assert.equal(otherOrgInvRes.status, 404)
    })

    it('returns ageing and clearance rolls with shade_lot, width_inches, and offer_price', async () => {
        const ageRes = await fetch(`${baseUrl}/api/dealers/cockpit/ageing-stock`, {
            headers: { Authorization: `Bearer ${dealer1Token}` }
        })
        assert.equal(ageRes.status, 200)
        const ageData = await ageRes.json()
        assert.equal(ageData.success, true)
        const clearanceRow = ageData.rows.find((r) => r.than_id === clearanceThanId)
        assert.ok(clearanceRow, 'Clearance roll should appear in ageing-stock feed')
        assert.equal(clearanceRow.product_id, productId)
        assert.equal(clearanceRow.shade_lot, 'LOT-N4')
        assert.equal(Number(clearanceRow.width_inches), 60)
        assert.equal(Number(clearanceRow.is_clearance), 1)
        assert.ok(Number(clearanceRow.offer_price) <= 320)
    })
})
