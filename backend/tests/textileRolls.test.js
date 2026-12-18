// backend/tests/textileRolls.test.js
// Admin ERP Batch 2 — Deep Textile Roll, Pricing Tiers, Rack Transfer & Adjustment Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('Admin ERP Deep Textile Roll & Bale Mechanics', () => {
    let server
    let baseUrl
    let org2Id
    let user1Id
    let user2Id
    let tokenOrg1
    let tokenOrg2

    let productId
    let baleId
    let fullThanId
    let remnantThanId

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
            [`Roll Org ${nonce}`, `roll-org-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`roll_admin1_${nonce}`, `roll_1_${nonce}@test.com`]
        )
        user1Id = Number(u1Res.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`roll_admin2_${nonce}`, `roll_2_${nonce}@test.com`, org2Id]
        )
        user2Id = Number(u2Res.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'owner'), (?, ?, 'admin')`,
            [user1Id, org2Id, user2Id]
        )

        tokenOrg1 = jwt.sign(
            { user_id: user1Id, username: `roll_admin1_${nonce}`, role: 'owner', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        tokenOrg2 = jwt.sign(
            { user_id: user2Id, username: `roll_admin2_${nonce}`, role: 'admin', org_id: org2Id, org_slug: `roll-org-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
    })

    after(async () => {
        try {
            const thanIds = [fullThanId || 0, remnantThanId || 0]
            await pool.query(`DELETE FROM inventory_movements WHERE than_id IN (?, ?)`, thanIds)
            await pool.query(`DELETE FROM thans WHERE than_id IN (?, ?)`, thanIds)
            await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [baleId || 0])
            await pool.query(`DELETE FROM products WHERE product_id = ?`, [productId || 0])
            await pool.query(`DELETE FROM organization_members WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM users WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('creates product with HSN code, MOQ, Bale Rate, and Cut-Piece Rate', async () => {
        const res = await fetch(`${baseUrl}/api/products`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                product_name: `Roll_Poplin_${nonce}`,
                category: 'Shirting',
                base_price: 250,
                bale_price: 220,
                cut_price: 290,
                hsn_code: '5208',
                min_order_qty: 10,
            })
        })
        assert.equal(res.status, 201)
        const body = await res.json()
        productId = body.product_id

        const getRes = await fetch(`${baseUrl}/api/products/${productId}`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(getRes.status, 200)
        const prod = await getRes.json()
        assert.equal(prod.hsn_code, '5208')
        assert.equal(Number(prod.min_order_qty), 10)
        assert.equal(Number(prod.bale_price), 220)
        assert.equal(Number(prod.cut_price), 290)
    })

    it('breaks down a bale with shade_lot, width, shrinkage, finish, and remnant auto-flag', async () => {
        const bRes = await fetch(`${baseUrl}/api/bales`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                bale_code: `RB_${nonce}`,
                arrival_date: '2026-12-18',
                purchase_cost: 9000,
                transport_cost: 1000,
                total_rolls: 2,
                fabric_category: 'Shirting',
            })
        })
        assert.equal(bRes.status, 201)
        baleId = (await bRes.json()).bale_id

        const tRes = await fetch(`${baseUrl}/api/bales/${baleId}/thans`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                thans: [
                    {
                        than_code: `RT1_${nonce}`,
                        product_id: productId,
                        fabric_type: 'Cotton Poplin',
                        color: 'Sky Blue',
                        shade_lot: 'LOT-44B',
                        width_inches: 58,
                        shrinkage_pct: 2.5,
                        finish_type: 'Mercerized',
                        gsm: 140,
                        meter_length: 40,
                        cost_per_meter: 150,
                        selling_price: 250,
                        warehouse_location: 'Rack-A1',
                    },
                    {
                        than_code: `RT2_${nonce}`,
                        product_id: productId,
                        fabric_type: 'Cotton Poplin',
                        color: 'Sky Blue',
                        shade_lot: 'LOT-44B',
                        width_inches: 58,
                        meter_length: 2.2,
                        cost_per_meter: 150,
                        selling_price: 290,
                        warehouse_location: 'Rack-A1',
                    }
                ]
            })
        })
        assert.equal(tRes.status, 201)
        const tBody = await tRes.json()
        fullThanId = tBody.than_ids[0]
        remnantThanId = tBody.than_ids[1]

        const listRes = await fetch(`${baseUrl}/api/bales/${baleId}/thans`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        const list = await listRes.json()
        assert.equal(list.length, 2)
        assert.equal(list[0].shade_lot, 'LOT-44B')
        assert.equal(Number(list[0].width_inches), 58)
        assert.equal(Number(list[0].shrinkage_pct), 2.5)
        assert.equal(list[0].finish_type, 'Mercerized')
        assert.equal(Number(list[0].is_remnant), 0)
        assert.equal(Number(list[1].is_remnant), 1)
    })

    it('transfers a roll between warehouse racks and records movement', async () => {
        const res = await fetch(`${baseUrl}/api/operations/thans/${fullThanId}/transfer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ to_location: 'Rack-C4', notes: 'Moved to dispatch bay' })
        })
        assert.equal(res.status, 200)
        const body = await res.json()
        assert.equal(body.from_location, 'Rack-A1')
        assert.equal(body.to_location, 'Rack-C4')

        const movRes = await fetch(`${baseUrl}/api/operations/thans/${fullThanId}/movements`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        const movBody = await movRes.json()
        assert.equal(movBody.than.warehouse_location, 'Rack-C4')
        assert.ok(movBody.movements.some(m => m.movement_type === 'transfer' && m.to_location === 'Rack-C4'))
    })

    it('adjusts stock for shrinkage/damage and supports remnant filtering', async () => {
        const adjRes = await fetch(`${baseUrl}/api/operations/thans/${fullThanId}/adjust`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({
                adjustment_type: 'damage',
                deduct_meters: 37.5, // leaves 2.5m -> auto remnant
                notes: 'Water damage cut away'
            })
        })
        assert.equal(adjRes.status, 200)
        const adjBody = await adjRes.json()
        assert.equal(adjBody.old_stock, 40)
        assert.equal(adjBody.new_stock, 2.5)
        assert.equal(adjBody.is_remnant, true)

        const searchRes = await fetch(`${baseUrl}/api/inventory/search?q=LOT-44B&remnants_only=true`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(searchRes.status, 200)
        const results = await searchRes.json()
        assert.ok(results.some(r => r.than_id === fullThanId))
        assert.ok(results.some(r => r.than_id === remnantThanId))
    })

    it('blocks cross-tenant rack transfers and adjustments (returns 404)', async () => {
        const tLeak = await fetch(`${baseUrl}/api/operations/thans/${fullThanId}/transfer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ to_location: 'Hacked-Rack' })
        })
        assert.equal(tLeak.status, 404)

        const aLeak = await fetch(`${baseUrl}/api/operations/thans/${fullThanId}/adjust`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ new_stock: 0 })
        })
        assert.equal(aLeak.status, 404)
    })
})
