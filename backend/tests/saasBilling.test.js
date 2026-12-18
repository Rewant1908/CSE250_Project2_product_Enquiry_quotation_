// backend/tests/saasBilling.test.js
// SaaS Subscription Billing (Khalti / eSewa / Bank Transfer) & Plan Upgrade Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('SaaS Subscription Billing & Plan Upgrades (Khalti / eSewa / Bank)', () => {
    let server
    let baseUrl

    let org1Id
    let org2Id
    let u1Id
    let u2Id
    let superUserId
    let tokenOrg1
    let tokenOrg2
    let superToken
    let khaltiBillingId

    const nonce = `${Date.now()}_${Math.floor(Math.random() * 10000)}`

    before(async () => {
        await new Promise((resolve) => {
            server = app.listen(0, () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`
                resolve()
            })
        })

        const o1Res = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, plan, max_users, max_ai_messages_mo, is_active)
             VALUES (?, ?, 'NPR', 13.00, 'starter', 10, 500, 1)`,
            [`BillOrg1 ${nonce}`, `bill-1-${nonce}`]
        )
        org1Id = Number(o1Res.insertId)

        const o2Res = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, plan, max_users, max_ai_messages_mo, is_active)
             VALUES (?, ?, 'NPR', 13.00, 'starter', 10, 500, 1)`,
            [`BillOrg2 ${nonce}`, `bill-2-${nonce}`]
        )
        org2Id = Number(o2Res.insertId)

        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`bill_u1_${nonce}`, `bill_u1_${nonce}@test.com`, org1Id]
        )
        u1Id = Number(u1Res.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`bill_u2_${nonce}`, `bill_u2_${nonce}@test.com`, org2Id]
        )
        u2Id = Number(u2Res.insertId)

        const suRes = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id, platform_role)
             VALUES (?, 'test_hash', ?, 'admin', 1, 'super_admin')`,
            [`bill_su_${nonce}`, `bill_su_${nonce}@test.com`]
        )
        superUserId = Number(suRes.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (?, ?, 'owner'), (?, ?, 'owner')`,
            [org1Id, u1Id, org2Id, u2Id]
        )

        tokenOrg1 = jwt.sign(
            { user_id: u1Id, username: `bill_u1_${nonce}`, role: 'owner', org_id: org1Id, org_slug: `bill-1-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        tokenOrg2 = jwt.sign(
            { user_id: u2Id, username: `bill_u2_${nonce}`, role: 'owner', org_id: org2Id, org_slug: `bill-2-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        superToken = jwt.sign(
            { user_id: superUserId, username: `bill_su_${nonce}`, role: 'owner', org_id: 1, org_slug: 'kt-impex', platform_role: 'super_admin' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
    })

    after(async () => {
        try {
            await pool.query(`DELETE FROM saas_billing_invoices WHERE organization_id IN (?, ?)`, [org1Id, org2Id])
            await pool.query(`DELETE FROM audit_logs WHERE organization_id IN (?, ?)`, [org1Id, org2Id])
            await pool.query(`DELETE FROM organization_members WHERE organization_id IN (?, ?)`, [org1Id, org2Id])
            await pool.query(`DELETE FROM users WHERE user_id IN (?, ?, ?)`, [u1Id, u2Id, superUserId])
            await pool.query(`DELETE FROM organizations WHERE organization_id IN (?, ?)`, [org1Id, org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('lists SaaS plan catalog & completes Khalti checkout + verification to upgrade Org 1 to Growth', async () => {
        const listRes = await fetch(`${baseUrl}/api/saas/billing`, {
            headers: { Authorization: `Bearer ${tokenOrg1}` }
        })
        assert.equal(listRes.status, 200)
        const listData = await listRes.json()
        assert.equal(listData.current_plan, 'starter')
        assert.equal(listData.plans.length, 3)

        const chkRes = await fetch(`${baseUrl}/api/saas/billing/checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ plan: 'growth', billing_cycle: 'monthly', payment_gateway: 'khalti' })
        })
        assert.equal(chkRes.status, 201)
        const chkData = await chkRes.json()
        assert.equal(chkData.activated, false)
        assert.ok(chkData.billing.billing_number.startsWith('SUB-'))
        assert.equal(Number(chkData.billing.amount), 3500)
        assert.ok(chkData.gateway.pidx)
        khaltiBillingId = chkData.billing.billing_id

        // Org 2 must NOT be able to verify or hijack Org 1's billing invoice (returns 404)
        const crossVer = await fetch(`${baseUrl}/api/saas/billing/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ billing_id: khaltiBillingId })
        })
        assert.equal(crossVer.status, 404)

        // Org 1 verifies -> plan upgraded to Growth (35 seats, 2500 AI msgs)
        const verRes = await fetch(`${baseUrl}/api/saas/billing/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg1}` },
            body: JSON.stringify({ billing_id: khaltiBillingId })
        })
        assert.equal(verRes.status, 200)
        const verData = await verRes.json()
        assert.equal(verData.organization.plan, 'growth')
        assert.equal(Number(verData.organization.max_users), 35)
        assert.equal(Number(verData.organization.max_ai_messages_mo), 2500)
        assert.equal(verData.billing.status, 'paid')
    })

    it('creates a bank_transfer Enterprise invoice and lets Super-Admin approve it', async () => {
        const chkRes = await fetch(`${baseUrl}/api/saas/billing/checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({
                plan: 'enterprise',
                billing_cycle: 'annual',
                payment_gateway: 'bank_transfer',
                reference_no: `SWIFT-${nonce}`,
            })
        })
        assert.equal(chkRes.status, 201)
        const chkData = await chkRes.json()
        assert.equal(Number(chkData.billing.amount), 95000)
        const bId = chkData.billing.billing_id

        // Self-verify blocked for bank transfer
        const selfVer = await fetch(`${baseUrl}/api/saas/billing/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOrg2}` },
            body: JSON.stringify({ billing_id: bId })
        })
        assert.equal(selfVer.status, 400)

        // Super-admin approves bank invoice -> Org 2 becomes Enterprise
        const appRes = await fetch(`${baseUrl}/api/saas/super/billing/${bId}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
            body: JSON.stringify({ transaction_id: `BANK-VER-${nonce}` })
        })
        assert.equal(appRes.status, 200)
        const appData = await appRes.json()
        assert.equal(appData.billing.status, 'paid')

        const [o2] = await pool.query(`SELECT plan, max_users, max_ai_messages_mo FROM organizations WHERE organization_id = ?`, [org2Id])
        assert.equal(o2.plan, 'enterprise')
        assert.equal(Number(o2.max_users), 200)
        assert.equal(Number(o2.max_ai_messages_mo), 25000)
    })
})
