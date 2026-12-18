// backend/tests/procurementAnalytics.test.js
// Admin ERP Batch 3 — Mill POs, Short-Supply, Bale Returns, Clearance Markdown & Tax/Festival Reports Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('Admin ERP Procurement, Mill Returns, Clearance & Tax/Festival Analytics', () => {
    let server
    let baseUrl
    let org2Id
    let user1Id
    let user2Id
    let tokenOrg1
    let tokenOrg2

    let supplierId
    let poId
    let baleId
    let thanId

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
            [`Proc Org ${nonce}`, `proc-org-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`proc_admin1_${nonce}`, `proc_1_${nonce}@test.com`]
        )
        user1Id = Number(u1Res.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`proc_admin2_${nonce}`, `proc_2_${nonce}@test.com`, org2Id]
        )
        user2Id = Number(u2Res.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'owner'), (?, ?, 'admin')`,
            [user1Id, org2Id, user2Id]
        )

        tokenOrg1 = jwt.sign(
            { user_id: user1Id, username: `proc_admin1_${nonce}`, role: 'owner', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        tokenOrg2 = jwt.sign(
            { user_id: user2Id, username: `proc_admin2_${nonce}`, role: 'admin', org_id: org2Id, org_slug: `proc-org-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )

        const supRes = await fetch(`${baseUrl}/api/suppliers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                supplier_name: `Proc_Mill_${nonce}`,
                factory_name: 'Surat Looms',
                delay_frequency: 'low',
            })
        })
        assert.equal(supRes.status, 201)
        supplierId = (await supRes.json()).supplier_id
    })

    after(async () => {
        try {
            await pool.query(`DELETE FROM inventory_movements WHERE than_id = ?`, [thanId || 0])
            await pool.query(`DELETE FROM thans WHERE than_id = ?`, [thanId || 0])
            await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [baleId || 0])
            await pool.query(`DELETE FROM purchase_orders WHERE po_id = ?`, [poId || 0])
            await pool.query(`DELETE FROM suppliers WHERE supplier_id = ?`, [supplierId || 0])
            await pool.query(`DELETE FROM organization_members WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM users WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('creates a Purchase Order, links Bale intake, and auto-computes short supply meters', async () => {
        const poRes = await fetch(`${baseUrl}/api/suppliers/purchase-orders`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                supplier_id: supplierId,
                fabric_category: 'Denim',
                expected_rolls: 2,
                expected_meters: 100,
                expected_cost: 20000,
                expected_arrival: '2026-12-25',
            })
        })
        assert.equal(poRes.status, 201)
        const poBody = await poRes.json()
        poId = poBody.purchase_order.po_id
        assert.ok(poBody.purchase_order.po_number.startsWith('KTPO-'))

        // Receive bale linked to PO
        const bRes = await fetch(`${baseUrl}/api/bales`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                bale_code: `PB_${nonce}`,
                po_id: poId,
                arrival_date: '2026-12-18',
                purchase_cost: 20000,
                total_rolls: 2,
                fabric_category: 'Denim',
            })
        })
        assert.equal(bRes.status, 201)
        baleId = (await bRes.json()).bale_id

        // Breakdown only 80m -> expects short_meters = 20
        const tRes = await fetch(`${baseUrl}/api/bales/${baleId}/thans`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                thans: [{
                    than_code: `PT_${nonce}`,
                    fabric_type: 'Indigo Denim',
                    color: 'Navy',
                    meter_length: 80,
                    cost_per_meter: 200,
                    selling_price: 300,
                    warehouse_location: 'Rack-D1',
                }]
            })
        })
        assert.equal(tRes.status, 201)
        const tBody = await tRes.json()
        thanId = tBody.than_ids[0]
        assert.equal(tBody.short_meters, 20)
    })

    it('applies clearance liquidation markdown while preserving original selling price', async () => {
        const res = await fetch(`${baseUrl}/api/operations/thans/clearance`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ than_ids: [thanId], discount_pct: 20 })
        })
        assert.equal(res.status, 200)
        const [than] = await pool.query(
            `SELECT selling_price, original_selling_price, is_clearance FROM thans WHERE than_id = ?`,
            [thanId]
        )
        assert.equal(Number(than.original_selling_price), 300)
        assert.equal(Number(than.selling_price), 240)
        assert.equal(Number(than.is_clearance), 1)
    })

    it('processes Mill Bale Return with Debit Note and logs supplier return issue', async () => {
        const res = await fetch(`${baseUrl}/api/bales/${baleId}/return`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                reason: 'Shade mismatch across entire batch',
                debit_note_amount: 18500,
            })
        })
        assert.equal(res.status, 200)
        const body = await res.json()
        assert.equal(body.status, 'returned')
        assert.equal(body.returned_thans, 1)

        const [bale] = await pool.query(`SELECT status, debit_note_amount FROM bales WHERE bale_id = ?`, [baleId])
        assert.equal(bale.status, 'returned')
        assert.equal(Number(bale.debit_note_amount), 18500)

        const [sup] = await pool.query(`SELECT return_issues FROM suppliers WHERE supplier_id = ?`, [supplierId])
        assert.ok(sup.return_issues.includes('Shade mismatch'))
    })

    it('returns tax register and festival forecast analytics', async () => {
        const taxRes = await fetch(`${baseUrl}/api/analytics/tax-register`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(taxRes.status, 200)
        const taxBody = await taxRes.json()
        assert.ok(Array.isArray(taxBody.salesRegister))
        assert.ok(Array.isArray(taxBody.purchaseRegister))
        assert.ok(Array.isArray(taxBody.hsnSummary))

        const festRes = await fetch(`${baseUrl}/api/analytics/festival-forecast`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(festRes.status, 200)
        const festBody = await festRes.json()
        assert.ok(Array.isArray(festBody.seasonalSales))
        assert.ok(Array.isArray(festBody.categoryReadiness))
    })

    it('isolates POs, bale returns, and clearance actions across tenants (returns 404)', async () => {
        const poLeak = await fetch(`${baseUrl}/api/suppliers/purchase-orders/${poId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ status: 'cancelled' })
        })
        assert.equal(poLeak.status, 404)

        const retLeak = await fetch(`${baseUrl}/api/bales/${baleId}/return`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ reason: 'Unauthorized return' })
        })
        assert.equal(retLeak.status, 404)

        const clrLeak = await fetch(`${baseUrl}/api/operations/thans/clearance`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ than_ids: [thanId], discount_pct: 50 })
        })
        assert.equal(clrLeak.status, 404)
    })
})
