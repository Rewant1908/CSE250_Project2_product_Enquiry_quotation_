// backend/tests/adoptionTools.test.js
// Yard/metre correctness, opening-data import, module switches, Tally export, floor screens.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import app from '../server.js';
import pool from '../db.js';
import config from '../config.js';
import { up as repairYards } from '../migrations/016_yard_rolls_to_metres.js';
import { createInvoiceForSource } from '../services/orderToCashService.js';

describe('Adoption tools', () => {
    const nonce = Date.now();
    const orgs = [];
    let server, base, orgId, owner, staff, dealer, outsider, staffId;

    const api = async (method, path, token, body) => {
        const res = await fetch(`${base}/api${path}`, {
            method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: body ? JSON.stringify(body) : undefined,
        });
        const raw = await res.text();
        return { status: res.status, data: raw.startsWith('{') ? JSON.parse(raw) : raw, type: res.headers.get('content-type') };
    };
    const ok = async (...args) => {
        const r = await api(...args);
        assert.ok(r.status < 300, `${args[0]} ${args[1]} → ${r.status} ${JSON.stringify(r.data)}`);
        return r.data;
    };
    const one = async (sql, params) => (await pool.query(sql, params))[0];
    const sign = (role, org, user_id = null) => jwt.sign({ user_id, username: `at_${role}`, role, org_id: org }, config.auth.jwtSecret, { expiresIn: '1h' });

    let seq = 0;
    /** A released weaving order in the given unit, with yarn issued so rolls carry a cost. */
    const weave = async (unit) => {
        const tag = `${nonce}${++seq}`;
        const { spec } = await ok('POST', '/weaving/yarn-specs', owner, { spec_code: `S${tag}`, yarn_name: 'Y', yarn_count: '30s' });
        const { lot } = await ok('POST', '/weaving/yarn-lots', owner, { yarn_spec_id: spec.yarn_spec_id, lot_code: `L${tag}`, received_qty: 500, unit_cost: 100 });
        const { construction } = await ok('POST', '/weaving/constructions', owner, {
            construction_code: `C${tag}`, construction_name: 'Test', warp_yarn_spec_id: spec.yarn_spec_id, weft_yarn_spec_id: spec.yarn_spec_id,
            target_width_inches: 60, output_unit: unit,
        });
        const { loom } = await ok('POST', '/weaving/looms', owner, { loom_code: `M${tag}`, loom_name: 'Loom' });
        const { order } = await ok('POST', '/weaving/orders', owner, { construction_id: construction.construction_id, planned_qty: 1000, target_selling_price: 91.44, loom_id: loom.loom_id });
        await ok('POST', `/weaving/orders/${order.production_order_id}/transition`, owner, { target_status: 'released' });
        await ok('POST', '/weaving/yarn/issue', owner, { yarn_lot_id: lot.yarn_lot_id, production_order_id: order.production_order_id, quantity: 50 });
        return order;
    };
    const roll = async (order, length, extra = {}) => (await ok('POST', '/weaving/rolls', staff, { production_order_id: order.production_order_id, measured_length: length, ...extra })).roll;
    const accept = (r, extra = {}) => ok('POST', `/weaving/rolls/${r.roll_id}/inspect`, staff, { disposition: 'accepted', inspector_name: 'T', ...extra });
    const stockOf = (r) => one('SELECT t.* FROM thans t JOIN weaving_grey_rolls g ON g.than_id = t.than_id WHERE g.roll_id = ?', [r.roll_id]);

    before(async () => {
        await new Promise((r) => { server = app.listen(0, r); });
        base = `http://127.0.0.1:${server.address().port}`;
        for (const t of ['a', 'b']) {
            const r = await pool.query('INSERT INTO organizations (name, slug, currency, tax_rate, is_active) VALUES (?, ?, "INR", 5, 1)', [`AT ${t}`, `at-${t}-${nonce}`]);
            orgs.push(Number(r.insertId));
        }
        [orgId] = orgs;
        staffId = Number((await pool.query('INSERT INTO users (username, password, email, role, organization_id) VALUES (?, "x", ?, "user", ?)', [`at${nonce}`, `at${nonce}@t.local`, orgId])).insertId);
        await pool.query('INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, "staff")', [orgId, staffId]);
        owner = sign('owner', orgId);
        staff = sign('staff', orgId, staffId);
        dealer = sign('dealer', orgId);
        outsider = sign('owner', orgs[1]);
    });

    after(async () => {
        for (const t of ['import_batches', 'process_cost_entries', 'process_lot_outputs', 'process_receipts', 'process_lot_inputs', 'process_lots',
            'credit_notes', 'payments', 'invoices', 'weaving_roll_inspections', 'inventory_movements', 'yarn_movements', 'weaving_grey_rolls', 'thans',
            'weaving_shift_entries', 'weaving_beams', 'weaving_production_orders', 'weaving_looms', 'fabric_constructions', 'yarn_lots', 'yarn_specs',
            'retailers', 'suppliers', 'app_settings', 'audit_logs', 'organization_members', 'users']) {
            await pool.query(`DELETE FROM ${t} WHERE organization_id IN (?, ?)`, orgs);
        }
        await pool.query('DELETE FROM organizations WHERE organization_id IN (?, ?)', orgs);
        server.close();
    });

    describe('yards', () => {
        it('stocks a 100 yard roll as 91.44 m with cost and price per metre', async () => {
            const order = await weave('yard');
            const r = await roll(order, 100);
            await accept(r);
            const t = await stockOf(r);
            assert.equal(Number(t.meter_length), 91.44);
            assert.equal(Number(t.remaining_stock), 91.44);
            assert.equal(Number(t.selling_price), 100);
            // 50 kg × 100 = 5000 over 100 yd = 50/yd = 54.68/m. Total value is the same either way.
            assert.equal(Number(t.cost_per_meter), 54.68);
            const { reconciliation: rec = null, ...rest } = await ok('GET', `/weaving/orders/${order.production_order_id}/reconciliation`, owner);
            assert.equal((rec || rest).output_reconciliation.warehouse_thans.remaining_qty, 100);

            await pool.query('UPDATE thans SET remaining_stock = 81.44 WHERE than_id = ?', [t.than_id]); // 10 m sold
            await accept(r, { measured_qty: 90 });
            const again = await stockOf(r);
            assert.equal(Number(again.meter_length), 82.3);
            assert.equal(Number(again.remaining_stock), 72.3);
        });

        it('leaves metre orders exactly as they were', async () => {
            const r = await roll(await weave('meter'), 100);
            await accept(r);
            const t = await stockOf(r);
            assert.deepEqual([t.meter_length, t.cost_per_meter, t.selling_price].map(Number), [100, 50, 91.44]);
        });

        it('repairs old yard rolls once, keeping metres already sold and hand-set prices', async () => {
            const order = await weave('yard');
            const [a, b] = [await roll(order, 100), await roll(order, 50)];
            await accept(a); await accept(b);
            const [ta, tb] = [await stockOf(a), await stockOf(b)];
            await pool.query('UPDATE thans SET meter_length = 100, remaining_stock = 80, cost_per_meter = 45.72, selling_price = 91.44 WHERE than_id = ?', [ta.than_id]);
            await pool.query('UPDATE thans SET meter_length = 50, remaining_stock = 0, status = "sold_out", cost_per_meter = 45.72, selling_price = 130 WHERE than_id = ?', [tb.than_id]);
            const conn = await pool.getConnection();
            await repairYards(conn, { log: () => {} });
            const [fa, fb] = [await stockOf(a), await stockOf(b)];
            assert.deepEqual([fa.meter_length, fa.remaining_stock, fa.cost_per_meter, fa.selling_price].map(Number), [91.44, 71.44, 50, 100]);
            assert.deepEqual([fb.meter_length, fb.remaining_stock, fb.selling_price].map(Number), [45.72, 0, 130]);
            await repairYards(conn, { log: () => {} });
            conn.release();
            assert.equal(Number((await stockOf(a)).remaining_stock), 71.44);
        });

        it('does not add yards to metres on the overview', async () => {
            const before = (await ok('GET', '/weaving/overview', owner)).wip.planned_qty;
            await weave('yard');
            assert.equal(Math.round(((await ok('GET', '/weaving/overview', owner)).wip.planned_qty - before) * 100) / 100, 914.4);
        });
    });

    describe('import', () => {
        const HEAD = ['Roll No', 'Quality', 'Qty', 'Unit', 'Cost rate', 'Selling rate', 'Remarks'];
        const imp = (type, header, rows, commit = true, token = owner) => api('POST', '/setup/imports', token, { type, header, rows, commit, file_name: 'a.xlsx' });
        const count = async (table) => Number((await one(`SELECT COUNT(*) AS n FROM ${table} WHERE organization_id = ?`, [orgId])).n);

        it('checks without saving, then saves rolls in metres with a movement', async () => {
            const n0 = await count('thans');
            const rows = [[101, 'Poplin', '1,000.50', 'Mtrs', 50, 70, 'x'], ['Y-1', 'Poplin', 100, 'yds', 45.72, 91.44, null], [null, null, null, null, null, null, null]];
            const dry = await imp('rolls', HEAD, rows, false);
            assert.equal(dry.data.committed, false);
            assert.deepEqual(dry.data.ignored_columns, ['Remarks']);
            assert.equal(dry.data.totals['Total metres'], 1091.94);
            assert.equal(await count('thans'), n0);

            const saved = await imp('rolls', HEAD, rows);
            assert.equal(saved.data.committed, true, JSON.stringify(saved.data));
            assert.equal(await count('thans'), n0 + 2);
            const y = await one('SELECT * FROM thans WHERE organization_id = ? AND than_code = "Y-1"', [orgId]);
            assert.deepEqual([y.meter_length, y.cost_per_meter, y.selling_price].map(Number), [91.44, 50, 100]);
            assert.equal(y.stock_source, 'opening_stock');
            assert.equal(Number((await one('SELECT quantity FROM inventory_movements WHERE than_id = ?', [y.than_id])).quantity), 91.44);

            const twice = await imp('rolls', HEAD, rows);
            assert.equal(twice.data.committed, false);
            assert.equal(twice.data.error_count, 2);
        });

        it('reports every bad row by spreadsheet row number and saves nothing', async () => {
            const n0 = await count('thans');
            const { data } = await imp('rolls', HEAD, [
                ['OK-1', 'Poplin', 10, 'm', 1, 2],
                ['OK-1', 'Poplin', 10, 'm', 1, 2],
                ['B-1', '', 10, 'm', 1, 2],
                ['B-2', 'Poplin', '12m', 'm', 1, 2],
                ['B-3', 'Poplin', -5, 'm', 1, 2],
                ['B-4', 'Poplin', 10, 'feet', 1, 2],
                ['B-5', 'Poplin', 10, 'm', 1, '1.200,50'],
            ]);
            assert.equal(data.committed, false);
            assert.deepEqual(data.errors.map((e) => e.row), [3, 4, 5, 6, 7, 8]);
            assert.equal(await count('thans'), n0);
            const noCol = await imp('rolls', ['Roll no', 'Fabric'], [['a', 'b']]);
            assert.match(noCol.data.errors[0].message, /Length, Unit, Cost rate, Selling rate/);
        });

        it('imports customers with balances, suppliers and yarn, and only for owners', async () => {
            const cust = await imp('customers', ['Party Name', 'Opening Balance', 'Mobile'], [[`Shree & Sons ${nonce}`, '1,25,000', 9800000000]]);
            assert.equal(cust.data.committed, true, JSON.stringify(cust.data));
            const r = await one('SELECT * FROM retailers WHERE organization_id = ?', [orgId]);
            assert.equal(Number(r.outstanding_balance), 125000);
            assert.equal(r.phone, '9800000000');
            assert.equal((await imp('suppliers', ['Name'], [[`Mill ${nonce}`]])).data.committed, true);
            const yarnHead = ['Lot', 'Yarn code', 'Yarn', 'Count', 'Qty', 'Unit', 'Rate'];
            const yarn = await imp('yarn', yarnHead, [['Z1', 'NEW30', 'Cotton', '30s', 100.125, 'kgs', 200], ['Z2', 'new30', 'Cotton', '30s', 50, 'kg', 210]]);
            assert.equal(yarn.data.committed, true, JSON.stringify(yarn.data));
            assert.equal(Number((await one('SELECT COUNT(DISTINCT yarn_spec_id) AS n FROM yarn_lots WHERE organization_id = ? AND lot_code IN ("Z1","Z2")', [orgId])).n), 1);
            assert.match((await imp('yarn', yarnHead, [['Z3', 'NEW30', 'Cotton', '30s', 5, 'bag', 1]])).data.errors[0].message, /measured in kg/);
            assert.equal((await imp('customers', ['Name'], [['X']], true, staff)).status, 403);
            assert.equal(await count('import_batches'), 4);
        });

        it('lets only one of two identical simultaneous imports through', async () => {
            const res = await Promise.all([1, 2].map(() => imp('customers', ['Name'], [[`Race ${nonce}`]])));
            assert.deepEqual(res.map((r) => r.data.committed).sort(), [false, true]);
        });
    });

    describe('modules', () => {
        it('stops new work when off, refuses while work is open, and is owner only', async () => {
            const than = Number((await pool.query(
                `INSERT INTO thans (organization_id, than_code, fabric_type, meter_length, remaining_stock, cost_per_meter, selling_price) VALUES (?, ?, 'P', 100, 100, 10, 20)`,
                [orgId, `MOD-${nonce}`])).insertId);
            const issue = () => api('POST', '/processing/lots', staff, { process_type: 'washing', target_selling_price: 30, inputs: [{ than_id: than, meters: 10 }] });
            const set = (is_on, token = owner) => api('PUT', '/setup/modules/washing', token, { is_on });
            assert.equal((await set(false, staff)).status, 403);
            assert.equal((await set(false)).status, 200);
            assert.equal((await issue()).data.code, 'MODULE_OFF');
            const tile = (await ok('GET', '/processing/summary', staff)).processes.find((p) => p.code === 'washing');
            assert.equal(tile.is_on, false);
            assert.ok((await ok('GET', '/setup/modules', outsider)).modules.every((m) => m.is_on), 'other tenants unaffected');
            await set(true);
            assert.equal((await issue()).status, 201);
            assert.equal((await set(false)).data.code, 'MODULE_HAS_OPEN_WORK');
            assert.equal((await api('PUT', '/setup/modules/weaving', owner, { is_on: false })).data.code, 'MODULE_HAS_OPEN_WORK');
        });
    });

    describe('tally', () => {
        const range = 'from=2026-04-01&to=2026-04-30';
        const vouchers = (body) => [...body.matchAll(/<VOUCHER [\s\S]*?<\/VOUCHER>/g)].map((m) => m[0]);
        const lines = (v) => [...v.matchAll(/<LEDGERNAME>(.*?)<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>(.*?)<[\s\S]*?<AMOUNT>(.*?)<\/AMOUNT>/g)].map((m) => [m[1], m[2], Number(m[3])]);

        it('exports balanced, escaped vouchers with the right signs', async () => {
            const customer = await one('SELECT retailer_id FROM retailers WHERE organization_id = ? AND shop_name LIKE "Shree%"', [orgId]);
            await pool.query('UPDATE retailers SET gst_vat_number = "27ABCDE1234F1Z5" WHERE retailer_id = ?', [customer.retailer_id]);
            const conn = await pool.getConnection();
            const { invoice } = await createInvoiceForSource(conn, orgId, {
                retailerId: customer.retailer_id, subtotal: 1000.1, taxRate: 5, invoiceDate: '2026-04-10', initialPaid: 500, paymentMode: 'upi',
            });
            await createInvoiceForSource(conn, orgId, { subtotal: 100, taxRate: 5, invoiceDate: '2026-04-11' });
            conn.release();
            await pool.query(
                `INSERT INTO credit_notes (organization_id, credit_note_number, invoice_id, retailer_id, subtotal_amount, tax_rate, tax_amount, total_amount, reason, credit_date)
                 VALUES (?, 'CN-1', ?, ?, 100, 5, 5, 105, 'Short <2m>', '2026-04-12')`, [orgId, invoice.invoice_id, customer.retailer_id]);

            const preview = await ok('GET', `/setup/tally/preview?${range}`, owner);
            assert.deepEqual([preview.sales.count, preview.receipts.count, preview.credit_notes.count], [2, 1, 1]);
            assert.equal(preview.sales.amount, 1155.11);

            const { data: body, type } = await api('GET', `/setup/tally/vouchers.xml?${range}`, owner);
            assert.match(type, /application\/xml/);
            const all = vouchers(body);
            assert.equal(all.length, 4);
            for (const v of all) {
                const ls = lines(v);
                assert.equal(Math.round(ls.reduce((s, l) => s + l[2] * 100, 0)), 0, v);
                for (const [, deemed, amount] of ls) assert.equal(deemed, amount < 0 ? 'Yes' : 'No');
            }
            assert.deepEqual(lines(all[0]).map((l) => [l[0], l[2]]), [[`Shree &amp; Sons ${nonce}`, -1050.11], ['Sales', 1000.1], ['Output VAT', 50.01]]);
            assert.match(all[0], /<DATE>20260410<\/DATE>/);
            assert.deepEqual(lines(all[2]).map((l) => [l[0], l[2]]), [[`Shree &amp; Sons ${nonce}`, 500], ['Bank', -500]]);
            assert.match(all[3], /Short &lt;2m&gt;/);
            const { data: masters } = await api('GET', `/setup/tally/ledgers.xml?${range}`, owner);
            assert.match(masters, /Walk-in Customer/);
            assert.match(masters, /Sundry Debtors/);
        });

        it('splits GST by state', async () => {
            assert.equal((await api('PUT', '/setup/tally/settings', owner, { tax_mode: 'gst' })).status, 400);
            await ok('PUT', '/setup/tally/settings', owner, { tax_mode: 'gst', home_state: '24' });
            const inter = vouchers((await api('GET', `/setup/tally/vouchers.xml?${range}`, owner)).data);
            assert.deepEqual(lines(inter[0]).slice(2).map((l) => [l[0], l[2]]), [['Output IGST', 50.01]]);
            assert.deepEqual(lines(inter[1]).slice(2).map((l) => [l[0], l[2]]), [['Output CGST', 2.5], ['Output SGST', 2.5]]);
            await ok('PUT', '/setup/tally/settings', owner, { home_state: '27' });
            const local = vouchers((await api('GET', `/setup/tally/vouchers.xml?${range}`, owner)).data);
            assert.deepEqual(lines(local[0]).slice(2).map((l) => l[2]), [25, 25.01]);
        });

        it('keeps other tenants, dealers and empty periods out', async () => {
            assert.equal((await api('GET', `/setup/tally/vouchers.xml?${range}`, outsider)).status, 404);
            assert.equal((await api('GET', `/setup/tally/vouchers.xml?${range}`, dealer)).status, 403);
            assert.equal((await api('GET', '/setup/tally/preview?from=2026-05-01&to=2026-04-01', owner)).status, 400);
        });
    });

    describe('floor', () => {
        it('scans rolls and lots, moves racks, and retries without doubling a roll', async () => {
            const order = await weave('yard');
            const key = `tap-${nonce}`;
            const first = await roll(order, 20, { idempotency_key: key });
            const again = await roll(order, 20, { idempotency_key: key });
            assert.equal(again.roll_id, first.roll_id);

            const scan = (code, token = staff) => api('GET', `/floor/scan?code=${encodeURIComponent(code)}`, token);
            const grey = (await scan(first.roll_code)).data.found;
            assert.deepEqual([grey.than_id, grey.unit, grey.quality, grey.inspect.kind], [null, 'yard', 'uninspected', 'grey']);
            await accept(first);
            const stock = (await scan(first.roll_code)).data.found;
            assert.deepEqual([stock.unit, stock.length, stock.stock_status], ['meter', 18.29, 'available']);
            assert.equal('cost_per_meter' in stock, false);

            assert.equal((await ok('POST', '/floor/move', staff, { than_id: stock.than_id, to_location: 'Rack 9' })).location, 'Rack 9');
            assert.equal((await scan(first.roll_code)).data.found.location, 'Rack 9');
            assert.equal((await scan(first.roll_code, outsider)).status, 404);
            assert.equal((await api('POST', '/floor/move', outsider, { than_id: stock.than_id, to_location: 'X' })).status, 404);
            assert.equal((await scan(first.roll_code, dealer)).status, 403);
            assert.equal((await scan('nope')).data.code, 'CODE_NOT_FOUND');
        });

        it('shows each person only the jobs they were given', async () => {
            assert.equal((await ok('GET', '/floor/me', staff)).jobs.length, 5);
            const { staff: [person] } = await ok('GET', '/setup/staff-jobs', owner);
            await ok('PUT', `/setup/staff-jobs/${person.member_id}`, owner, { jobs: ['store', 'check'] });
            assert.deepEqual((await ok('GET', '/floor/me', staff)).jobs, ['check', 'store']);
            assert.equal((await api('PUT', `/setup/staff-jobs/${person.member_id}`, outsider, { jobs: ['store'] })).status, 404);
            assert.equal((await api('PUT', `/setup/staff-jobs/${person.member_id}`, owner, { jobs: ['boss'] })).status, 400);
        });
    });
});
