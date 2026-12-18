// backend/tests/saasLayer.test.js
// Milestone 3 SaaS Layer Integration & Security Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'

describe('Milestone 3 SaaS Layer (Onboarding, Settings, Invites, Quota, Super-Admin)', () => {
    let server
    let baseUrl

    let newOrgId
    let ownerUserId
    let ownerToken
    let invitedUserId
    let invitedToken
    let superUserId
    let superToken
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

        const sRes = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id, platform_role)
             VALUES (?, 'test_hash', ?, 'admin', 1, 'super_admin')`,
            [`saas_super_${nonce}`, `saas_super_${nonce}@test.com`]
        )
        superUserId = Number(sRes.insertId)
        superToken = jwt.sign(
            { user_id: superUserId, username: `saas_super_${nonce}`, role: 'owner', org_id: 1, org_slug: 'kt-impex', platform_role: 'super_admin' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
    })

    after(async () => {
        try {
            if (invoiceId) {
                await pool.query(`DELETE FROM payments WHERE invoice_id = ?`, [invoiceId])
                await pool.query(`DELETE FROM invoices WHERE invoice_id = ?`, [invoiceId])
            }
            if (orderId) {
                await pool.query(`DELETE FROM orders WHERE order_id = ?`, [orderId])
            }
            await pool.query(`DELETE FROM quotation_items WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM quotations WHERE quotation_id = ?`, [quotationId || 0])
            await pool.query(`DELETE FROM customers WHERE customer_id = ?`, [customerId || 0])
            if (newOrgId) {
                await pool.query(`DELETE FROM app_settings WHERE organization_id = ?`, [newOrgId])
                await pool.query(`DELETE FROM organization_invitations WHERE organization_id = ?`, [newOrgId])
                await pool.query(`DELETE FROM organization_members WHERE organization_id = ?`, [newOrgId])
            }
            await pool.query(
                `DELETE FROM users WHERE user_id IN (?, ?, ?)`,
                [ownerUserId || 0, invitedUserId || 0, superUserId || 0]
            )
            if (newOrgId) {
                await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [newOrgId])
            }
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('onboards a new SaaS organization via POST /api/auth/register-org', async () => {
        const res = await fetch(`${baseUrl}/api/auth/register-org`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                org_name: `Himalayan Silks ${nonce}`,
                currency: 'NPR',
                tax_rate: 13,
                invoice_prefix: 'HMS',
                username: `saas_owner_${nonce}`,
                email: `saas_owner_${nonce}@test.com`,
                password: 'Password123!',
            })
        })
        assert.equal(res.status, 201)
        const data = await res.json()
        assert.equal(data.success, true)
        assert.equal(data.role, 'owner')
        assert.equal(data.plan, 'starter')
        assert.equal(data.invoice_prefix, 'HMS')
        assert.ok(data.token)
        newOrgId = data.org_id
        ownerUserId = data.user_id
        ownerToken = data.token
    })

    it('updates organization branding/billing settings and uses custom invoice_prefix on generated invoices', async () => {
        const putRes = await fetch(`${baseUrl}/api/saas/organization`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({
                name: `Himalayan Silks Updated ${nonce}`,
                currency: 'INR',
                tax_rate: 12,
                invoice_prefix: 'HIMX',
                phone: '+977-9800000000',
            })
        })
        assert.equal(putRes.status, 200)
        const putData = await putRes.json()
        assert.equal(putData.organization.currency, 'INR')
        assert.equal(Number(putData.organization.tax_rate), 12)
        assert.equal(putData.organization.invoice_prefix, 'HIMX')

        // Seed customer & accepted quotation in newOrgId -> invoice uses HIMX- prefix & 12% tax
        const cRes = await pool.query(
            `INSERT INTO customers (organization_id, customer_name) VALUES (?, ?)`,
            [newOrgId, `SaasCust_${nonce}`]
        )
        customerId = Number(cRes.insertId)

        const qRes = await pool.query(
            `INSERT INTO quotations (organization_id, quotation_number, customer_id, user_id, status, total_amount)
             VALUES (?, ?, ?, ?, 'accepted', 1000)`,
            [newOrgId, `KTQ-S-${String(Date.now()).slice(-7)}`, customerId, ownerUserId]
        )
        quotationId = Number(qRes.insertId)

        const invRes = await fetch(`${baseUrl}/api/invoices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ quotation_id: quotationId })
        })
        assert.equal(invRes.status, 201)
        const invData = await invRes.json()
        invoiceId = invData.invoice.invoice_id
        orderId = invData.invoice.order_id
        assert.ok(invData.invoice.invoice_number.startsWith('HIMX-'), `Expected HIMX- prefix, got ${invData.invoice.invoice_number}`)
        assert.equal(Number(invData.invoice.total_amount), 1120) // 1000 + 12%
    })

    it('creates & accepts team invitations, enforces seat quota, and switches organizations', async () => {
        const invRes = await fetch(`${baseUrl}/api/saas/invitations`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ email: `dealer_inv_${nonce}@test.com`, role: 'dealer' })
        })
        assert.equal(invRes.status, 201)
        const invData = await invRes.json()
        const token = invData.invitation.token

        const accRes = await fetch(`${baseUrl}/api/auth/accept-invite`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                token,
                username: `saas_dlr_${nonce}`,
                password: 'Password123!',
            })
        })
        assert.equal(accRes.status, 201)
        const accData = await accRes.json()
        assert.equal(accData.role, 'dealer')
        assert.equal(accData.org_id, newOrgId)
        invitedUserId = accData.user_id
        invitedToken = accData.token

        // Add superUser also as member of newOrgId and verify Org Switcher
        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role, is_active) VALUES (?, ?, 'admin', 1)`,
            [newOrgId, superUserId]
        )
        const myOrgsRes = await fetch(`${baseUrl}/api/saas/my-orgs`, {
            headers: { Authorization: `Bearer ${superToken}` }
        })
        assert.equal(myOrgsRes.status, 200)
        const myOrgs = await myOrgsRes.json()
        assert.ok(myOrgs.orgs.some(o => o.organization_id === newOrgId))

        const switchRes = await fetch(`${baseUrl}/api/auth/switch-org`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
            body: JSON.stringify({ organization_id: newOrgId })
        })
        assert.equal(switchRes.status, 200)
        const swData = await switchRes.json()
        assert.equal(swData.org_id, newOrgId)
        assert.ok(swData.token)

        // Seat limit enforcement: set max_users = 2 -> 3 active members -> next invite gets 409
        await pool.query(`UPDATE organizations SET max_users = 2 WHERE organization_id = ?`, [newOrgId])
        const blockedInv = await fetch(`${baseUrl}/api/saas/invitations`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ email: `blocked_${nonce}@test.com`, role: 'staff' })
        })
        assert.equal(blockedInv.status, 409)
    })

    it('enforces monthly AI quota metering (429 when exhausted) and isolates Super-Admin console (403 for non-super)', async () => {
        const currentPeriod = new Date().toISOString().slice(0, 7)
        await pool.query(
            `UPDATE organizations SET max_ai_messages_mo = 3, ai_messages_used_mo = 3, usage_period = ? WHERE organization_id = ?`,
            [currentPeriod, newOrgId]
        )
        const aiBlocked = await fetch(`${baseUrl}/api/agents/user-chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${invitedToken}` },
            body: JSON.stringify({ message: 'check my kpis' })
        })
        assert.equal(aiBlocked.status, 429)
        const aiBody = await aiBlocked.json()
        assert.equal(aiBody.code, 'AI_QUOTA_EXCEEDED')

        // Non-super user blocked from Super-Admin console
        const denySuper = await fetch(`${baseUrl}/api/saas/super/organizations`, {
            headers: { Authorization: `Bearer ${ownerToken}` }
        })
        assert.equal(denySuper.status, 403)

        // Super-admin upgrades org to 'growth' plan -> resets max_ai_messages_mo to 2500
        const okSuper = await fetch(`${baseUrl}/api/saas/super/organizations/${newOrgId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
            body: JSON.stringify({ plan: 'growth' })
        })
        assert.equal(okSuper.status, 200)
        const upgraded = await okSuper.json()
        assert.equal(upgraded.organization.plan, 'growth')
        assert.equal(Number(upgraded.organization.max_ai_messages_mo), 2500)
    })
})
