// backend/tests/weavingPilotReadiness.test.js
// Verifies P0/P1/P2 audit fixes for controlled mill pilot readiness.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import app from '../server.js';
import pool from '../db.js';
import config from '../config.js';
import { runWithTenant } from '../tenantContext.js';
import { inventoryTools } from '../agents/tools/inventoryTools.js';

describe('Weaving Pilot Readiness & Audit Fixes', () => {
    let server;
    let baseUrl;
    const nonce = Date.now();
    const orgId = 1;

    let ownerId;
    let staffId;
    let tokenOwner;
    let tokenStaff;

    let supplierId;
    let poId;
    let warpSpecId;
    let weftSpecId;
    let lot1Id;
    let qLotId;
    let constId;
    let loom1Id;
    let loom2Id;
    let orderId;
    let order2Id;
    let beam1Id;
    let beam2Id;
    let coneWeftSpecId;
    let coneWeftLotId;
    let mixedConstId;
    let mixedOrderId;
    let rollHoldId;
    let rollUninspId;
    let holdThanId;
    let txIds = [];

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
                baseUrl = `http://127.0.0.1:${port(server)}`;
                resolve();
            });
        });
        function port(s) { return s.address().port; }

        const mkUser = async (uname, dbRole, orgRole) => {
            const r = await pool.query(
                `INSERT INTO users (username, password, email, role, organization_id)
                 VALUES (?, 'test_hash', ?, ?, ?)`,
                [`${uname}_${nonce}`, `${uname}_${nonce}@test.local`, dbRole, orgId]
            );
            const uid = Number(r.insertId);
            await pool.query(
                `INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, ?)`,
                [orgId, uid, orgRole]
            );
            return uid;
        };

        ownerId = await mkUser('pr_owner', 'admin', 'owner');
        staffId = await mkUser('pr_staff', 'user', 'staff');
        tokenOwner = jwt.sign({ user_id: ownerId, username: `pr_owner_${nonce}`, role: 'owner', org_id: orgId }, config.auth.jwtSecret, { expiresIn: '2h' });
        tokenStaff = jwt.sign({ user_id: staffId, username: `pr_staff_${nonce}`, role: 'staff', org_id: orgId }, config.auth.jwtSecret, { expiresIn: '2h' });

        const sRes = await pool.query(
            `INSERT INTO suppliers (organization_id, supplier_name) VALUES (?, ?)`,
            [orgId, `Pilot Yarn Mill ${nonce}`]
        );
        supplierId = Number(sRes.insertId);

        const poRes = await pool.query(
            `INSERT INTO purchase_orders (organization_id, po_number, supplier_id, fabric_category, expected_rolls, expected_meters, expected_cost, status)
             VALUES (?, ?, ?, 'Cotton Yarn', 10, 500, 15000, 'ordered')`,
            [orgId, `PO-PR-${nonce}`, supplierId]
        );
        poId = Number(poRes.insertId);
    });

    after(async () => {
        try {
            await pool.query(
                `DELETE FROM app_settings WHERE organization_id = ? AND setting_key IN ('weaving_sell_uninspected', 'weaving_allow_concurrent_beam', 'weaving_allow_complete_with_hold')`,
                [orgId]
            ).catch(() => {});
            for (const tid of txIds) {
                await pool.query('DELETE FROM transactions WHERE transaction_id = ?', [tid]).catch(() => {});
            }
            if (holdThanId) {
                await pool.query('DELETE FROM transactions WHERE than_id = ?', [holdThanId]).catch(() => {});
                await pool.query('DELETE FROM inventory_movements WHERE than_id = ?', [holdThanId]).catch(() => {});
                await pool.query('UPDATE weaving_grey_rolls SET than_id = NULL WHERE than_id = ?', [holdThanId]).catch(() => {});
                await pool.query('DELETE FROM thans WHERE than_id = ?', [holdThanId]).catch(() => {});
            }
            await pool.query('DELETE FROM weaving_roll_inspections WHERE roll_id IN (?, ?)', [rollHoldId || -1, rollUninspId || -1]).catch(() => {});
            await pool.query('DELETE FROM weaving_grey_rolls WHERE roll_id IN (?, ?)', [rollHoldId || -1, rollUninspId || -1]).catch(() => {});
            await pool.query('DELETE FROM weaving_cost_entries WHERE production_order_id IN (?, ?, ?)', [orderId || -1, order2Id || -1, mixedOrderId || -1]).catch(() => {});
            await pool.query('DELETE FROM yarn_movements WHERE yarn_lot_id IN (?, ?, ?)', [lot1Id || -1, qLotId || -1, coneWeftLotId || -1]).catch(() => {});
            await pool.query('DELETE FROM weaving_shift_entries WHERE production_order_id IN (?, ?, ?)', [orderId || -1, order2Id || -1, mixedOrderId || -1]).catch(() => {});
            await pool.query('DELETE FROM weaving_beams WHERE beam_id IN (?, ?)', [beam1Id || -1, beam2Id || -1]).catch(() => {});
            await pool.query('DELETE FROM weaving_production_orders WHERE production_order_id IN (?, ?, ?)', [orderId || -1, order2Id || -1, mixedOrderId || -1]).catch(() => {});
            await pool.query('DELETE FROM fabric_constructions WHERE construction_id IN (?, ?)', [constId || -1, mixedConstId || -1]).catch(() => {});
            await pool.query('DELETE FROM yarn_lots WHERE yarn_lot_id IN (?, ?, ?)', [lot1Id || -1, qLotId || -1, coneWeftLotId || -1]).catch(() => {});
            await pool.query('DELETE FROM yarn_specs WHERE yarn_spec_id IN (?, ?, ?)', [warpSpecId || -1, weftSpecId || -1, coneWeftSpecId || -1]).catch(() => {});
            await pool.query('DELETE FROM weaving_looms WHERE loom_id IN (?, ?)', [loom1Id || -1, loom2Id || -1]).catch(() => {});
            if (poId) await pool.query('DELETE FROM purchase_orders WHERE po_id = ?', [poId]).catch(() => {});
            if (supplierId) await pool.query('DELETE FROM suppliers WHERE supplier_id = ?', [supplierId]).catch(() => {});
            for (const uid of [ownerId, staffId]) {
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

    it('1. Supports PO-linked yarn lots, blocks planned/mismatched-loom shifts, and enforces wastage + quarantine override', async () => {
        warpSpecId = (await api('POST', '/api/weaving/yarn-specs', tokenOwner, {
            spec_code: `PRW-${nonce}`,
            yarn_name: 'Pilot 30s Warp',
            yarn_count: '30s',
            unit: 'kg',
        })).data.spec.yarn_spec_id;

        weftSpecId = (await api('POST', '/api/weaving/yarn-specs', tokenOwner, {
            spec_code: `PRF-${nonce}`,
            yarn_name: 'Pilot 30s Weft',
            yarn_count: '30s',
            unit: 'kg',
        })).data.spec.yarn_spec_id;

        const lotRes = await api('POST', '/api/weaving/yarn-lots', tokenStaff, {
            yarn_spec_id: warpSpecId,
            supplier_id: supplierId,
            po_id: poId,
            lot_code: `LOT-PO-${nonce}`,
            received_qty: 100,
            unit_cost: 200,
        });
        assert.equal(lotRes.status, 201);
        lot1Id = lotRes.data.lot.yarn_lot_id;

        qLotId = (await api('POST', '/api/weaving/yarn-lots', tokenStaff, {
            yarn_spec_id: weftSpecId,
            lot_code: `LOT-QPO-${nonce}`,
            received_qty: 50,
            unit_cost: 180,
            quality_status: 'quarantine',
        })).data.lot.yarn_lot_id;

        // Construction WITHOUT product_id (to verify LEFT JOIN products in AI inventoryTools!)
        constId = (await api('POST', '/api/weaving/constructions', tokenOwner, {
            construction_code: `PR-SORT-${nonce}`,
            construction_name: 'Pilot Grey Sheeting',
            warp_yarn_spec_id: warpSpecId,
            weft_yarn_spec_id: weftSpecId,
            target_width_inches: 58,
        })).data.construction.construction_id;

        loom1Id = (await api('POST', '/api/weaving/looms', tokenOwner, { loom_code: `PL1-${nonce}`, loom_name: 'Pilot Loom 1' })).data.loom.loom_id;
        loom2Id = (await api('POST', '/api/weaving/looms', tokenOwner, { loom_code: `PL2-${nonce}`, loom_name: 'Pilot Loom 2' })).data.loom.loom_id;

        orderId = (await api('POST', '/api/weaving/orders', tokenStaff, {
            construction_id: constId,
            planned_qty: 100,
            loom_id: loom1Id,
            status: 'planned',
        })).data.order.production_order_id;

        // Cannot log shift while order is still 'planned'
        const plannedShift = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: orderId,
            loom_id: loom1Id,
            operator_name: 'Op A',
            produced_qty: 10,
        });
        assert.equal(plannedShift.status, 409);

        await api('POST', `/api/weaving/orders/${orderId}/transition`, tokenStaff, { target_status: 'released' });

        // Mismatched loom rejected 409
        const badLoomShift = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: orderId,
            loom_id: loom2Id,
            operator_name: 'Op A',
            produced_qty: 10,
        });
        assert.equal(badLoomShift.status, 409);

        // Issue warp + owner quarantine override weft + owner wastage adjustment
        assert.equal((await api('POST', '/api/weaving/yarn/issue', tokenStaff, {
            yarn_lot_id: lot1Id,
            production_order_id: orderId,
            quantity: 20,
            unit: 'kg',
        })).status, 201);

        assert.equal((await api('POST', '/api/weaving/yarn/issue', tokenOwner, {
            yarn_lot_id: qLotId,
            production_order_id: orderId,
            quantity: 10,
            unit: 'kg',
            allow_quarantine_override: true,
        })).status, 201);

        assert.equal((await api('POST', '/api/weaving/yarn/adjust', tokenOwner, {
            yarn_lot_id: lot1Id,
            production_order_id: orderId,
            quantity_delta: -5,
            movement_type: 'wastage',
            reason: 'Warp beam knotting wastage',
        })).status, 201);

        // Shift entry with explicit consumed yarn
        const goodShift = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: orderId,
            loom_id: loom1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Op A',
            produced_qty: 60,
            warp_consumed_qty: 22,
            weft_consumed_qty: 10,
            waste_qty: 3,
        });
        assert.equal(goodShift.status, 201);
    });

    it('2. Blocks non-sellable grey rolls from Cut-Piece Bundles & AI search, syncs reinspected length & cost, and checks reconciliation + completion guard', async () => {
        const r1 = await api('POST', '/api/weaving/rolls', tokenStaff, {
            production_order_id: orderId,
            roll_code: `PGR1-${nonce}`,
            measured_length: 50,
        });
        assert.equal(r1.status, 201);
        rollHoldId = r1.data.roll.roll_id;

        const r2 = await api('POST', '/api/weaving/rolls', tokenStaff, {
            production_order_id: orderId,
            roll_code: `PGR2-${nonce}`,
            measured_length: 10,
        });
        assert.equal(r2.status, 201);
        rollUninspId = r2.data.roll.roll_id;

        // Inspect Roll 1 -> HOLD (creates reserved than)
        const holdRes = await api('POST', `/api/weaving/rolls/${rollHoldId}/inspect`, tokenStaff, {
            inspector_name: 'QC 1',
            grade: 'B',
            disposition: 'hold',
        });
        assert.equal(holdRes.status, 201);
        holdThanId = holdRes.data.roll.than_id;

        // Cut-piece bundle MUST reject held roll (409)
        const badBundle = await api('POST', '/api/operations/bundles', tokenOwner, {
            bundle_name: `Held Bundle ${nonce}`,
            than_ids: [holdThanId],
        });
        assert.equal(badBundle.status, 409);

        // AI search_product_stock MUST NOT show held roll
        const searchTool = inventoryTools.find((t) => t.name === 'search_product_stock');
        const heldSearch = await runWithTenant({ orgId, userId: ownerId, role: 'owner' }, () =>
            searchTool.execute({ search_term: `PGR1-${nonce}` }, pool)
        );
        assert.equal(heldSearch.count, 0);

        // Add conversion cost AFTER initial receipt, then reinspect Roll 1 with updated measured_qty = 45 -> accepted
        assert.equal((await api('POST', `/api/weaving/orders/${orderId}/cost-entries`, tokenOwner, {
            cost_type: 'labor',
            amount: 600,
        })).status, 201);

        const accRes = await api('POST', `/api/weaving/rolls/${rollHoldId}/inspect`, tokenStaff, {
            inspector_name: 'QC Lead',
            measured_qty: 45,
            grade: 'A',
            disposition: 'accepted',
        });
        assert.equal(accRes.status, 201);
        assert.equal(Number(accRes.data.roll.than_remaining_stock), 45);

        const [thanRow] = await pool.query('SELECT meter_length, remaining_stock, cost_per_meter, status FROM thans WHERE than_id = ?', [holdThanId]);
        assert.equal(Number(thanRow.meter_length), 45);
        assert.equal(Number(thanRow.remaining_stock), 45);
        assert.equal(thanRow.status, 'available');
        // Warp: 20*200 = 4000 + wastage 5*200 = 1000 + Weft qLot: 10*180 = 1800 + labor: 600 = 7400 over 55m (45+10) = 134.55/m
        assert.equal(Number(thanRow.cost_per_meter), 134.55);

        // Accepted grey roll with product_id=NULL IS now discoverable via AI search_product_stock (LEFT JOIN fix!)
        const accSearch = await runWithTenant({ orgId, userId: ownerId, role: 'owner' }, () =>
            searchTool.execute({ search_term: `PGR1-${nonce}` }, pool)
        );
        assert.equal(accSearch.count, 1);

        // Sell 20m of accepted than, then ensure reinspection cannot reduce length below 20m sold!
        const sale = await api('POST', '/api/transactions', tokenOwner, {
            than_id: holdThanId,
            quantity: 20,
            price: 180,
            generate_invoice: false,
        });
        assert.equal(sale.status, 201);
        txIds.push(sale.data.transaction_id);

        const shrinkFail = await api('POST', `/api/weaving/rolls/${rollHoldId}/inspect`, tokenStaff, {
            inspector_name: 'QC Lead',
            measured_qty: 15,
            grade: 'B',
            disposition: 'hold',
        });
        assert.equal(shrinkFail.status, 409);

        // Order cannot complete while r2 is still 'uninspected'
        const compBlock = await api('POST', `/api/weaving/orders/${orderId}/transition`, tokenStaff, {
            target_status: 'completed',
        });
        assert.equal(compBlock.status, 409);

        // Inspect r2 -> accepted, then reconciliation reflects exact funnel & order completes cleanly
        assert.equal((await api('POST', `/api/weaving/rolls/${rollUninspId}/inspect`, tokenStaff, {
            inspector_name: 'QC Lead',
            grade: 'A',
            disposition: 'accepted',
        })).status, 201);
        const [r2Row] = await pool.query('SELECT than_id FROM weaving_grey_rolls WHERE roll_id = ?', [rollUninspId]);
        if (r2Row?.than_id) {
            await pool.query('DELETE FROM inventory_movements WHERE than_id = ?', [r2Row.than_id]).catch(() => {});
            await pool.query('UPDATE weaving_grey_rolls SET than_id = NULL WHERE roll_id = ?', [rollUninspId]).catch(() => {});
            await pool.query('DELETE FROM thans WHERE than_id = ?', [r2Row.than_id]).catch(() => {});
        }

        const recon = await api('GET', `/api/weaving/orders/${orderId}/reconciliation`, tokenStaff);
        assert.equal(recon.status, 200);
        assert.equal(recon.data.reconciliation.yarn_reconciliation.units_comparable, true);
        assert.equal(recon.data.reconciliation.yarn_reconciliation.store_gross_issued, 30);
        assert.equal(recon.data.reconciliation.yarn_reconciliation.store_adjustment_wastage_net, 5);
        assert.equal(recon.data.reconciliation.yarn_reconciliation.store_net_consumed, 35);
        assert.equal(recon.data.reconciliation.output_reconciliation.shift_reported_produced, 60);
        assert.equal(recon.data.reconciliation.output_reconciliation.grey_rolls_received, 55);
        assert.equal(recon.data.reconciliation.output_reconciliation.shift_vs_received_delta, -5);

        // Order cannot complete while Roll 1 was placed back? Roll 1 is 'accepted', Roll 2 is 'accepted' -> completes cleanly
        const compOk = await api('POST', `/api/weaving/orders/${orderId}/transition`, tokenStaff, {
            target_status: 'completed',
        });
        assert.equal(compOk.status, 200);
        assert.equal(compOk.data.order.status, 'completed');
    });

    it('3. Enforces beam ownership (order & loom) BEFORE shift mutation, splits mixed warp/weft units in reconciliation, and enforces hold/rework completion policy', async () => {
        // Create Order 2 on Loom 2 with Beam 1 (on Order 2, Loom 2) and Beam 2 (on Order 1, Loom 1)
        const o2Res = await api('POST', '/api/weaving/orders', tokenStaff, {
            construction_id: constId,
            planned_qty: 100,
            loom_id: loom2Id,
        });
        assert.equal(o2Res.status, 201);
        order2Id = o2Res.data.order.production_order_id;
        await api('POST', `/api/weaving/orders/${order2Id}/transition`, tokenStaff, { target_status: 'released' });

        beam1Id = (await api('POST', '/api/weaving/beams', tokenStaff, {
            beam_code: `PBM1-${nonce}`,
            production_order_id: order2Id,
            loom_id: loom2Id,
            planned_length: 100,
            status: 'assigned',
        })).data.beam.beam_id;

        beam2Id = (await api('POST', '/api/weaving/beams', tokenStaff, {
            beam_code: `PBM2-${nonce}`,
            production_order_id: orderId,
            loom_id: loom1Id,
            planned_length: 100,
            status: 'assigned',
        })).data.beam.beam_id;

        // Wrong-order beam on shift entry must fail 409 and NOT mutate either beam or order
        const wrongOrderBeam = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: order2Id,
            loom_id: loom2Id,
            beam_id: beam2Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Op B',
            produced_qty: 25,
        });
        assert.equal(wrongOrderBeam.status, 409);
        const [b2Check] = await pool.query('SELECT actual_length, status FROM weaving_beams WHERE beam_id = ?', [beam2Id]);
        assert.equal(Number(b2Check.actual_length), 0);
        assert.equal(b2Check.status, 'assigned');

        // Also create an unlinked beam mounted only on loom1Id -> wrong-loom beam fails 409 BEFORE mutation
        await api('POST', `/api/weaving/beams/${beam1Id}/assign`, tokenStaff, { status: 'prepared' });
        await pool.query('UPDATE weaving_beams SET production_order_id = NULL, loom_id = ? WHERE beam_id = ?', [loom1Id, beam1Id]);
        const wrongLoomBeam = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: order2Id,
            loom_id: loom2Id,
            beam_id: beam1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Op B',
            produced_qty: 25,
        });
        assert.equal(wrongLoomBeam.status, 409);
        const [b1AfterBadLoom] = await pool.query('SELECT actual_length, status FROM weaving_beams WHERE beam_id = ?', [beam1Id]);
        assert.equal(Number(b1AfterBadLoom.actual_length), 0);

        // Mount beam1Id properly on order2Id + loom2Id and post Shift A + duplicate Shift A (no double beam increment)
        await pool.query('UPDATE weaving_beams SET production_order_id = ?, loom_id = ? WHERE beam_id = ?', [order2Id, loom2Id, beam1Id]);
        const okShift = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: order2Id,
            loom_id: loom2Id,
            beam_id: beam1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Op B',
            produced_qty: 30,
        });
        assert.equal(okShift.status, 201);

        const dupShift = await api('POST', '/api/weaving/shifts', tokenStaff, {
            production_order_id: order2Id,
            loom_id: loom2Id,
            beam_id: beam1Id,
            report_date: '2026-12-18',
            shift_name: 'A',
            operator_name: 'Op B',
            produced_qty: 15,
        });
        assert.equal(dupShift.status, 409);
        const [b1AfterDup] = await pool.query('SELECT actual_length FROM weaving_beams WHERE beam_id = ?', [beam1Id]);
        assert.equal(Number(b1AfterDup.actual_length), 30, 'Duplicate shift must not alter beam actual_length');

        // Receive & inspect a roll as 'hold' on order2 -> blocks completion until policy permits or QC clears
        const rHold2 = await api('POST', '/api/weaving/rolls', tokenStaff, {
            production_order_id: order2Id,
            roll_code: `PGR-HOLD2-${nonce}`,
            measured_length: 30,
        });
        const hRollId = rHold2.data.roll.roll_id;
        await api('POST', `/api/weaving/rolls/${hRollId}/inspect`, tokenStaff, {
            inspector_name: 'QC Lead',
            grade: 'B',
            disposition: 'hold',
        });

        const holdCompBlock = await api('POST', `/api/weaving/orders/${order2Id}/transition`, tokenStaff, {
            target_status: 'completed',
        });
        assert.equal(holdCompBlock.status, 409);
        assert.equal(holdCompBlock.data.code, 'OPEN_HOLD_REWORK_ROLLS');

        // Owner enables allow_complete_with_hold_rework -> order2 completes cleanly
        assert.equal((await api('PUT', '/api/weaving/config', tokenOwner, { allow_complete_with_hold_rework: true })).status, 200);
        const holdCompOk = await api('POST', `/api/weaving/orders/${order2Id}/transition`, tokenStaff, {
            target_status: 'completed',
        });
        assert.equal(holdCompOk.status, 200);
        assert.equal(holdCompOk.data.order.status, 'completed');

        // Clean extra roll from order2
        const [hRow] = await pool.query('SELECT than_id FROM weaving_grey_rolls WHERE roll_id = ?', [hRollId]);
        await pool.query('DELETE FROM weaving_roll_inspections WHERE roll_id = ?', [hRollId]).catch(() => {});
        if (hRow?.than_id) {
            await pool.query('DELETE FROM inventory_movements WHERE than_id = ?', [hRow.than_id]).catch(() => {});
            await pool.query('UPDATE weaving_grey_rolls SET than_id = NULL WHERE roll_id = ?', [hRollId]).catch(() => {});
            await pool.query('DELETE FROM thans WHERE than_id = ?', [hRow.than_id]).catch(() => {});
        }
        await pool.query('DELETE FROM weaving_grey_rolls WHERE roll_id = ?', [hRollId]).catch(() => {});

        // Mixed-unit costing & reconciliation: kg warp + cone weft must suppress combined qty/yield
        coneWeftSpecId = (await api('POST', '/api/weaving/yarn-specs', tokenOwner, {
            spec_code: `PRFC-${nonce}`,
            yarn_name: 'Pilot Weft Cones',
            yarn_count: '30s',
            unit: 'cone',
        })).data.spec.yarn_spec_id;

        coneWeftLotId = (await api('POST', '/api/weaving/yarn-lots', tokenStaff, {
            yarn_spec_id: coneWeftSpecId,
            lot_code: `LOT-CONE-${nonce}`,
            received_qty: 20,
            unit_cost: 400,
        })).data.lot.yarn_lot_id;

        mixedConstId = (await api('POST', '/api/weaving/constructions', tokenOwner, {
            construction_code: `PR-MIX-${nonce}`,
            construction_name: 'Mixed Unit Test Sort',
            warp_yarn_spec_id: warpSpecId,
            weft_yarn_spec_id: coneWeftSpecId,
            target_width_inches: 58,
        })).data.construction.construction_id;

        mixedOrderId = (await api('POST', '/api/weaving/orders', tokenStaff, {
            construction_id: mixedConstId,
            planned_qty: 100,
        })).data.order.production_order_id;
        await api('POST', `/api/weaving/orders/${mixedOrderId}/transition`, tokenStaff, { target_status: 'released' });

        await api('POST', '/api/weaving/yarn/issue', tokenStaff, {
            yarn_lot_id: lot1Id,
            production_order_id: mixedOrderId,
            quantity: 10,
            unit: 'kg',
        });
        await api('POST', '/api/weaving/yarn/issue', tokenStaff, {
            yarn_lot_id: coneWeftLotId,
            production_order_id: mixedOrderId,
            quantity: 4,
            unit: 'cone',
        });

        const mixRecon = await api('GET', `/api/weaving/orders/${mixedOrderId}/reconciliation`, tokenStaff);
        assert.equal(mixRecon.status, 200);
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.units_comparable, false);
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.warp.unit, 'kg');
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.warp.store_net_consumed, 10);
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.weft.unit, 'cone');
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.weft.store_net_consumed, 4);
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.store_net_consumed, null);
        assert.equal(mixRecon.data.reconciliation.yarn_reconciliation.store_vs_shift_diff, null);
    });

    it('4. Blocks unauthenticated catalog/inventory access, rejects X-Organization-Id spoofing, and hides cost/margin from dealers', async () => {
        // 4a. Unauthenticated requests must be rejected (401) even if X-Organization-Id is supplied
        for (const path of ['/api/products', '/api/products/1', `/api/inventory/search?q=PGR1-${nonce}`]) {
            const noAuth = await fetch(`${baseUrl}${path}`);
            assert.equal(noAuth.status, 401, `Expected 401 without token for ${path}`);

            const spoofedUnauth = await fetch(`${baseUrl}${path}`, {
                headers: { 'X-Organization-Id': '2' },
            });
            assert.equal(spoofedUnauth.status, 401, `Expected 401 with X-Organization-Id header for ${path}`);
        }

        // 4b. Token missing valid org_id must be rejected (401)
        const noOrgToken = jwt.sign({ user_id: ownerId, username: `pr_owner_${nonce}`, role: 'owner' }, config.auth.jwtSecret, { expiresIn: '1h' });
        const missingOrgRes = await api('GET', '/api/products', noOrgToken);
        assert.equal(missingOrgRes.status, 401);

        // 4c. Authenticated caller attempting X-Organization-Id override must receive 403
        for (const path of ['/api/products', '/api/weaving/overview']) {
            const mismatchRes = await fetch(`${baseUrl}${path}`, {
                headers: {
                    Authorization: `Bearer ${tokenOwner}`,
                    'X-Organization-Id': '999',
                },
            });
            assert.equal(mismatchRes.status, 403, `Expected 403 on mismatched X-Organization-Id for ${path}`);
        }

        // 4d. Dealer sees sellable roll without internal cost_per_meter / margin_per_meter; Owner sees both
        const tokenDealer = jwt.sign({ user_id: ownerId, username: `pr_dealer_${nonce}`, role: 'dealer', org_id: orgId }, config.auth.jwtSecret, { expiresIn: '1h' });
        const dealerSearch = await api('GET', `/api/inventory/search?q=PGR1-${nonce}`, tokenDealer);
        assert.equal(dealerSearch.status, 200);
        const dealerMatch = dealerSearch.data.find((r) => r.than_id === holdThanId);
        assert.ok(dealerMatch, 'Dealer should discover accepted sellable roll');
        assert.equal(dealerMatch.cost_per_meter, undefined);
        assert.equal(dealerMatch.margin_per_meter, undefined);

        const ownerSearch = await api('GET', `/api/inventory/search?q=PGR1-${nonce}`, tokenOwner);
        assert.equal(ownerSearch.status, 200);
        const ownerMatch = ownerSearch.data.find((r) => r.than_id === holdThanId);
        assert.ok(ownerMatch);
        assert.equal(Number(ownerMatch.cost_per_meter), 134.55);

        // 4e. Weaving overview endpoint returns HTTP 200 with loom, WIP & policy summaries
        const overviewRes = await api('GET', '/api/weaving/overview', tokenOwner);
        assert.equal(overviewRes.status, 200);
        assert.ok(typeof overviewRes.data.looms?.total === 'number');
        assert.ok(overviewRes.data.policy);
    });
});
