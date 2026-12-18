// backend/tests/agentErpTools.test.js
// Textile ERP AI Agent Tooling & Registry Integration Tests

import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pool from '../db.js'
import { runWithTenant } from '../tenantContext.js'
import { AGENT_TOOL_REGISTRY, getToolByName } from '../agents/runner/agentRegistry.js'
import { buildDealerTools } from '../agents/tools/dealerTools.js'

describe('Textile ERP AI Coordinator, Specialist & Dealer Agent Tools', () => {
    let org2Id
    let adminUserId
    let dealer1UserId
    let dealer2UserId
    let productId
    let supplierId
    let poId
    let baleId
    let thanId
    let retailerId
    let quotationId
    let orderId
    let invoiceId
    let dealerQuotationId

    const nonce = `${Date.now()}_${Math.floor(Math.random() * 10000)}`

    before(async () => {
        const orgRes = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, is_active)
             VALUES (?, ?, 'NPR', 13.00, 1)`,
            [`AgentERP Org ${nonce}`, `ag-erp-${nonce}`]
        )
        org2Id = Number(orgRes.insertId)

        const aRes = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', 1)`,
            [`ag_adm_${nonce}`, `ag_adm_${nonce}@test.com`]
        )
        adminUserId = Number(aRes.insertId)

        const d1Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'user', 1)`,
            [`ag_d1_${nonce}`, `ag_d1_${nonce}@test.com`]
        )
        dealer1UserId = Number(d1Res.insertId)

        const d2Res = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'user', 1)`,
            [`ag_d2_${nonce}`, `ag_d2_${nonce}@test.com`]
        )
        dealer2UserId = Number(d2Res.insertId)

        const rRes = await pool.query(
            `INSERT INTO retailers (organization_id, shop_name, phone, market_location, payment_pattern, credit_limit, credit_days, assigned_user_id)
             VALUES (1, ?, '9800112233', 'Indrachowk', 'credit_good', 60000, 30, ?)`,
            [`AgShop_${nonce}`, dealer1UserId]
        )
        retailerId = Number(rRes.insertId)

        const pRes = await pool.query(
            `INSERT INTO products (organization_id, product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price)
             VALUES (1, ?, 'Cotton', 300, '5208', 5, 270, 330)`,
            [`AgCotton_${nonce}`]
        )
        productId = Number(pRes.insertId)

        const sRes = await pool.query(
            `INSERT INTO suppliers (organization_id, supplier_name, factory_name, quality_rating, delay_frequency)
             VALUES (1, ?, 'Surat Looms', 4.5, 'low')`,
            [`AgMill_${nonce}`]
        )
        supplierId = Number(sRes.insertId)
    })

    after(async () => {
        if (invoiceId) {
            await pool.query(`DELETE FROM payments WHERE invoice_id = ?`, [invoiceId])
            await pool.query(`DELETE FROM invoices WHERE invoice_id = ?`, [invoiceId])
        }
        if (orderId) {
            await pool.query(`DELETE FROM dispatches WHERE order_id = ?`, [orderId])
            await pool.query(`DELETE FROM orders WHERE order_id = ?`, [orderId])
        }
        await pool.query(`DELETE FROM inventory_movements WHERE than_id = ?`, [thanId || 0])
        await pool.query(`DELETE FROM quotation_items WHERE quotation_id IN (?, ?)`, [quotationId || 0, dealerQuotationId || 0])
        await pool.query(`DELETE FROM quotations WHERE quotation_id IN (?, ?)`, [quotationId || 0, dealerQuotationId || 0])
        await pool.query(`DELETE FROM customers WHERE customer_name LIKE ?`, [`AgCust%${nonce}%`])
        await pool.query(`DELETE FROM thans WHERE than_id = ?`, [thanId || 0])
        await pool.query(`DELETE FROM bales WHERE bale_id = ?`, [baleId || 0])
        await pool.query(`DELETE FROM purchase_orders WHERE po_id = ?`, [poId || 0])
        await pool.query(`DELETE FROM suppliers WHERE supplier_id = ?`, [supplierId || 0])
        await pool.query(`DELETE FROM products WHERE product_id = ?`, [productId || 0])
        await pool.query(`DELETE FROM retailers WHERE retailer_id = ?`, [retailerId || 0])
        await pool.query(`DELETE FROM users WHERE user_id IN (?, ?, ?)`, [adminUserId, dealer1UserId, dealer2UserId])
        await pool.query(`DELETE FROM organizations WHERE organization_id = ?`, [org2Id])
    })

    it('registers procurement & pricing specialists alongside all Textile ERP tools', () => {
        assert.ok(Array.isArray(AGENT_TOOL_REGISTRY.procurement) && AGENT_TOOL_REGISTRY.procurement.length > 0)
        assert.ok(Array.isArray(AGENT_TOOL_REGISTRY.pricing) && AGENT_TOOL_REGISTRY.pricing.length > 0)
        for (const name of [
            'get_order_detail', 'update_order_status', 'dispatch_order', 'generate_tax_invoice',
            'get_invoice_detail', 'record_retailer_lumpsum_payment', 'get_retailer_ledger',
            'search_thans_by_shade_or_width', 'adjust_than_stock',
            'process_mill_bale_return', 'list_bale_returns',
            'get_tax_register_summary', 'get_festival_demand_forecast',
        ]) {
            assert.ok(getToolByName(name), `Missing coordinator tool: ${name}`)
        }
    })

    it('executes Procurement PO -> Bale -> Breakdown (with shade_lot/width/short_meters) -> Shade Search -> Shrinkage Adjust -> Mill Return', async () => {
        await runWithTenant({ orgId: 1, userId: adminUserId, role: 'admin' }, async () => {
            const createPo = getToolByName('create_purchase_order')
            const poRes = await createPo.execute({
                supplier_id: supplierId,
                fabric_category: 'Cotton',
                expected_rolls: 1,
                expected_meters: 100,
                expected_cost: 20000,
            }, pool)
            assert.equal(poRes.success, true)
            poId = poRes.po_id

            const createBale = getToolByName('create_bale')
            const baleRes = await createBale.execute({
                bale_code: `AG_B_${nonce}`,
                supplier_id: supplierId,
                po_id: poId,
                arrival_date: '2026-12-18',
                purchase_cost: 20000,
                total_rolls: 1,
                fabric_category: 'Cotton',
            }, pool)
            assert.equal(baleRes.success, true)
            baleId = baleRes.bale_id

            const breakdown = getToolByName('breakdown_bale_into_thans')
            const bdRes = await breakdown.execute({
                bale_id: baleId,
                thans: [{
                    than_code: `AG_T_${nonce}`,
                    product_id: productId,
                    fabric_type: 'Cotton',
                    color: 'Ivory',
                    shade_lot: 'SHD-77',
                    width_inches: 58,
                    shrinkage_pct: 2.5,
                    finish_type: 'Mercerized',
                    meter_length: 95,
                    cost_per_meter: 180,
                    selling_price: 300,
                    warehouse_location: 'Rack-Z1',
                }]
            }, pool)
            assert.equal(bdRes.success, true)
            assert.equal(bdRes.short_meters, 5)
            thanId = bdRes.than_ids[0]

            const shadeSearch = getToolByName('search_thans_by_shade_or_width')
            const ssRes = await shadeSearch.execute({ shade_lot: 'SHD-77', width_inches: 58 }, pool)
            assert.ok(ssRes.thans.some(t => t.than_id === thanId))

            const adjust = getToolByName('adjust_than_stock')
            const adjRes = await adjust.execute({
                than_id: thanId,
                adjustment_type: 'adjustment',
                deduct_meters: 2,
                notes: 'Shrinkage test sample cut',
            }, pool)
            assert.equal(adjRes.success, true)
            assert.equal(adjRes.new_stock, 93)

            // Cross-tenant adjustment must fail cleanly with not found
            const leakRes = await runWithTenant({ orgId: org2Id, userId: adminUserId, role: 'admin' }, async () => {
                return await adjust.execute({ than_id: thanId, deduct_meters: 1 }, pool)
            })
            assert.ok(leakRes.error)

            const millRet = getToolByName('process_mill_bale_return')
            const mrRes = await millRet.execute({
                bale_id: baleId,
                reason: 'Shade mismatch batch SHD-77',
                debit_note_amount: 5000,
            }, pool)
            assert.equal(mrRes.success, true)
            assert.equal(mrRes.debit_note_amount, 5000)

            const listRet = getToolByName('list_bale_returns')
            const lrRes = await listRet.execute({}, pool)
            assert.ok(lrRes.bale_returns.some(b => b.bale_id === baleId && Number(b.short_meters) === 5))
        })
    })

    it('executes Coordinator O2C (Create -> Accept -> Dispatch LR -> Tax Invoice -> FIFO Payment -> Tax/Festival Analytics) & Dealer ERP Tools', async () => {
        await runWithTenant({ orgId: 1, userId: adminUserId, role: 'admin' }, async () => {
            const createQ = getToolByName('create_quotation')
            const qRes = await createQ.execute({
                customer_name: `AgCust_${nonce}`,
                contact_phone: '9800112233',
                items: [{ product_id: productId, quantity: 10, unit_price: 300 }]
            }, pool)
            assert.equal(qRes.success, true)
            quotationId = qRes.quotation_id

            // Link quotation to our dealer1UserId & retailer so dealerTools tests ownership cleanly
            await pool.query(`UPDATE quotations SET user_id = ? WHERE quotation_id = ?`, [dealer1UserId, quotationId])

            const accQ = getToolByName('accept_quotation')
            const accRes = await accQ.execute({ quotation_id: quotationId }, pool)
            assert.equal(accRes.success, true)
            orderId = accRes.order_id

            const dispOrder = getToolByName('dispatch_order')
            const dRes = await dispOrder.execute({
                order_id: orderId,
                transporter_name: 'Everest Cargo',
                lr_number: `LR-AG-${nonce}`,
                bale_count: 1,
                delivery_status: 'in_transit',
            }, pool)
            assert.equal(dRes.success, true)
            assert.equal(dRes.order_status, 'dispatched')

            const ordDet = getToolByName('get_order_detail')
            const odRes = await ordDet.execute({ order_id: orderId }, pool)
            assert.equal(odRes.dispatch.lr_number, `LR-AG-${nonce}`)

            const genInv = getToolByName('generate_tax_invoice')
            const invRes = await genInv.execute({ order_id: orderId }, pool)
            assert.equal(invRes.success, true)
            invoiceId = invRes.invoice.invoice_id
            await pool.query(`UPDATE invoices SET retailer_id = ? WHERE invoice_id = ?`, [retailerId, invoiceId])

            const invDet = getToolByName('get_invoice_detail')
            const idRes = await invDet.execute({ invoice_id: invoiceId }, pool)
            assert.equal(idRes.invoice.invoice_id, invoiceId)

            const fifoPay = getToolByName('record_retailer_lumpsum_payment')
            const payRes = await fifoPay.execute({
                retailer_id: retailerId,
                amount_paid: 1000,
                mode: 'bank',
                reference_number: `UTR-AG-${nonce}`,
            }, pool)
            assert.equal(payRes.success, true)
            assert.equal(payRes.allocations.length, 1)

            const ledgerTool = getToolByName('get_retailer_ledger')
            const ledRes = await ledgerTool.execute({ retailer_id: retailerId }, pool)
            assert.equal(ledRes.summary.credit_limit, 60000)
            assert.ok(ledRes.invoices.some(i => i.invoice_id === invoiceId))

            const taxTool = getToolByName('get_tax_register_summary')
            const taxRes = await taxTool.execute({}, pool)
            assert.ok(Number(taxRes.totals.tax_collected) > 0)

            const festTool = getToolByName('get_festival_demand_forecast')
            const festRes = await festTool.execute({}, pool)
            assert.ok(Array.isArray(festRes.category_readiness))
        })

        // Dealer ERP Tools verification + cross-dealer isolation
        const d1Tools = buildDealerTools(dealer1UserId, 1)
        const d2Tools = buildDealerTools(dealer2UserId, 1)

        const kpiRes = await d1Tools.find(t => t.name === 'get_my_kpis').execute({}, pool)
        assert.ok(kpiRes.org?.currency)
        assert.equal(kpiRes.credit.credit_limit, 60000)

        const dispList = await d1Tools.find(t => t.name === 'get_my_dispatches').execute({}, pool)
        assert.ok(dispList.rows.some(r => r.lr_number === `LR-AG-${nonce}`))

        const ownInv = await d1Tools.find(t => t.name === 'get_my_invoice_detail').execute({ invoice_id: invoiceId }, pool)
        assert.equal(ownInv.invoice.invoice_id, invoiceId)

        const otherInv = await d2Tools.find(t => t.name === 'get_my_invoice_detail').execute({ invoice_id: invoiceId }, pool)
        assert.ok(otherInv.error, 'Dealer 2 must not access Dealer 1 invoice')

        // Tiered Bale pricing (qty = 50 -> bale_price = 270)
        const dqRes = await d1Tools.find(t => t.name === 'create_dealer_quotation').execute({
            customer_name: `AgCustD_${nonce}`,
            contact_phone: '9800112244',
            items: [{ product_id: productId, quantity: 50 }]
        }, pool)
        assert.equal(dqRes.success, true)
        dealerQuotationId = dqRes.quotation_id
        assert.equal(dqRes.subtotal, 50 * 270)
    })
})
