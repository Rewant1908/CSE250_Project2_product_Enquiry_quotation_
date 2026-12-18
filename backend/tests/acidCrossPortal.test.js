// backend/tests/acidCrossPortal.test.js
// Verifies ACID Atomicity, Consistency, Isolation, and Durability across:
//   - Database triggers (013_acid_constraints)
//   - Concurrent Dealer Quotation Acceptance vs Admin Direct Sale
//   - Concurrent Double-Sale Race Conditions
//   - Quotation Lifecycle Immutability & Idempotency
//   - Pre-Tax Subtotal Consistency between Dealer AI & Admin Tax Invoices
//   - Post-Commit Cache Invalidation across Dealer & Admin reads

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import app from '../server.js';
import pool from '../db.js';
import config from '../config.js';
import { runWithTenant } from '../tenantContext.js';
import { buildDealerTools } from '../agents/tools/dealerTools.js';

describe('ACID & Cross-Portal Consistency (Dealer <-> Admin <-> DB)', () => {
    let server;
    let baseUrl;
    const nonce = Date.now();
    const orgId = 1;

    let adminId;
    let dealerId;
    let tokenAdmin;
    let tokenDealer;

    let productId;
    let thanRaceId;
    let thanDoubleId;
    let thanSplitId;
    let createdQuoteIds = [];
    let createdCustIds = [];

    async function api(method, path, token, body) {
        const res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        return { status: res.status, data };
    }

    before(async () => {
        await new Promise((resolve) => {
            server = app.listen(0, () => {
                const { port } = server.address();
                baseUrl = `http://127.0.0.1:${port}`;
                resolve();
            });
        });

        const aRes = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'admin', ?)`,
            [`acid_admin_${nonce}`, `acid_admin_${nonce}@test.local`, orgId]
        );
        adminId = Number(aRes.insertId);
        await pool.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'admin')`, [orgId, adminId]);

        const dRes = await pool.query(
            `INSERT INTO users (username, password, email, role, organization_id)
             VALUES (?, 'test_hash', ?, 'user', ?)`,
            [`acid_dealer_${nonce}`, `acid_dealer_${nonce}@test.local`, orgId]
        );
        dealerId = Number(dRes.insertId);
        await pool.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'dealer')`, [orgId, dealerId]);

        tokenAdmin = jwt.sign({ user_id: adminId, username: `acid_admin_${nonce}`, role: 'admin', org_id: orgId }, config.auth.jwtSecret, { expiresIn: '2h' });
        tokenDealer = jwt.sign({ user_id: dealerId, username: `acid_dealer_${nonce}`, role: 'dealer', org_id: orgId }, config.auth.jwtSecret, { expiresIn: '2h' });

        const pRes = await pool.query(
            `INSERT INTO products (organization_id, product_name, category, base_price)
             VALUES (?, ?, 'Cotton', 100.00)`,
            [orgId, `ACID Fabric ${nonce}`]
        );
        productId = Number(pRes.insertId);

        const insThan = async (code, qty) => {
            const r = await pool.query(
                `INSERT INTO thans
                    (organization_id, than_code, product_id, fabric_type, color, meter_length, remaining_stock, cost_per_meter, selling_price, status, warehouse_location)
                 VALUES (?, ?, ?, 'Cambric', 'White', ?, ?, 80.00, 120.00, 'available', 'RACK-ACID')`,
                [orgId, code, productId, qty, qty]
            );
            return Number(r.insertId);
        };

        thanRaceId = await insThan(`TH-RACE-${nonce}`, 20);
        thanDoubleId = await insThan(`TH-DBL-${nonce}`, 10);
        thanSplitId = await insThan(`TH-SPL-${nonce}`, 12);
    });

    after(async () => {
        try {
            const tidList = [thanRaceId, thanDoubleId, thanSplitId].filter(Boolean);
            for (const qid of createdQuoteIds) {
                const orders = await pool.query('SELECT order_id FROM orders WHERE quotation_id = ?', [qid]);
                for (const o of orders) {
                    const invs = await pool.query('SELECT invoice_id FROM invoices WHERE order_id = ?', [o.order_id]);
                    for (const inv of invs) {
                        await pool.query('DELETE FROM payments WHERE invoice_id = ?', [inv.invoice_id]).catch(() => {});
                        await pool.query('DELETE FROM invoices WHERE invoice_id = ?', [inv.invoice_id]).catch(() => {});
                    }
                    await pool.query('DELETE FROM dispatches WHERE order_id = ?', [o.order_id]).catch(() => {});
                    await pool.query('DELETE FROM orders WHERE order_id = ?', [o.order_id]).catch(() => {});
                }
                await pool.query('DELETE FROM transactions WHERE quotation_id = ?', [qid]).catch(() => {});
                await pool.query('DELETE FROM inventory_movements WHERE reference_type = ? AND reference_id = ?', ['quotation', qid]).catch(() => {});
                await pool.query('DELETE FROM quotation_items WHERE quotation_id = ?', [qid]).catch(() => {});
                await pool.query('DELETE FROM quotations WHERE quotation_id = ?', [qid]).catch(() => {});
            }
            for (const tid of tidList) {
                const txs = await pool.query('SELECT transaction_id FROM transactions WHERE than_id = ?', [tid]);
                for (const tx of txs) {
                    await pool.query('DELETE FROM invoices WHERE transaction_id = ?', [tx.transaction_id]).catch(() => {});
                }
                await pool.query('DELETE FROM transactions WHERE than_id = ?', [tid]).catch(() => {});
                await pool.query('DELETE FROM inventory_movements WHERE than_id = ?', [tid]).catch(() => {});
                await pool.query('DELETE FROM thans WHERE than_id = ?', [tid]).catch(() => {});
            }
            for (const cid of createdCustIds) {
                await pool.query('DELETE FROM customers WHERE customer_id = ?', [cid]).catch(() => {});
            }
            if (productId) await pool.query('DELETE FROM products WHERE product_id = ?', [productId]).catch(() => {});
            for (const uid of [adminId, dealerId]) {
                if (uid) {
                    await pool.query('DELETE FROM audit_logs WHERE user_id = ?', [uid]).catch(() => {});
                    await pool.query('DELETE FROM organization_members WHERE user_id = ?', [uid]).catch(() => {});
                    await pool.query('DELETE FROM users WHERE user_id = ?', [uid]).catch(() => {});
                }
            }
        } finally {
            if (server) await new Promise((r) => server.close(r));
        }
    });

    it('1. Prevents overselling when Dealer Quote Acceptance and Admin Direct Sale race concurrently', async () => {
        const qRes = await api('POST', '/api/quotations', tokenDealer, {
            customer_name: `AcidRaceCust ${nonce}`,
            items: [{ than_id: thanRaceId, product_id: productId, quantity: 15, unit_price_at_time: 120 }],
        });
        assert.equal(qRes.status, 201);
        const qid = qRes.data.quotation_id;
        createdQuoteIds.push(qid);
        const [c] = await pool.query('SELECT customer_id FROM quotations WHERE quotation_id = ?', [qid]);
        if (c) createdCustIds.push(c.customer_id);

        const [saleRes, acceptRes] = await Promise.all([
            api('POST', '/api/transactions', tokenAdmin, {
                than_id: thanRaceId,
                quantity: 15,
                price: 120,
                generate_invoice: false,
            }),
            api('PATCH', `/api/quotations/${qid}/status`, tokenAdmin, {
                status: 'accepted',
            }),
        ]);

        const okCount = [saleRes.status < 300, acceptRes.status < 300].filter(Boolean).length;
        assert.equal(okCount, 1, `Exactly one concurrent contender must win; got sale=${saleRes.status}, accept=${acceptRes.status}`);

        const [thanRow] = await pool.query('SELECT remaining_stock, status FROM thans WHERE than_id = ?', [thanRaceId]);
        assert.equal(Number(thanRow.remaining_stock), 5, 'Remaining stock must be exact 20 - 15 = 5m (no clamping or negative stock)');
        assert.equal(thanRow.status, 'available');

        const txs = await pool.query('SELECT quantity FROM transactions WHERE than_id = ?', [thanRaceId]);
        assert.equal(txs.length, 1);
        assert.equal(Number(txs[0].quantity), 15);

        if (acceptRes.status >= 400) {
            const [qRow] = await pool.query('SELECT status FROM quotations WHERE quotation_id = ?', [qid]);
            assert.equal(qRow.status, 'draft');
            const ords = await pool.query('SELECT order_id FROM orders WHERE quotation_id = ?', [qid]);
            assert.equal(ords.length, 0, 'Failed acceptance must leave zero orphaned orders');
        }
    });

    it('2. Serializes concurrent Admin double-sales and sets status to sold_out atomically when balance hits zero', async () => {
        const [r1, r2] = await Promise.all([
            api('POST', '/api/transactions', tokenAdmin, {
                than_id: thanDoubleId,
                quantity: 10,
                price: 120,
                generate_invoice: false,
            }),
            api('POST', '/api/transactions', tokenAdmin, {
                than_id: thanDoubleId,
                quantity: 10,
                price: 120,
                generate_invoice: false,
            }),
        ]);

        const statuses = [r1.status, r2.status].sort((a, b) => a - b);
        assert.equal(statuses[0], 201);
        assert.ok([400, 409].includes(statuses[1]), `Second sale should fail 400/409, got ${statuses[1]}`);

        const [thanRow] = await pool.query('SELECT remaining_stock, status FROM thans WHERE than_id = ?', [thanDoubleId]);
        assert.equal(Number(thanRow.remaining_stock), 0);
        assert.equal(thanRow.status, 'sold_out');

        // Cached search endpoint must immediately stop returning the sold-out roll
        const searchRes = await api('GET', `/api/inventory/search?q=TH-DBL-${nonce}`, tokenDealer);
        assert.equal(searchRes.status, 200);
        assert.equal(searchRes.data.length, 0);
    });

    it('3. Blocks split-line overselling on quotation creation and enforces DB trigger & idempotent acceptance', async () => {
        // Requesting two lines of 7m each (total 14m > 12m available) must fail 409
        const overSplit = await api('POST', '/api/quotations', tokenDealer, {
            customer_name: `AcidSplitCust ${nonce}`,
            items: [
                { than_id: thanSplitId, product_id: productId, quantity: 7, unit_price_at_time: 120 },
                { than_id: thanSplitId, product_id: productId, quantity: 7, unit_price_at_time: 120 },
            ],
        });
        assert.equal(overSplit.status, 409);

        // Valid quote for 12m
        const okQuote = await api('POST', '/api/quotations', tokenDealer, {
            customer_name: `AcidSplitCust ${nonce}`,
            items: [{ than_id: thanSplitId, product_id: productId, quantity: 12, unit_price_at_time: 120 }],
        });
        assert.equal(okQuote.status, 201);
        const qid = okQuote.data.quotation_id;
        createdQuoteIds.push(qid);
        const [c] = await pool.query('SELECT customer_id FROM quotations WHERE quotation_id = ?', [qid]);
        if (c) createdCustIds.push(c.customer_id);

        // First accept -> 200 + order created + sold_out
        const acc1 = await api('PATCH', `/api/quotations/${qid}/status`, tokenAdmin, { status: 'accepted' });
        assert.equal(acc1.status, 200);
        assert.ok(acc1.data.order?.order_id);

        // Second accept -> idempotent replay (200), does not throw or double-deduct
        const acc2 = await api('PATCH', `/api/quotations/${qid}/status`, tokenAdmin, { status: 'accepted' });
        assert.equal(acc2.status, 200);
        assert.equal(acc2.data.idempotent, true);
        assert.equal(acc2.data.order?.order_id, acc1.data.order?.order_id);

        // Attempting to revert an accepted quotation -> 409 (both API & DB trigger block it)
        const revert = await api('PATCH', `/api/quotations/${qid}/status`, tokenAdmin, { status: 'declined' });
        assert.equal(revert.status, 409);
        await assert.rejects(
            () => pool.query(`UPDATE quotations SET status = 'draft' WHERE quotation_id = ?`, [qid]),
            /Accepted quotation cannot revert/
        );
    });

    it('4. Keeps Dealer AI quotation pre-tax subtotal aligned with Admin Tax Invoice without double-taxing', async () => {
        const dealerTools = buildDealerTools(dealerId, orgId);
        const createQTool = dealerTools.find((t) => t.name === 'create_dealer_quotation');
        const res = await runWithTenant({ orgId, userId: dealerId, role: 'dealer' }, () =>
            createQTool.execute({
                customer_name: `AcidTaxCust ${nonce}`,
                items: [{ product_id: productId, quantity: 10 }],
            }, pool)
        );
        assert.equal(res.success, true);
        assert.equal(res.subtotal, 1000);
        assert.equal(res.total_amount, 1000, 'quotations.total_amount must store pre-tax subtotal consistently with /api/quotations');
        createdQuoteIds.push(res.quotation_id);
        const [c] = await pool.query('SELECT customer_id FROM quotations WHERE quotation_id = ?', [res.quotation_id]);
        if (c) createdCustIds.push(c.customer_id);

        // Accept and generate Tax Invoice at 10% -> must total 1100, NOT 1100 * 1.1
        const acc = await api('PATCH', `/api/quotations/${res.quotation_id}/status`, tokenAdmin, { status: 'accepted' });
        assert.equal(acc.status, 200);

        const inv = await api('POST', '/api/invoices', tokenAdmin, {
            quotation_id: res.quotation_id,
            tax_rate: 10,
        });
        assert.equal(inv.status, 201);
        assert.equal(Number(inv.data.invoice.subtotal_amount), 1000);
        assert.equal(Number(inv.data.invoice.tax_amount), 100);
        assert.equal(Number(inv.data.invoice.total_amount), 1100);
    });
});
