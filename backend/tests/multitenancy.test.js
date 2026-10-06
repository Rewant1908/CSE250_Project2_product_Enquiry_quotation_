// backend/tests/multitenancy.test.js
// Milestone 2 — Cross-Tenant Isolation Test Suite
// Verifies strict multi-tenant boundary enforcement across:
// 1. REST API endpoints (Products, Quotations, Bales, Thans, Settings)
// 2. IDOR prevention on read, update, and delete
// 3. AI Agent tools execution contexts
// 4. Agent memory and DB query partitioning

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import app from '../server.js'
import pool from '../db.js'
import config from '../config.js'
import { runWithTenant } from '../tenantContext.js'
import { inventoryTools } from '../agents/tools/inventoryTools.js'
import { customerTools } from '../agents/tools/customerTools.js'
import { salesTools } from '../agents/tools/salesTools.js'
import { buildDealerTools } from '../agents/tools/dealerTools.js'
import { readMemory, writeMemorySnapshot } from '../agents/runner/agentMemory.js'

describe('Cross-Tenant Multi-Tenancy Isolation', () => {
    let server
    let baseUrl
    let org2Id
    let user1Id
    let user2Id
    let tokenOrg1
    let tokenOrg2

    // Track created IDs for strict clean up
    let product1Id
    let product2Id
    let cust1Id
    let cust2Id
    let quote1Id
    let quote2Id
    let bale1Id
    let bale2Id
    let than1Id
    let than2Id

    const testNonce = Date.now()

    before(async () => {
        // 1. Start ephemeral HTTP server
        await new Promise((resolve) => {
            server = app.listen(0, () => {
                const port = server.address().port
                baseUrl = `http://127.0.0.1:${port}`
                resolve()
            })
        })

        // 2. Provision Tenant Org 2
        const orgRes = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, is_active)
             VALUES (?, ?, 'NPR', 13.00, 1)`,
            [`Test Org ${testNonce}`, `test-org-${testNonce}`]
        )
        org2Id = Number(orgRes.insertId)

        // 3. Provision Admin users for Org 1 and Org 2
        const u1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`m2_admin1_${testNonce}`, `m2_1_${testNonce}@test.com`]
        )
        user1Id = Number(u1Res.insertId)

        const u2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`m2_admin2_${testNonce}`, `m2_2_${testNonce}@test.com`, org2Id]
        )
        user2Id = Number(u2Res.insertId)

        // Record memberships
        await pool.query(
            `INSERT INTO organization_members (organization_id, user_id, role)
             VALUES (1, ?, 'admin'), (?, ?, 'admin')`,
            [user1Id, org2Id, user2Id]
        )

        // 4. Generate JWT tokens
        tokenOrg1 = jwt.sign(
            {
                user_id: user1Id,
                username: `m2_admin1_${testNonce}`,
                role: 'admin',
                org_id: 1,
                org_slug: 'kt-impex'
            },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )

        tokenOrg2 = jwt.sign(
            {
                user_id: user2Id,
                username: `m2_admin2_${testNonce}`,
                role: 'admin',
                org_id: org2Id,
                org_slug: `test-org-${testNonce}`
            },
            config.auth.jwtSecret,
            { algorithm: 'HS256' }
        )
    })

    after(async () => {
        // Cleanup all records created during test
        try {
            if (than1Id || than2Id) {
                await pool.query(
                    `DELETE FROM inventory_movements WHERE than_id IN (?, ?)`,
                    [than1Id || 0, than2Id || 0]
                )
                await pool.query(
                    `DELETE FROM thans WHERE than_id IN (?, ?)`,
                    [than1Id || 0, than2Id || 0]
                )
            }
            if (bale1Id || bale2Id) {
                await pool.query(
                    `DELETE FROM bales WHERE bale_id IN (?, ?)`,
                    [bale1Id || 0, bale2Id || 0]
                )
            }
            if (quote1Id || quote2Id) {
                await pool.query(
                    `DELETE FROM quotation_items WHERE quotation_id IN (?, ?)`,
                    [quote1Id || 0, quote2Id || 0]
                )
                await pool.query(
                    `DELETE FROM quotations WHERE quotation_id IN (?, ?)`,
                    [quote1Id || 0, quote2Id || 0]
                )
            }
            if (cust1Id || cust2Id) {
                await pool.query(
                    `DELETE FROM customers WHERE customer_id IN (?, ?)`,
                    [cust1Id || 0, cust2Id || 0]
                )
            }
            if (product1Id || product2Id) {
                await pool.query(
                    `DELETE FROM products WHERE product_id IN (?, ?)`,
                    [product1Id || 0, product2Id || 0]
                )
            }
            if (org2Id) {
                await pool.query(`DELETE FROM app_settings WHERE organization_id = ?`, [org2Id])
                await pool.query(`DELETE FROM agent_memories WHERE organization_id = ?`, [org2Id])
                await pool.query(`DELETE FROM organization_members WHERE organization_id = ?`, [org2Id])
            }
            if (user1Id || user2Id) {
                await pool.query(`DELETE FROM organization_members WHERE user_id IN (?, ?)`, [user1Id, user2Id])
                await pool.query(`DELETE FROM users WHERE user_id IN (?, ?)`, [user1Id, user2Id])
            }
            if (org2Id) {
                await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
            }
        } catch (err) {
            console.error('Test cleanup error:', err)
        }

        if (server) {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    // ── 1. Products Isolation & IDOR Protection ───────────────────────────────
    describe('Product Isolation & IDOR Prevention', () => {
        it('creates products in respective organizations', async () => {
            // Org 1 creates Product 1
            const res1 = await fetch(`${baseUrl}/api/products`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${tokenOrg1}`
                },
                body: JSON.stringify({
                    product_name: `Org1_Cotton_${testNonce}`,
                    category: 'Cotton',
                    base_price: 150.00
                })
            })
            assert.equal(res1.status, 201)
            const data1 = await res1.json()
            product1Id = data1.product_id || data1.id
            assert.ok(product1Id, 'Product 1 ID should be returned')

            // Org 2 creates Product 2
            const res2 = await fetch(`${baseUrl}/api/products`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${tokenOrg2}`
                },
                body: JSON.stringify({
                    product_name: `Org2_Shirting_${testNonce}`,
                    category: 'Shirting',
                    base_price: 320.00
                })
            })
            assert.equal(res2.status, 201)
            const data2 = await res2.json()
            product2Id = data2.product_id || data2.id
            assert.ok(product2Id, 'Product 2 ID should be returned')
        })

        it('GET /api/products returns only tenant products', async () => {
            const res = await fetch(`${baseUrl}/api/products`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 200)
            const products = await res.json()
            assert.ok(Array.isArray(products))

            const hasOrg2Product = products.some(p => p.product_id === product2Id)
            const hasOrg1Product = products.some(p => p.product_id === product1Id)

            assert.equal(hasOrg2Product, true, 'Org 2 should see its own product')
            assert.equal(hasOrg1Product, false, 'Org 2 MUST NEVER see Org 1 product')
        })

        it('GET /api/products/:id blocks cross-tenant access (IDOR read returns 404)', async () => {
            const res = await fetch(`${baseUrl}/api/products/${product1Id}`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 404, 'Cross-tenant GET must return 404')
        })

        it('PUT /api/products/:id blocks cross-tenant modification (IDOR write returns 404)', async () => {
            const res = await fetch(`${baseUrl}/api/products/${product1Id}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${tokenOrg2}`
                },
                body: JSON.stringify({
                    product_name: 'Hacked_Org1_Product',
                    base_price: 1.00
                })
            })
            assert.equal(res.status, 404, 'Cross-tenant PUT must return 404')

            // Verify Org 1 product was not modified
            const check = await pool.query(
                `SELECT product_name FROM products WHERE product_id = ?`,
                [product1Id]
            )
            assert.equal(check[0].product_name, `Org1_Cotton_${testNonce}`)
        })

        it('DELETE /api/products/:id blocks cross-tenant deletion (IDOR delete returns 404)', async () => {
            const res = await fetch(`${baseUrl}/api/products/${product1Id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 404, 'Cross-tenant DELETE must return 404')

            // Verify Org 1 product still exists
            const check = await pool.query(
                `SELECT product_id FROM products WHERE product_id = ?`,
                [product1Id]
            )
            assert.equal(check.length, 1)
        })
    })

    // ── 2. Quotation Isolation ────────────────────────────────────────────────
    describe('Quotation Isolation', () => {
        before(async () => {
            // Seed customer in Org 1 and customer in Org 2
            const c1 = await pool.query(
                `INSERT INTO customers (customer_name, contact_phone, organization_id)
                 VALUES (?, '9800000001', 1)`,
                [`Customer_Org1_${testNonce}`]
            )
            cust1Id = Number(c1.insertId)

            const c2 = await pool.query(
                `INSERT INTO customers (customer_name, contact_phone, organization_id)
                 VALUES (?, '9800000002', ?)`,
                [`Customer_Org2_${testNonce}`, org2Id]
            )
            cust2Id = Number(c2.insertId)

            // Seed quotation in Org 1 and quotation in Org 2
            const q1 = await pool.query(
                `INSERT INTO quotations (customer_id, user_id, organization_id, status, total_amount)
                 VALUES (?, ?, 1, 'draft', 5000.00)`,
                [cust1Id, user1Id]
            )
            quote1Id = Number(q1.insertId)

            const q2 = await pool.query(
                `INSERT INTO quotations (customer_id, user_id, organization_id, status, total_amount)
                 VALUES (?, ?, ?, 'draft', 12000.00)`,
                [cust2Id, user2Id, org2Id]
            )
            quote2Id = Number(q2.insertId)
        })

        it('GET /api/quotations returns only tenant quotations', async () => {
            const res = await fetch(`${baseUrl}/api/quotations`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 200)
            const data = await res.json()
            const quotes = Array.isArray(data) ? data : data.quotations || []

            const hasQuote2 = quotes.some(q => q.quotation_id === quote2Id)
            const hasQuote1 = quotes.some(q => q.quotation_id === quote1Id)

            assert.equal(hasQuote2, true, 'Org 2 should see Quote 2')
            assert.equal(hasQuote1, false, 'Org 2 MUST NEVER see Quote 1')
        })

        it('GET /api/quotations/:id returns 404 for cross-tenant request', async () => {
            const res = await fetch(`${baseUrl}/api/quotations/${quote1Id}`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 404)
        })

        it('PUT /api/quotations/:id/status returns 404 for cross-tenant update', async () => {
            const res = await fetch(`${baseUrl}/api/quotations/${quote1Id}/status`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${tokenOrg2}`
                },
                body: JSON.stringify({ status: 'declined' })
            })
            assert.equal(res.status, 404)
        })
    })

    // ── 3. Bales & Operations Isolation ───────────────────────────────────────
    describe('Bales & Operations Thans Isolation', () => {
        before(async () => {
            const b1 = await pool.query(
                `INSERT INTO bales (bale_code, organization_id, arrival_date, purchase_cost, total_rolls, fabric_category)
                 VALUES (?, 1, CURDATE(), 25000, 10, 'Cotton')`,
                [`B1_${testNonce}`]
            )
            bale1Id = Number(b1.insertId)

            const b2 = await pool.query(
                `INSERT INTO bales (bale_code, organization_id, arrival_date, purchase_cost, total_rolls, fabric_category)
                 VALUES (?, ?, CURDATE(), 45000, 15, 'Silk')`,
                [`B2_${testNonce}`, org2Id]
            )
            bale2Id = Number(b2.insertId)

            const t1 = await pool.query(
                `INSERT INTO thans (than_code, product_id, bale_id, organization_id, fabric_type, color, remaining_stock, cost_per_meter, selling_price, status)
                 VALUES (?, ?, ?, 1, 'Cotton', 'Navy Blue', 50, 100, 150, 'available')`,
                [`T1_${testNonce}`, product1Id, bale1Id]
            )
            than1Id = Number(t1.insertId)

            const t2 = await pool.query(
                `INSERT INTO thans (than_code, product_id, bale_id, organization_id, fabric_type, color, remaining_stock, cost_per_meter, selling_price, status)
                 VALUES (?, ?, ?, ?, 'Silk', 'Emerald Green', 80, 200, 320, 'available')`,
                [`T2_${testNonce}`, product2Id, bale2Id, org2Id]
            )
            than2Id = Number(t2.insertId)
        })

        it('GET /api/bales isolates tenant bales', async () => {
            const res = await fetch(`${baseUrl}/api/bales`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 200)
            const data = await res.json()
            const bales = Array.isArray(data) ? data : data.bales || []

            const hasBale2 = bales.some(b => b.bale_id === bale2Id)
            const hasBale1 = bales.some(b => b.bale_id === bale1Id)

            assert.equal(hasBale2, true)
            assert.equal(hasBale1, false)
        })

        it('GET /api/operations/thans isolates inventory thans', async () => {
            const res = await fetch(`${baseUrl}/api/operations/thans`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res.status, 200)
            const data = await res.json()
            const thans = Array.isArray(data) ? data : data.thans || []

            const hasThan2 = thans.some(t => t.than_id === than2Id)
            const hasThan1 = thans.some(t => t.than_id === than1Id)

            assert.equal(hasThan2, true)
            assert.equal(hasThan1, false)
        })
    })

    // ── 4. App Settings Tenant Partitioning ───────────────────────────────────
    describe('App Settings Partitioning', () => {
        it('isolates settings updates between tenants', async () => {
            // Update dead stock threshold for Org 2
            const putRes = await fetch(`${baseUrl}/api/admin/settings`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${tokenOrg2}`
                },
                body: JSON.stringify({ dead_stock_days: 42 })
            })
            assert.equal(putRes.status, 200)

            // Read settings for Org 2
            const res2 = await fetch(`${baseUrl}/api/admin/settings`, {
                headers: { Authorization: `Bearer ${tokenOrg2}` }
            })
            assert.equal(res2.status, 200)
            const data2 = await res2.json()
            assert.equal(data2.dead_stock_days, 42)

            // Read settings for Org 1 (should NOT be 42)
            const res1 = await fetch(`${baseUrl}/api/admin/settings`, {
                headers: { Authorization: `Bearer ${tokenOrg1}` }
            })
            assert.equal(res1.status, 200)
            const data1 = await res1.json()
            assert.notEqual(data1.dead_stock_days, 42, 'Org 1 settings should remain unpolluted')
        })
    })

    // ── 5. AI Agent Tools Multi-Tenant Isolation ──────────────────────────────
    describe('AI Agent Tools Scoping', () => {
        it('search_product_stock tool only searches within active tenant', async () => {
            const searchTool = inventoryTools.find(t => t.name === 'search_product_stock')
            assert.ok(searchTool)

            // Execute within Org 2 context looking for Org 1's unique Than 1 code
            const resultOrg2 = await runWithTenant({ orgId: org2Id, userId: user2Id, role: 'admin' }, async () => {
                return await searchTool.execute({ search_term: `T1_${testNonce}` }, pool)
            })

            assert.equal(resultOrg2.count, 0, 'Org 2 should find 0 results for Org 1 than')

            // Execute within Org 1 context looking for Org 1's unique Than 1 code
            const resultOrg1 = await runWithTenant({ orgId: 1, userId: user1Id, role: 'admin' }, async () => {
                return await searchTool.execute({ search_term: `T1_${testNonce}` }, pool)
            })

            assert.equal(resultOrg1.count, 1, 'Org 1 should find its own than')
            assert.equal(resultOrg1.results[0].than_id, than1Id)
        })

        it('list_customers tool only returns tenant customers', async () => {
            const custTool = customerTools.find(t => t.name === 'list_customers')
            assert.ok(custTool)

            const res = await runWithTenant({ orgId: org2Id, userId: user2Id, role: 'admin' }, async () => {
                return await custTool.execute({ limit: 50 }, pool)
            })

            const hasCust2 = res.customers.some(c => c.customer_id === cust2Id)
            const hasCust1 = res.customers.some(c => c.customer_id === cust1Id)

            assert.equal(hasCust2, true)
            assert.equal(hasCust1, false)
        })

        it('dealerTools only aggregate quotations for specified tenant', async () => {
            const dealerTools = buildDealerTools(user2Id, org2Id)
            const kpiTool = dealerTools.find(t => t.name === 'get_my_kpis')
            assert.ok(kpiTool)

            const res = await kpiTool.execute({}, pool)
            assert.equal(Number(res.kpis.total_quotations), 1, 'User 2 in Org 2 should only have 1 quote')
        })

        it('get_sales_summary tool only aggregates transactions for active tenant', async () => {
            const salesSummaryTool = salesTools.find(t => t.name === 'get_sales_summary')
            assert.ok(salesSummaryTool)

            const res = await runWithTenant({ orgId: org2Id, userId: user2Id, role: 'admin' }, async () => {
                return await salesSummaryTool.execute({ period: 'today' }, pool)
            })

            // Org 2 has no transactions recorded today
            assert.equal(Number(res.summary.transaction_count || 0), 0)
        })
    })

    // ── 6. Agent Memory Isolation ─────────────────────────────────────────────
    describe('Agent Memory Multi-Tenant Isolation', () => {
        const memAgent = `tenant_test_agent_${testNonce}`

        it('isolates project-level agent memories across tenants', async () => {
            // Write memory in Org 1
            await runWithTenant({ orgId: 1, userId: user1Id, role: 'admin' }, async () => {
                await writeMemorySnapshot('project', memAgent, 'system', 'Tenant 1 Secret Strategy')
            })

            // Write memory in Org 2
            await runWithTenant({ orgId: org2Id, userId: user2Id, role: 'admin' }, async () => {
                await writeMemorySnapshot('project', memAgent, 'system', 'Tenant 2 Confidential Playbook')
            })

            // Read Org 1 memory from Org 1 context
            const mem1 = await runWithTenant({ orgId: 1, userId: user1Id, role: 'admin' }, async () => {
                return await readMemory('project', memAgent, 'system')
            })
            assert.equal(mem1, 'Tenant 1 Secret Strategy')

            // Read Org 2 memory from Org 2 context
            const mem2 = await runWithTenant({ orgId: org2Id, userId: user2Id, role: 'admin' }, async () => {
                return await readMemory('project', memAgent, 'system')
            })
            assert.equal(mem2, 'Tenant 2 Confidential Playbook')
        })
    })
})
