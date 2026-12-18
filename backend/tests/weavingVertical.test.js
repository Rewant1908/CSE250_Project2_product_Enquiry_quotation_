// backend/tests/weavingVertical.test.js
// Comprehensive verification suite for Grey-Fabric Weaving Vertical (12 required domains + AI tools)

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import app from '../server.js';
import pool from '../db.js';
import config from '../config.js';
import { runWithTenant } from '../tenantContext.js';
import { up as weavingMigrationUp } from '../migrations/012_weaving_vertical.js';
import { withTransaction, WeavingError } from '../services/weaving/weavingCommon.js';
import { weavingTools } from '../agents/tools/weavingTools.js';

describe('Grey-Fabric Weaving Vertical (End-to-End ERP Suite)', () => {
    let server;
    let baseUrl;
    const nonce = Date.now();

    let org1Id = 1;
    let org2Id;
    let owner1Id;
    let staff1Id;
    let dealer1Id;
    let admin2Id;

    let tokenOwner1;
    let tokenStaff1;
    let tokenDealer1;
    let tokenAdmin2;

    // Entities created during suite (org1 & org2) for cleanup and cross-test flow
    let warpSpecId;
    let weftSpecId;
    let approvedLotId;
    let unpricedLotId;
    let quarantineLotId;
    let constructionId;
    let loom1Id;
    let loom2MaintId;
    let order1Id;
    let order2Id;
    let beam1Id;
    let shift1Id;
    let roll1Id;
    let roll2Id;
    let roll3PolicyId;
    let createdThanIds = [];
    let createdQuotationIds = [];
    let createdCustomerIds = [];

    function authHeaders(token) {
        return {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        };
    }

    async function api(method, path, token, body) {
        const res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: authHeaders(token),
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

        const orgRes = await pool.query(
            `INSERT INTO organizations (name, slug, currency, tax_rate, is_active)
             VALUES (?, ?, 'INR', 5.00, 1)`,
            [`Weave Mill Org2 ${nonce}`, `weave-org2-${nonce}`]
        );
        org2Id = Number(orgRes.insertId);

        const mkUser = async (uname, role, orgId, orgMemberRole = role) => {
            const r = await pool.query(
                `INSERT INTO users (username, password, email, role, organization_id)
                 VALUES (?, 'test_hash', ?, ?, ?)`,
                [`${uname}_${nonce}`, `${uname}_${nonce}@test.local`, role, orgId]
            );
            const uid = Number(r.insertId);
            await pool.query(
                `INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, ?)`,
                [orgId, uid, orgMemberRole]
            );
            return uid;
        };

        owner1Id = await mkUser('wv_owner1', 'admin', org1Id, 'owner');
        staff1Id = await mkUser('wv_staff1', 'user', org1Id, 'staff');
        dealer1Id = await mkUser('wv_dealer1', 'user', org1Id, 'dealer');
        admin2Id = await mkUser('wv_admin2', 'admin', org2Id, 'admin');

        const sign = (uid, uname, role, orgId) =>
            jwt.sign(
                { user_id: uid, username: `${uname}_${nonce}`, role, org_id: orgId },
                config.auth.jwtSecret,
                { expiresIn: '2h' }
            );

        tokenOwner1 = sign(owner1Id, 'wv_owner1', 'owner', org1Id);
        tokenStaff1 = sign(staff1Id, 'wv_staff1', 'staff', org1Id);
        tokenDealer1 = sign(dealer1Id, 'wv_dealer1', 'dealer', org1Id);
        tokenAdmin2 = sign(admin2Id, 'wv_admin2', 'admin', org2Id);
    });

    after(async () => {
        try {
            // Reset policy settings touched during tests on org1
            await pool.query(
                `DELETE FROM app_settings
                 WHERE organization_id IN (?, ?)
                   AND setting_key IN ('weaving_sell_uninspected', 'weaving_allow_concurrent_beam')`,
                [org1Id, org2Id]
            );

            // Cleanup quotations/inventory movements/thans created during test
            for (const qid of createdQuotationIds) {
                await pool.query('DELETE FROM quotation_items WHERE quotation_id = ?', [qid]).catch(() => {});
                await pool.query('DELETE FROM quotations WHERE quotation_id = ?', [qid]).catch(() => {});
            }
            for (const cid of createdCustomerIds) {
                await pool.query('DELETE FROM customers WHERE customer_id = ?', [cid]).catch(() => {});
            }

            const orgScope = [org1Id, org2Id];
            // Clean org2 completely & org1 test artifacts created with nonce
            await pool.query('DELETE FROM weaving_roll_inspections WHERE organization_id = ? OR roll_id IN (?, ?, ?)', [org2Id, roll1Id || -1, roll2Id || -1, roll3PolicyId || -1]);
            for (const tid of createdThanIds) {
                await pool.query('DELETE FROM inventory_movements WHERE than_id = ?', [tid]).catch(() => {});
                await pool.query('UPDATE weaving_grey_rolls SET than_id = NULL WHERE than_id = ?', [tid]).catch(() => {});
                await pool.query('DELETE FROM thans WHERE than_id = ?', [tid]).catch(() => {});
            }
            await pool.query('DELETE FROM weaving_grey_rolls WHERE organization_id = ? OR roll_id IN (?, ?, ?)', [org2Id, roll1Id || -1, roll2Id || -1, roll3PolicyId || -1]);
            await pool.query('DELETE FROM weaving_cost_entries WHERE organization_id = ? OR production_order_id IN (?, ?)', [org2Id, order1Id || -1, order2Id || -1]);
            await pool.query('DELETE FROM yarn_movements WHERE organization_id = ? OR yarn_lot_id IN (?, ?, ?)', [org2Id, approvedLotId || -1, unpricedLotId || -1, quarantineLotId || -1]);
            await pool.query('DELETE FROM weaving_shift_entries WHERE organization_id = ? OR production_order_id IN (?, ?)', [org2Id, order1Id || -1, order2Id || -1]);
            await pool.query('DELETE FROM weaving_beams WHERE organization_id = ? OR beam_id = ?', [org2Id, beam1Id || -1]);
            await pool.query('DELETE FROM weaving_production_orders WHERE organization_id = ? OR production_order_id IN (?, ?)', [org2Id, order1Id || -1, order2Id || -1]);
            await pool.query('DELETE FROM fabric_constructions WHERE organization_id = ? OR construction_id = ?', [org2Id, constructionId || -1]);
            await pool.query('DELETE FROM yarn_lots WHERE organization_id = ? OR yarn_lot_id IN (?, ?, ?)', [org2Id, approvedLotId || -1, unpricedLotId || -1, quarantineLotId || -1]);
            await pool.query('DELETE FROM yarn_specs WHERE organization_id = ? OR yarn_spec_id IN (?, ?)', [org2Id, warpSpecId || -1, weftSpecId || -1]);
            await pool.query('DELETE FROM weaving_looms WHERE organization_id = ? OR loom_id IN (?, ?)', [org2Id, loom1Id || -1, loom2MaintId || -1]);
            await pool.query('DELETE FROM weaving_defect_codes WHERE organization_id IN (?, ?) AND defect_code LIKE ?', [org1Id, org2Id, `%${nonce}%`]);

            for (const uid of [owner1Id, staff1Id, dealer1Id, admin2Id]) {
                if (uid) {
                    await pool.query('DELETE FROM audit_logs WHERE user_id = ?', [uid]).catch(() => {});
                    await pool.query('DELETE FROM organization_members WHERE user_id = ?', [uid]).catch(() => {});
                    await pool.query('DELETE FROM users WHERE user_id = ?', [uid]).catch(() => {});
                }
            }
            if (org2Id) {
                await pool.query('DELETE FROM audit_logs WHERE organization_id = ?', [org2Id]).catch(() => {});
                await pool.query('DELETE FROM organizations WHERE organization_id = ?', [org2Id]).catch(() => {});
            }
            // Also clean any leftover orgScope audit logs if unused
            void orgScope;
        } finally {
            if (server) await new Promise((r) => server.close(r));
        }
    });

    // ── 1. Migration status & repeatability ───────────────────────────────────
    it('1. Migration 012 is recorded applied and up() is idempotent across all weaving tables', async () => {
        const [migRow] = await pool.query(
            `SELECT version FROM schema_migrations WHERE version = '012_weaving_vertical'`
        );
        assert.ok(migRow, 'schema_migrations should record 012_weaving_vertical');

        const conn = await pool.getConnection();
        try {
            await weavingMigrationUp(conn, { log: () => {} });
        } finally {
            conn.release();
        }

        const expectedTables = [
            'yarn_specs', 'yarn_lots', 'fabric_constructions', 'weaving_looms',
            'weaving_defect_codes', 'weaving_production_orders', 'weaving_beams',
            'weaving_shift_entries', 'yarn_movements', 'weaving_cost_entries',
            'weaving_grey_rolls', 'weaving_roll_inspections',
        ];
        const tables = await pool.query('SHOW TABLES');
        const names = new Set(tables.map((t) => Object.values(t)[0]));
        for (const tbl of expectedTables) {
            assert.ok(names.has(tbl), `Missing expected weaving table: ${tbl}`);
        }
        const thanCols = await pool.query(`SHOW COLUMNS FROM thans LIKE 'stock_source'`);
        assert.equal(thanCols.length, 1);
    });

    // ── 2. Masters & Yarn Lot Receipt ─────────────────────────────────────────
    it('2. Creates yarn specs, fabric construction, looms, defect codes, and receives yarn lots with initial ledger movement', async () => {
        const warpRes = await api('POST', '/api/weaving/yarn-specs', tokenOwner1, {
            spec_code: `W40-${nonce}`,
            yarn_name: '40s Combed Warp',
            yarn_count: '40s',
            unit: 'kg',
            composition: '100% Cotton',
        });
        assert.equal(warpRes.status, 201);
        warpSpecId = warpRes.data.spec.yarn_spec_id;

        const weftRes = await api('POST', '/api/weaving/yarn-specs', tokenOwner1, {
            spec_code: `F40-${nonce}`,
            yarn_name: '40s Carded Weft',
            yarn_count: '40s',
            unit: 'kg',
            composition: '100% Cotton',
        });
        assert.equal(weftRes.status, 201);
        weftSpecId = weftRes.data.spec.yarn_spec_id;

        const lot1 = await api('POST', '/api/weaving/yarn-lots', tokenStaff1, {
            yarn_spec_id: warpSpecId,
            lot_code: `LOT-W-${nonce}`,
            received_qty: 100,
            unit_cost: 300,
            warehouse_location: 'YARN-A1',
            quality_status: 'approved',
        });
        assert.equal(lot1.status, 201);
        assert.equal(Number(lot1.data.lot.available_qty), 100);
        approvedLotId = lot1.data.lot.yarn_lot_id;

        // Unpriced weft lot (for costing incomplete-input check later)
        const lot2 = await api('POST', '/api/weaving/yarn-lots', tokenStaff1, {
            yarn_spec_id: weftSpecId,
            lot_code: `LOT-F-${nonce}`,
            received_qty: 80,
            quality_status: 'approved',
        });
        assert.equal(lot2.status, 201);
        unpricedLotId = lot2.data.lot.yarn_lot_id;

        // Quarantine lot
        const lot3 = await api('POST', '/api/weaving/yarn-lots', tokenStaff1, {
            yarn_spec_id: warpSpecId,
            lot_code: `LOT-Q-${nonce}`,
            received_qty: 50,
            unit_cost: 290,
            quality_status: 'quarantine',
        });
        assert.equal(lot3.status, 201);
        quarantineLotId = lot3.data.lot.yarn_lot_id;

        // Unit mismatch must fail cleanly
        const mismatchLot = await api('POST', '/api/weaving/yarn-lots', tokenStaff1, {
            yarn_spec_id: warpSpecId,
            lot_code: `LOT-BAD-${nonce}`,
            received_qty: 10,
            unit: 'cone',
        });
        assert.equal(mismatchLot.status, 400);

        const constRes = await api('POST', '/api/weaving/constructions', tokenOwner1, {
            construction_code: `CAM60-${nonce}`,
            construction_name: 'Cambric 60x60 Grey',
            warp_yarn_spec_id: warpSpecId,
            weft_yarn_spec_id: weftSpecId,
            epi: 60,
            ppi: 60,
            target_width_inches: 63,
            target_gsm: 125,
            warp_qty_per_output: 0.1,
            weft_qty_per_output: 0.1,
            shrinkage_allowance_pct: 5,
            output_unit: 'meter',
        });
        assert.equal(constRes.status, 201);
        constructionId = constRes.data.construction.construction_id;

        const loom1Res = await api('POST', '/api/weaving/looms', tokenOwner1, {
            loom_code: `L1-${nonce}`,
            loom_name: 'Rapier Loom 01',
            loom_type: 'rapier',
        });
        assert.equal(loom1Res.status, 201);
        loom1Id = loom1Res.data.loom.loom_id;

        const loom2Res = await api('POST', '/api/weaving/looms', tokenOwner1, {
            loom_code: `L2M-${nonce}`,
            loom_name: 'Maintenance Loom 02',
            loom_type: 'airjet',
            status: 'maintenance',
        });
        assert.equal(loom2Res.status, 201);
        loom2MaintId = loom2Res.data.loom.loom_id;

        const defRes = await api('POST', '/api/weaving/defect-codes', tokenOwner1, {
            defect_code: `DEF-${nonce}`,
            defect_name: 'Broken Pick Test',
            severity: 'major',
            default_points: 2,
        });
        assert.equal(defRes.status, 201);
    });

    // ── 4 & 5. Production Order Lifecycle, Invalid Transitions, Loom & Beam Constraints ──
    it('4 & 5. Enforces order lifecycle transitions, loom conflict guards, and beam single-active-run rules', async () => {
        const ordRes = await api('POST', '/api/weaving/orders', tokenStaff1, {
            construction_id: constructionId,
            planned_qty: 200,
            due_date: '2026-01-01',
            priority: 'high',
            target_selling_price: 95,
        });
        assert.equal(ordRes.status, 201);
        order1Id = ordRes.data.order.production_order_id;
        assert.equal(ordRes.data.order.status, 'draft');
        // Theoretical estimate: 200 * 0.1 * 1.05 = 21
        assert.equal(Number(ordRes.data.order.planned_warp_qty), 21);

        // Invalid transition: draft -> completed
        const invalidTrans = await api('POST', `/api/weaving/orders/${order1Id}/transition`, tokenStaff1, {
            target_status: 'completed',
        });
        assert.equal(invalidTrans.status, 409);

        // Assigning maintenance loom must fail
        const badLoom = await api('POST', `/api/weaving/orders/${order1Id}/assign-loom`, tokenStaff1, {
            loom_id: loom2MaintId,
        });
        assert.equal(badLoom.status, 409);

        // Valid plan -> release on loom1
        const planRes = await api('POST', `/api/weaving/orders/${order1Id}/transition`, tokenStaff1, {
            target_status: 'planned',
            loom_id: loom1Id,
        });
        assert.equal(planRes.status, 200);
        const relRes = await api('POST', `/api/weaving/orders/${order1Id}/transition`, tokenStaff1, {
            target_status: 'released',
        });
        assert.equal(relRes.status, 200);
        assert.equal(relRes.data.order.status, 'released');

        // Second active order attempting to take loom1 must conflict (409)
        const ord2Res = await api('POST', '/api/weaving/orders', tokenStaff1, {
            construction_id: constructionId,
            planned_qty: 100,
        });
        assert.equal(ord2Res.status, 201);
        order2Id = ord2Res.data.order.production_order_id;

        const conflictLoom = await api('POST', `/api/weaving/orders/${order2Id}/assign-loom`, tokenStaff1, {
            loom_id: loom1Id,
        });
        assert.equal(conflictLoom.status, 409);

        // Beam preparation & single active run lock
        const beamRes = await api('POST', '/api/weaving/beams', tokenStaff1, {
            beam_code: `BM-${nonce}`,
            production_order_id: order1Id,
            loom_id: loom1Id,
            warp_yarn_lot_id: approvedLotId,
            planned_length: 200,
            status: 'in_use',
        });
        assert.equal(beamRes.status, 201);
        beam1Id = beamRes.data.beam.beam_id;

        // Re-assigning an active in_use beam concurrently to order2 must fail 409
        const dupBeam = await api('POST', `/api/weaving/beams/${beam1Id}/assign`, tokenStaff1, {
            production_order_id: order2Id,
            status: 'assigned',
        });
        assert.equal(dupBeam.status, 409);
    });

    // ── 3. Yarn Issue, Return, Insufficient Stock & Idempotency ───────────────
    it('3. Enforces transactional yarn issue, idempotency replay, insufficient stock guard, quarantine guard, and returns', async () => {
        const idemKey = `issue-${nonce}-1`;
        const issue1 = await api('POST', '/api/weaving/yarn/issue', tokenStaff1, {
            yarn_lot_id: approvedLotId,
            production_order_id: order1Id,
            beam_id: beam1Id,
            quantity: 30,
            unit: 'kg',
            idempotency_key: idemKey,
        });
        assert.equal(issue1.status, 201);
        assert.equal(Number(issue1.data.movement.available_qty), 70);

        // Duplicate idempotency key returns replay without deducting again
        const issueReplay = await api('POST', '/api/weaving/yarn/issue', tokenStaff1, {
            yarn_lot_id: approvedLotId,
            production_order_id: order1Id,
            beam_id: beam1Id,
            quantity: 30,
            unit: 'kg',
            idempotency_key: idemKey,
        });
        assert.equal(issueReplay.status, 200);
        assert.equal(issueReplay.data.idempotentReplay, true);

        const [lotRow] = await pool.query('SELECT available_qty FROM yarn_lots WHERE yarn_lot_id = ?', [approvedLotId]);
        assert.equal(Number(lotRow.available_qty), 70);

        // Insufficient stock rejected 409
        const overIssue = await api('POST', '/api/weaving/yarn/issue', tokenStaff1, {
            yarn_lot_id: approvedLotId,
            production_order_id: order1Id,
            quantity: 999,
            unit: 'kg',
        });
        assert.equal(overIssue.status, 409);

        // Quarantine lot rejected without override
        const qIssue = await api('POST', '/api/weaving/yarn/issue', tokenStaff1, {
            yarn_lot_id: quarantineLotId,
            production_order_id: order1Id,
            quantity: 5,
            unit: 'kg',
        });
        assert.equal(qIssue.status, 409);

        // Issue unpriced weft lot (for costing test)
        const weftIssue = await api('POST', '/api/weaving/yarn/issue', tokenStaff1, {
            yarn_lot_id: unpricedLotId,
            production_order_id: order1Id,
            quantity: 20,
            unit: 'kg',
        });
        assert.equal(weftIssue.status, 201);

        // Return 5 kg warp yarn
        const retRes = await api('POST', '/api/weaving/yarn/return', tokenStaff1, {
            yarn_lot_id: approvedLotId,
            production_order_id: order1Id,
            beam_id: beam1Id,
            quantity: 5,
            unit: 'kg',
        });
        assert.equal(retRes.status, 201);
        assert.equal(Number(retRes.data.movement.available_qty), 75);

        // Returning more than remaining net issued (25 kg) rejected 409
        const badRet = await api('POST', '/api/weaving/yarn/return', tokenStaff1, {
            yarn_lot_id: approvedLotId,
            production_order_id: order1Id,
            quantity: 40,
            unit: 'kg',
        });
        assert.equal(badRet.status, 409);

        // Bidirectional traceability check
        const trace = await api('GET', `/api/weaving/yarn-lots/${approvedLotId}/traceability`, tokenStaff1);
        assert.equal(trace.status, 200);
        assert.equal(trace.data.production_orders.length, 1);
    });

    // ── 6. Shift Reporting & Corrections ──────────────────────────────────────
    it('6. Records shift production, blocks duplicates, allows auditable corrections, and updates planned vs actual totals', async () => {
        const s1 = await api('POST', '/api/weaving/shifts', tokenStaff1, {
            production_order_id: order1Id,
            loom_id: loom1Id,
            beam_id: beam1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Ramesh',
            produced_qty: 120,
            waste_qty: 2.5,
            downtime_minutes: 15,
            downtime_reason: 'Warp break',
        });
        assert.equal(s1.status, 201);
        shift1Id = s1.data.entry.shift_entry_id;
        assert.equal(s1.data.order_totals.produced_qty, 120);
        assert.equal(s1.data.order_totals.remaining_qty, 80);
        assert.equal(s1.data.order_totals.status, 'partially_produced');

        // Duplicate Shift A entry blocked
        const dupShift = await api('POST', '/api/weaving/shifts', tokenStaff1, {
            production_order_id: order1Id,
            loom_id: loom1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Ramesh',
            produced_qty: 10,
        });
        assert.equal(dupShift.status, 409);

        // Owner posts auditable correction (-10m) without erasing shift1
        const corr = await api('POST', '/api/weaving/shifts', tokenOwner1, {
            production_order_id: order1Id,
            loom_id: loom1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Supervisor',
            produced_qty: -10,
            entry_type: 'correction',
            corrects_entry_id: shift1Id,
            notes: 'Meter counter calibration offset',
        });
        assert.equal(corr.status, 201);
        assert.equal(corr.data.order_totals.produced_qty, 110);
        assert.equal(corr.data.order_totals.remaining_qty, 90);
    });

    // ── 7 & 8. Grey Roll Receipt, Inspection History, Holds/Rejections & Sellability ──
    it('7 & 8. Receives multiple grey rolls, isolates uninspected/held/rejected rolls from sales & quotations, and syncs accepted rolls into thans', async () => {
        const r1 = await api('POST', '/api/weaving/rolls', tokenStaff1, {
            production_order_id: order1Id,
            beam_id: beam1Id,
            shift_entry_id: shift1Id,
            roll_code: `GR1-${nonce}`,
            measured_length: 60,
            weight_kg: 12.5,
            warehouse_location: 'GREY-R1',
        });
        assert.equal(r1.status, 201);
        roll1Id = r1.data.roll.roll_id;
        assert.equal(r1.data.roll.inspection_status, 'uninspected');
        assert.equal(r1.data.roll.than_id, null);

        const r2 = await api('POST', '/api/weaving/rolls', tokenStaff1, {
            production_order_id: order1Id,
            beam_id: beam1Id,
            roll_code: `GR2-${nonce}`,
            measured_length: 40,
            warehouse_location: 'GREY-R1',
        });
        assert.equal(r2.status, 201);
        roll2Id = r2.data.roll.roll_id;

        // Inspect Roll 1 -> HOLD (non-sellable)
        const insHold = await api('POST', `/api/weaving/rolls/${roll1Id}/inspect`, tokenStaff1, {
            inspector_name: 'QC Inspector A',
            defects: [{ defect_code: `DEF-${nonce}`, count: 3 }],
            grade: 'B',
            disposition: 'hold',
            notes: 'Tension check required',
        });
        assert.equal(insHold.status, 201);
        assert.equal(insHold.data.roll.inspection_status, 'hold');
        assert.equal(insHold.data.roll.than_status, 'reserved');
        const roll1ThanId = insHold.data.roll.than_id;
        createdThanIds.push(roll1ThanId);

        // Held roll MUST NOT appear in /api/inventory/search or be allowed in POST /api/transactions or POST /api/quotations
        const searchHold = await api('GET', `/api/inventory/search?q=GR1-${nonce}`, tokenOwner1);
        assert.equal(searchHold.status, 200);
        assert.equal(searchHold.data.length, 0);

        const saleHold = await api('POST', '/api/transactions', tokenOwner1, {
            than_id: roll1ThanId,
            quantity: 5,
            price: 100,
        });
        assert.equal(saleHold.status, 409);

        const quoteHold = await api('POST', '/api/quotations', tokenDealer1, {
            customer_name: `CustHold ${nonce}`,
            items: [{ than_id: roll1ThanId, quantity: 5, unit_price_at_time: 100 }],
        });
        assert.equal(quoteHold.status, 409);

        // Clean up customer if quotation failed inside transaction (should be rolled back cleanly)
        const custCheck = await pool.query('SELECT customer_id FROM customers WHERE customer_name = ?', [`CustHold ${nonce}`]);
        assert.equal(custCheck.length, 0);

        // Re-inspect Roll 1 -> ACCEPTED (history preserved: 2 records)
        const insAcc = await api('POST', `/api/weaving/rolls/${roll1Id}/inspect`, tokenStaff1, {
            inspector_name: 'QC Lead B',
            defects: [],
            grade: 'A',
            disposition: 'accepted',
            notes: 'Cleared after review',
        });
        assert.equal(insAcc.status, 201);
        assert.equal(insAcc.data.roll.than_status, 'available');

        const rollDetail = await api('GET', `/api/weaving/rolls/${roll1Id}`, tokenStaff1);
        assert.equal(rollDetail.status, 200);
        assert.equal(rollDetail.data.inspections.length, 2);
        assert.equal(rollDetail.data.source_yarn_lots.length >= 1, true);

        // Now accepted roll appears in /api/inventory/search and succeeds in quotation creation
        const searchAcc = await api('GET', `/api/inventory/search?q=GR1-${nonce}`, tokenOwner1);
        assert.equal(searchAcc.status, 200);
        assert.equal(searchAcc.data.length, 1);

        const quoteAcc = await api('POST', '/api/quotations', tokenDealer1, {
            customer_name: `CustAcc ${nonce}`,
            items: [{ than_id: roll1ThanId, quantity: 10, unit_price_at_time: 95 }],
        });
        assert.equal(quoteAcc.status, 201);
        createdQuotationIds.push(quoteAcc.data.quotation_id);
        const [custRow] = await pool.query('SELECT customer_id FROM customers WHERE customer_name = ? AND organization_id = ?', [`CustAcc ${nonce}`, org1Id]);
        if (custRow) createdCustomerIds.push(custRow.customer_id);

        // Inspect Roll 2 -> REJECTED (damaged, updates rejected_qty)
        const insRej = await api('POST', `/api/weaving/rolls/${roll2Id}/inspect`, tokenStaff1, {
            inspector_name: 'QC Lead B',
            grade: 'Reject',
            disposition: 'rejected',
        });
        assert.equal(insRej.status, 201);
        assert.equal(insRej.data.roll.than_status, 'damaged');
        createdThanIds.push(insRej.data.roll.than_id);

        // Policy override: allow selling uninspected grey rolls
        const polUp = await api('PUT', '/api/weaving/config', tokenOwner1, { sell_uninspected_grey: true });
        assert.equal(polUp.status, 200);
        assert.equal(polUp.data.config.sell_uninspected_grey, true);

        const r3 = await api('POST', '/api/weaving/rolls', tokenStaff1, {
            production_order_id: order1Id,
            roll_code: `GR3-${nonce}`,
            measured_length: 25,
        });
        assert.equal(r3.status, 201);
        roll3PolicyId = r3.data.roll.roll_id;
        assert.equal(r3.data.roll.than_status, 'available');
        createdThanIds.push(r3.data.roll.than_id);
    });

    // ── 9 & 10. Tenant Isolation, RBAC & AI Tool Security ─────────────────────
    it('9 & 10. Blocks cross-tenant access, enforces RBAC permissions, and enforces AI tool scoping + confirmation gates', async () => {
        // Cross-tenant reads and writes must return 404
        assert.equal((await api('GET', `/api/weaving/orders/${order1Id}`, tokenAdmin2)).status, 404);
        assert.equal((await api('GET', `/api/weaving/rolls/${roll1Id}`, tokenAdmin2)).status, 404);
        assert.equal((await api('GET', `/api/weaving/yarn-lots/${approvedLotId}/traceability`, tokenAdmin2)).status, 404);
        assert.equal((await api('POST', `/api/weaving/orders/${order1Id}/transition`, tokenAdmin2, { target_status: 'completed' })).status, 404);
        assert.equal((await api('POST', '/api/weaving/yarn/issue', tokenAdmin2, {
            yarn_lot_id: approvedLotId,
            production_order_id: order1Id,
            quantity: 1,
        })).status, 404);

        // Dealer cannot access ANY weaving endpoint (403)
        assert.equal((await api('GET', '/api/weaving/overview', tokenDealer1)).status, 403);
        assert.equal((await api('GET', '/api/weaving/orders', tokenDealer1)).status, 403);
        assert.equal((await api('POST', '/api/weaving/orders', tokenDealer1, { construction_id: constructionId, planned_qty: 50 })).status, 403);
        assert.equal((await api('POST', '/api/weaving/rolls', tokenDealer1, { production_order_id: order1Id, measured_length: 10 })).status, 403);

        // Staff cannot perform WEAVING_MASTER_MANAGE or WEAVING_APPROVE_EXCEPTION (403)
        assert.equal((await api('POST', '/api/weaving/yarn-specs', tokenStaff1, {
            spec_code: `DENY-${nonce}`,
            yarn_name: 'Denied',
            yarn_count: '20s',
        })).status, 403);
        assert.equal((await api('POST', '/api/weaving/yarn/adjust', tokenStaff1, {
            yarn_lot_id: approvedLotId,
            quantity_delta: -1,
            reason: 'Unauthorized adjust',
        })).status, 403);
        assert.equal((await api('POST', '/api/weaving/yarn/issue', tokenStaff1, {
            yarn_lot_id: quarantineLotId,
            production_order_id: order1Id,
            quantity: 1,
            allow_quarantine_override: true,
        })).status, 403);
        assert.equal((await api('POST', '/api/weaving/shifts', tokenStaff1, {
            production_order_id: order1Id,
            loom_id: loom1Id,
            operator_name: 'X',
            produced_qty: 1,
            entry_type: 'correction',
            corrects_entry_id: shift1Id,
        })).status, 403);
        assert.equal((await api('PUT', '/api/weaving/config', tokenStaff1, { sell_uninspected_grey: false })).status, 403);

        // AI Tool tests: Tenant isolation + Dealer role block + Confirmation gate
        const statusTool = weavingTools.find((t) => t.name === 'get_weaving_production_status');
        const releaseTool = weavingTools.find((t) => t.name === 'release_weaving_production_order');

        // Dealer inside AI tool context is blocked
        await assert.rejects(
            () => runWithTenant({ orgId: org1Id, userId: dealer1Id, role: 'dealer' }, () => statusTool.execute({}, pool)),
            /Forbidden/
        );

        // Org2 admin inside AI tool cannot see Org1 order1Id
        await assert.rejects(
            () => runWithTenant({ orgId: org2Id, userId: admin2Id, role: 'admin' }, () => statusTool.execute({ order_id: order1Id }, pool)),
            /not found/
        );

        // Org1 owner calling release tool without confirmed=true returns confirmation_required
        const unconfirmed = await runWithTenant({ orgId: org1Id, userId: owner1Id, role: 'owner' }, () =>
            releaseTool.execute({ production_order_id: order2Id, target_status: 'released', confirmed: false }, pool)
        );
        assert.equal(unconfirmed.confirmation_required, true);
    });

    // ── 11. Transaction Rollback on Failure ───────────────────────────────────
    it('11. Rolls back multi-step DB writes atomically when a failure happens mid-transaction', async () => {
        // Attempting to receive a grey roll with duplicate roll_code AFTER inserting row triggers rollback
        const dupRollRes = await api('POST', '/api/weaving/rolls', tokenStaff1, {
            production_order_id: order1Id,
            roll_code: `GR1-${nonce}`, // duplicate!
            measured_length: 33,
        });
        assert.equal(dupRollRes.status, 409);

        const orphanCheck = await pool.query(
            `SELECT roll_id FROM weaving_grey_rolls WHERE organization_id = ? AND measured_length = 33 AND production_order_id = ?`,
            [org1Id, order1Id]
        );
        assert.equal(orphanCheck.length, 0);

        // Direct service transaction rollback verification
        await assert.rejects(async () => {
            await withTransaction(pool, async (conn) => {
                await conn.query(
                    `INSERT INTO weaving_cost_entries (organization_id, production_order_id, cost_type, amount, incurred_date)
                     VALUES (?, ?, 'other', 777.77, CURDATE())`,
                    [org1Id, order1Id]
                );
                throw new WeavingError('Simulated mid-tx abort', 500);
            });
        }, /Simulated mid-tx abort/);

        const costCheck = await pool.query(
            `SELECT cost_entry_id FROM weaving_cost_entries WHERE organization_id = ? AND production_order_id = ? AND amount = 777.77`,
            [org1Id, order1Id]
        );
        assert.equal(costCheck.length, 0);
    });

    // ── 12. Explainable Costing & Variance ────────────────────────────────────
    it('12. Computes explainable yarn + conversion costing, yield/waste, and surfaces missing cost inputs clearly', async () => {
        // Before conversion costs are added, costing must flag unpriced weft lot + missing labor/overhead
        const c1 = await api('GET', `/api/weaving/orders/${order1Id}/costing`, tokenOwner1);
        assert.equal(c1.status, 200);
        const cost1 = c1.data.costing;
        // Warp net issued = 30 - 5 = 25 kg @ 300 = 7500
        assert.equal(cost1.yarn.actual_warp_net, 25);
        assert.equal(cost1.yarn.actual_weft_net, 20);
        assert.equal(cost1.yarn.total_yarn_cost, 7500);
        assert.ok(cost1.yarn.lots_missing_cost.includes(`LOT-F-${nonce}`));
        assert.equal(cost1.totals.cost_basis_complete, false);
        assert.ok(cost1.totals.missing_cost_components.includes('labor'));
        assert.ok(cost1.totals.missing_cost_components.includes('overhead'));

        // Record actual labor + overhead entries
        const addLabor = await api('POST', `/api/weaving/orders/${order1Id}/cost-entries`, tokenOwner1, {
            cost_type: 'labor',
            amount: 1200,
            description: 'Weaver shift wages',
        });
        assert.equal(addLabor.status, 201);

        const addOh = await api('POST', `/api/weaving/orders/${order1Id}/cost-entries`, tokenOwner1, {
            cost_type: 'overhead',
            amount: 800,
            description: 'Loom shed power & sizing overhead',
        });
        assert.equal(addOh.status, 201);
        const updatedCost = addOh.data.costing;
        assert.equal(updatedCost.conversion_costs.total_conversion_cost, 2000);
        // 7500 + 2000 = 9500 across 125m received rolls (60 + 40 + 25) -> 76.00/m
        assert.equal(updatedCost.totals.total_recorded_cost, 9500);
        assert.equal(updatedCost.received_roll_qty, 125);
        assert.equal(updatedCost.totals.cost_per_output_unit, 76);
        assert.ok(updatedCost.yield_and_waste.output_per_yarn_unit > 0);
        // Unpriced weft lot still surfaced transparently!
        assert.equal(updatedCost.totals.cost_basis_complete, false);
    });
});
