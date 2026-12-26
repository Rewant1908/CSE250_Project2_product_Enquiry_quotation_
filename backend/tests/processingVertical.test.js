// backend/tests/processingVertical.test.js
// Fabric processing lots: stock safety, partial receipts, costing, loss approval, job work, isolation.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import app from '../server.js';
import pool from '../db.js';
import config from '../config.js';
import { up as repairBeams } from '../migrations/014_repair_beam_consumption.js';
import { up as processingUp } from '../migrations/015_processing_vertical.js';
import * as masters from '../services/weaving/weavingMasterService.js';
import { createBeam } from '../services/weaving/weavingProductionService.js';
import { issueYarn, returnYarn } from '../services/weaving/weavingStockService.js';

describe('Fabric Processing Vertical', () => {
    const nonce = Date.now();
    const orgs = [];
    let server, baseUrl, orgId, owner, staff, dealer, outsider, workerId;

    const api = async (method, path, token, body) => {
        const res = await fetch(`${baseUrl}/api/processing${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, data: await res.json() };
    };
    const token = (role, org) => jwt.sign({ user_id: null, username: `pv_${role}`, role, org_id: org }, config.auth.jwtSecret, { expiresIn: '1h' });
    const mkOrg = async (tag) => {
        const r = await pool.query('INSERT INTO organizations (name, slug, currency, tax_rate, is_active) VALUES (?, ?, "INR", 5, 1)', [`PV ${tag} ${nonce}`, `pv-${tag}-${nonce}`]);
        orgs.push(Number(r.insertId));
        return Number(r.insertId);
    };
    let rollSeq = 0;
    const mkRoll = async (meters, cost = 50, over = {}) => {
        const code = `PV-${nonce}-${++rollSeq}`;
        const r = await pool.query(
            `INSERT INTO thans (organization_id, than_code, fabric_type, color, meter_length, remaining_stock, cost_per_meter, selling_price, warehouse_location, status)
             VALUES (?, ?, ?, 'Grey', ?, ?, ?, 80, 'GREY_STORE', ?)`,
            [orgId, code, over.fabric || 'Poplin', meters, meters, cost, over.status || 'available']
        );
        return Number(r.insertId);
    };
    const than = async (id) => (await pool.query('SELECT * FROM thans WHERE than_id = ?', [id]))[0];
    const dye = (inputs, extra = {}) => ({ process_type: 'dyeing', target_color: 'Navy', target_selling_price: 120, expected_loss_pct: 5, inputs, ...extra });

    before(async () => {
        await new Promise((resolve) => { server = app.listen(0, resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        orgId = await mkOrg('a');
        const otherOrg = await mkOrg('b');
        [owner, staff, dealer] = ['owner', 'staff', 'dealer'].map((r) => token(r, orgId));
        outsider = token('owner', otherOrg);
        workerId = Number((await pool.query('INSERT INTO suppliers (organization_id, supplier_name) VALUES (?, ?)', [orgId, `Dye House ${nonce}`])).insertId);
    });

    after(async () => {
        for (const t of ['process_cost_entries', 'process_lot_outputs', 'process_receipts', 'process_lot_inputs', 'process_lots',
            'inventory_movements', 'thans', 'yarn_movements', 'weaving_beams', 'yarn_lots', 'yarn_specs', 'suppliers', 'audit_logs']) {
            await pool.query(`DELETE FROM ${t} WHERE organization_id IN (?, ?)`, orgs);
        }
        await pool.query('DELETE FROM organizations WHERE organization_id IN (?, ?)', orgs);
        server.close();
    });

    it('lists every process, marks unbuilt ones, and has an idempotent migration', async () => {
        await processingUp(pool, { log: () => {} });
        const { data } = await api('GET', '/summary', staff);
        const engine = Object.fromEntries(data.processes.map((p) => [p.code, p.engine]));
        assert.equal(engine.weaving, 'weaving');
        assert.equal(engine.dyeing, 'lot');
        assert.equal(engine.spinning, null);
        const roll = await mkRoll(10);
        assert.equal((await api('POST', '/lots', owner, { process_type: 'spinning', inputs: [{ than_id: roll, meters: 1 }] })).status, 400);
    });

    it('issues with a transfer movement, replays safely, and never touches sales velocity', async () => {
        const roll = await mkRoll(100);
        const body = dye([{ than_id: roll, meters: 60 }], { idempotency_key: `issue-${nonce}` });
        const first = await api('POST', '/lots', staff, body);
        assert.equal(first.status, 201, JSON.stringify(first.data));
        assert.match(first.data.lot.lot_number, /^DYE-\d{4}-\d{6}$/);
        const again = await api('POST', '/lots', staff, body);
        assert.equal(again.status, 200);
        assert.equal(again.data.lot.lot_id, first.data.lot.lot_id);
        const t = await than(roll);
        assert.equal(Number(t.remaining_stock), 40);
        assert.equal(t.movement_speed, 'new');
        const moves = await pool.query('SELECT movement_type FROM inventory_movements WHERE than_id = ?', [roll]);
        assert.deepEqual(moves.map((m) => m.movement_type), ['transfer']);
    });

    it('lets only one of two concurrent issues take the same metres', async () => {
        const roll = await mkRoll(100);
        const res = await Promise.all([1, 2].map(() => api('POST', '/lots', owner, dye([{ than_id: roll, meters: 80 }]))));
        assert.deepEqual(res.map((r) => r.status).sort(), [201, 409]);
        assert.equal(Number((await than(roll)).remaining_stock), 20);
    });

    it('rejects unavailable, mixed, duplicate and unspecified inputs without changing stock', async () => {
        const good = await mkRoll(50);
        const held = await mkRoll(50, 50, { status: 'reserved' });
        const denim = await mkRoll(50, 50, { fabric: 'Denim' });
        const i = (id) => ({ than_id: id, meters: 10 });
        assert.equal((await api('POST', '/lots', owner, dye([i(good), i(held)]))).data.code, 'ROLL_NOT_AVAILABLE');
        assert.equal((await api('POST', '/lots', owner, dye([i(good), i(denim)]))).data.code, 'MIXED_FABRIC');
        assert.equal((await api('POST', '/lots', owner, dye([i(good), i(good)]))).data.code, 'DUPLICATE_INPUT');
        assert.equal((await api('POST', '/lots', owner, dye([i(good)], { target_color: '' }))).status, 400);
        assert.equal((await api('POST', '/lots', owner, dye([i(good)], { execution: 'job_work' }))).status, 400);
        assert.equal(Number((await than(good)).remaining_stock), 50);
    });

    it('takes partial receipts, gates QC, and rolls fabric + job charge + cost entries into final cost', async () => {
        const roll = await mkRoll(100, 50);
        const { data: d } = await api('POST', '/lots', owner, dye([{ than_id: roll, meters: 100 }], {
            execution: 'job_work', supplier_id: workerId, job_rate: 10, challan_no: 'DC-1',
        }));
        const path = `/lots/${d.lot.lot_id}`;
        assert.equal((await than(roll)).status, 'sold_out');

        const key = `rec-${nonce}`;
        const rec = { idempotency_key: key, outputs: [{ meters: 50 }] };
        const r1 = await api('POST', `${path}/receipts`, staff, rec);
        assert.equal(r1.status, 201, JSON.stringify(r1.data));
        assert.equal(r1.data.lot.status, 'partially_received');
        // Estimate: (100×50 + 95×10) / 95 expected metres
        assert.equal(r1.data.costing.cost_per_meter, 62.63);
        const replay = await api('POST', `${path}/receipts`, staff, rec);
        assert.equal(replay.data.outputs.length, 1);

        const r2 = await api('POST', `${path}/receipts`, staff, { outputs: [{ meters: 40, disposition: 'hold' }, { meters: 6, disposition: 'rejected' }] });
        const [okRoll, holdRoll, badRoll] = r2.data.outputs;
        assert.deepEqual([okRoll, holdRoll, badRoll].map((o) => o.than_status), ['available', 'reserved', 'damaged']);
        assert.equal((await api('POST', `${path}/close`, owner, {})).data.code, 'OUTPUT_ON_HOLD');
        await api('POST', `${path}/outputs/${holdRoll.output_id}/inspect`, staff, { disposition: 'accepted', grade: 'B' });
        await api('POST', `${path}/costs`, staff, { cost_type: 'freight', amount: 240 });

        const closed = await api('POST', `${path}/close`, staff, {});
        assert.equal(closed.status, 200, JSON.stringify(closed.data));
        // (5000 fabric + 96×10 job charge + 240 freight) / 90 accepted metres
        assert.equal(closed.data.costing.total_cost, 6200);
        assert.equal(Number(closed.data.lot.final_cost_per_meter), 68.89);
        assert.equal(Number(closed.data.lot.final_loss_pct), 4);
        const good = await than(okRoll.than_id);
        assert.equal(Number(good.cost_per_meter), 68.89);
        assert.equal(good.color, 'Navy');
        assert.equal(good.shade_lot, d.lot.lot_number);
        assert.equal(Number((await than(badRoll.than_id)).cost_per_meter), 0);
        assert.equal((await api('POST', `${path}/costs`, owner, { cost_type: 'labor', amount: 1 })).data.code, 'LOT_NOT_OPEN');

        // Dyed output feeds the next process and stays traceable
        const fin = await api('POST', '/lots', owner, { process_type: 'finishing', target_selling_price: 150, inputs: [{ than_id: okRoll.than_id, meters: 50 }] });
        assert.equal(fin.data.inputs[0].source_lot_number, d.lot.lot_number);
        assert.equal(Number(fin.data.inputs[0].cost_per_meter), 68.89);
    });

    it('requires an approver and a reason for excess loss, and blocks impossible gains', async () => {
        const roll = await mkRoll(100);
        const { data: d } = await api('POST', '/lots', staff, dye([{ than_id: roll, meters: 100 }]));
        const path = `/lots/${d.lot.lot_id}`;
        assert.equal((await api('POST', `${path}/receipts`, staff, { outputs: [{ meters: 111 }] })).data.code, 'OUTPUT_EXCEEDS_INPUT');
        await api('POST', `${path}/receipts`, staff, { outputs: [{ meters: 80 }] });
        assert.equal((await api('POST', `${path}/close`, staff, { loss_reason: 'x' })).status, 403);
        assert.equal((await api('POST', `${path}/close`, owner, {})).data.code, 'EXCESS_LOSS_REASON');
        assert.equal((await api('POST', `${path}/close`, owner, { loss_reason: 'Machine stoppage' })).status, 200);
    });

    it('returns unprocessed fabric to its roll and cancels an emptied lot', async () => {
        const roll = await mkRoll(100);
        const { data: d } = await api('POST', '/lots', owner, dye([{ than_id: roll, meters: 100 }]));
        const path = `/lots/${d.lot.lot_id}/returns`;
        const input_id = d.inputs[0].input_id;
        assert.equal((await api('POST', path, owner, { input_id, meters: 101 })).data.code, 'RETURN_EXCEEDS_ISSUED');
        assert.equal((await api('POST', path, owner, { input_id, meters: 30 })).data.lot.status, 'in_process');
        assert.equal((await api('POST', path, owner, { input_id, meters: 70 })).data.lot.status, 'cancelled');
        const t = await than(roll);
        assert.equal(Number(t.remaining_stock), 100);
        assert.equal(t.status, 'available');
    });

    it('blocks dealers and other tenants', async () => {
        const roll = await mkRoll(20);
        const { data: d } = await api('POST', '/lots', owner, dye([{ than_id: roll, meters: 10 }]));
        assert.equal((await api('GET', '/summary', dealer)).status, 403);
        assert.equal((await api('GET', `/lots/${d.lot.lot_id}`, outsider)).status, 404);
        assert.equal((await api('POST', `/lots/${d.lot.lot_id}/receipts`, outsider, { outputs: [{ meters: 5 }] })).status, 404);
        assert.equal((await api('POST', '/lots', outsider, dye([{ than_id: roll, meters: 5 }]))).status, 404);
        assert.equal((await api('GET', '/lots', outsider)).data.rows.length, 0);
    });

    it('accumulates warp beam consumption across issues and repairs overwritten totals', async () => {
        const actor = { username: 'pv' };
        const spec = await masters.createYarnSpec(pool, orgId, { spec_code: `PV${nonce}`, yarn_name: 'Warp', yarn_count: '30s' }, actor);
        const lot = await masters.receiveYarnLot(pool, orgId, { yarn_spec_id: spec.yarn_spec_id, lot_code: `PV${nonce}`, received_qty: 100 }, actor);
        const beam = await createBeam(pool, orgId, { beam_code: `PV${nonce}` }, actor);
        const post = { yarn_lot_id: lot.yarn_lot_id, beam_id: beam.beam_id };
        const consumed = async () => Number((await pool.query('SELECT warp_qty_consumed FROM weaving_beams WHERE beam_id = ?', [beam.beam_id]))[0].warp_qty_consumed);
        await issueYarn(pool, orgId, { ...post, quantity: 30 }, actor);
        await issueYarn(pool, orgId, { ...post, quantity: 20 }, actor);
        assert.equal(await consumed(), 50);
        await returnYarn(pool, orgId, { ...post, quantity: 5 }, actor);
        assert.equal(await consumed(), 45);
        await pool.query('UPDATE weaving_beams SET warp_qty_consumed = 20 WHERE beam_id = ?', [beam.beam_id]);
        await repairBeams(pool, { log: () => {} });
        assert.equal(await consumed(), 45);
    });
});
