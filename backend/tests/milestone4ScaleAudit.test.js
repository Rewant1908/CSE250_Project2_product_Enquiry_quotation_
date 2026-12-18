// backend/tests/milestone4ScaleAudit.test.js
// Milestone 4: Scale, Audit Trail, Tenant Export, Tenant Rate Limiting & Per-Tenant WhatsApp Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'
import { createTenantRateLimiter } from '../middleware/tenantRateLimiter.js'
import { recordAudit } from '../services/auditService.js'
import { handlers } from '../queue/workers.js'
import { JOBS } from '../queue/index.js'

describe('Milestone 4 (Audit Trail, Data Export, Tenant Rate Limit & WhatsApp Routing)', () => {
    let server
    let baseUrl

    let org1UserId
    let org2Id
    let org2UserId
    let tokenOrg1
    let tokenOrg2
    let org2ProdId

    const nonce = `${Date.now()}_${Math.floor(Math.random() * 10000)}`

    before(async () => {
        await new Promise((resolve) => {
            server = app.listen(0, () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`
                resolve()
            })
        })

        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`m4_u1_${nonce}`, `m4_u1_${nonce}@test.com`]
        )
        org1UserId = Number(u1Res.insertId)

        const orgRes = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, whatsapp_phone_number_id, whatsapp_verify_token, is_active)
             VALUES (?, ?, 'NPR', 13.00, ?, ?, 1)`,
            [`M4 Org ${nonce}`, `m4-org-${nonce}`, `PNID-${nonce}`, `VERIFY-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`m4_u2_${nonce}`, `m4_u2_${nonce}@test.com`, org2Id]
        )
        org2UserId = Number(u2Res.insertId)

        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'admin'), (?, ?, 'owner')`,
            [org1UserId, org2Id, org2UserId]
        )

        const p2Res = await pool.query(
            `INSERT INTO products (organization_id, product_name, category, base_price)
             VALUES (?, ?, 'Cotton', 310)`,
            [org2Id, `M4_Prod_${nonce}`]
        )
        org2ProdId = Number(p2Res.insertId)

        tokenOrg1 = jwt.sign(
            { user_id: org1UserId, username: `m4_u1_${nonce}`, role: 'admin', org_id: 1, org_slug: 'kt-impex' },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
        tokenOrg2 = jwt.sign(
            { user_id: org2UserId, username: `m4_u2_${nonce}`, role: 'owner', org_id: org2Id, org_slug: `m4-org-${nonce}` },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
    })

    after(async () => {
        try {
            await pool.query(`DELETE FROM audit_logs WHERE organization_id = ? OR (organization_id = 1 AND user_id = ?)`, [org2Id, org1UserId])
            await pool.query(`DELETE FROM products WHERE product_id = ?`, [org2ProdId || 0])
            await pool.query(`DELETE FROM organization_members WHERE user_id IN (?, ?)`, [org1UserId, org2UserId])
            await pool.query(`DELETE FROM users WHERE user_id IN (?, ?)`, [org1UserId, org2UserId])
            await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('records and isolates per-tenant audit logs', async () => {
        await recordAudit(pool, {
            orgId: 1,
            userId: org1UserId,
            username: `m4_u1_${nonce}`,
            action: 'test.org1.secret_action',
            resourceType: 'product',
            resourceId: '999',
            details: { note: 'Org 1 private event' },
        })
        await recordAudit(pool, {
            orgId: org2Id,
            userId: org2UserId,
            username: `m4_u2_${nonce}`,
            action: 'test.org2.action',
            resourceType: 'product',
            resourceId: String(org2ProdId),
            details: { note: 'Org 2 event' },
        })

        const logs2Res = await fetch(`${baseUrl}/api/saas/audit-logs`, {
            headers: { Authorization: `Bearer ${tokenOrg2}` }
        })
        assert.equal(logs2Res.status, 200)
        const logs2 = await logs2Res.json()
        assert.ok(logs2.logs.some(l => l.action === 'test.org2.action'))
        assert.equal(logs2.logs.some(l => l.action === 'test.org1.secret_action'), false, 'Org 2 must not see Org 1 audit logs')
    })

    it('exports full tenant dataset strictly isolated by organization_id via GET /api/saas/export', async () => {
        const expRes = await fetch(`${baseUrl}/api/saas/export`, {
            headers: { Authorization: `Bearer ${tokenOrg2}` }
        })
        assert.equal(expRes.status, 200)
        const exp = await expRes.json()
        assert.equal(exp.organization.organization_id, org2Id)
        assert.equal(exp.data.products.length, 1)
        assert.equal(exp.data.products[0].product_id, org2ProdId)
        assert.ok(exp.data.products.every(p => Number(p.organization_id) === org2Id))
        assert.ok(exp.data.audit_logs.every(a => Number(a.organization_id) === org2Id))
    })

    it('enforces per-tenant rate limits independently across organizations', async () => {
        const mini = express()
        mini.use((req, _res, next) => {
            req.orgId = Number(req.headers['x-test-org'] || 1)
            next()
        })
        mini.use(createTenantRateLimiter({ maxPerWindow: 2, windowMs: 30_000 }))
        mini.get('/ping', (_req, res) => res.json({ ok: true }))

        const s = await new Promise((resolve) => {
            const inst = mini.listen(0, () => resolve(inst))
        })
        const miniUrl = `http://127.0.0.1:${s.address().port}`
        const tA = String(900000 + Math.floor(Math.random() * 90000))
        const tB = String(Number(tA) + 1)
        try {
            const r1 = await fetch(`${miniUrl}/ping`, { headers: { 'x-test-org': tA } })
            const r2 = await fetch(`${miniUrl}/ping`, { headers: { 'x-test-org': tA } })
            const r3 = await fetch(`${miniUrl}/ping`, { headers: { 'x-test-org': tA } })
            assert.equal(r1.status, 200)
            assert.equal(r2.status, 200)
            assert.equal(r3.status, 429)

            // Different tenant org is unaffected
            const otherOrg = await fetch(`${miniUrl}/ping`, { headers: { 'x-test-org': tB } })
            assert.equal(otherOrg.status, 200)
        } finally {
            await new Promise((resolve) => s.close(resolve))
        }
    })

    it('verifies tenant-specific Meta WhatsApp webhook token on GET /api/whatsapp/webhook', async () => {
        const okRes = await fetch(
            `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=VERIFY-${nonce}&hub.challenge=CHALLENGE_OK`
        )
        assert.equal(okRes.status, 200)
        assert.equal(await okRes.text(), 'CHALLENGE_OK')

        const badRes = await fetch(
            `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=WRONG_TOKEN&hub.challenge=NO`
        )
        assert.equal(badRes.status, 403)
    })

    it('runs background RECALCULATE_SPEEDS worker across all active orgs and sweeps overdue invoices', async () => {
        // Seed a past-due unpaid invoice in Org 2 + a than in Org 2
        const bRes = await pool.query(
            `INSERT INTO bales (organization_id, bale_code, arrival_date, purchase_cost, total_rolls, fabric_category)
             VALUES (?, ?, CURDATE(), 5000, 1, 'Cotton')`,
            [org2Id, `M4_B_${nonce}`]
        )
        const bId = Number(bRes.insertId)
        const tRes = await pool.query(
            `INSERT INTO thans (organization_id, than_code, bale_id, product_id, fabric_type, color, remaining_stock, cost_per_meter, selling_price, movement_speed, status)
             VALUES (?, ?, ?, ?, 'Cotton', 'Blue', 50, 150, 310, 'fast', 'available')`,
            [org2Id, `M4_T_${nonce}`, bId, org2ProdId]
        )
        const tId = Number(tRes.insertId)
        const invRes = await pool.query(
            `INSERT INTO invoices (organization_id, invoice_number, invoice_date, due_date, subtotal_amount, tax_rate, tax_amount, total_amount, amount_paid, status)
             VALUES (?, ?, DATE_SUB(CURDATE(), INTERVAL 40 DAY), DATE_SUB(CURDATE(), INTERVAL 10 DAY), 1000, 13, 130, 1130, 0, 'unpaid')`,
            [org2Id, `M4-INV-${nonce}`]
        )
        const invId = Number(invRes.insertId)

        try {
            const summary = await handlers[JOBS.RECALCULATE_SPEEDS]()
            assert.ok(summary.orgs >= 2, 'Worker should scan all active organizations')
            assert.ok(summary.markedOverdue >= 1, 'Worker should sweep past-due invoices')

            const [tRow] = await pool.query(`SELECT movement_speed FROM thans WHERE than_id = ?`, [tId])
            assert.equal(tRow.movement_speed, 'new') // 0 stock_out movements -> recalculated across org2Id

            const [invRow] = await pool.query(`SELECT status FROM invoices WHERE invoice_id = ?`, [invId])
            assert.equal(invRow.status, 'overdue')
        } finally {
            await pool.query(`DELETE FROM invoices WHERE invoice_id = ?`, [invId])
            await pool.query(`DELETE FROM thans WHERE than_id = ?`, [tId])
            await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [bId])
        }
    })
})
