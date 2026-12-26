// backend/services/weaving/weavingRollQcService.js
// Grey-fabric roll receipt, quality inspection history & grading, disposition-driven
// sellability sync to `thans` + `inventory_movements`, and explainable actual costing & variance.

import { recordAudit } from '../auditService.js';
import { invalidatePortalCaches } from '../cacheInvalidation.js';
import { lengthToMeters, lengthFromMeters, rateToPerMeter } from '../units.js';
import {
    WeavingError,
    withTransaction,
    assertPositiveNumber,
    assertNonNegativeNumber,
    toDateOnly,
    roundNum,
    getWeavingPolicy,
} from './weavingCommon.js';

const VALID_DISPOSITIONS = new Set(['accepted', 'hold', 'rework', 'rejected']);
const VALID_GRADES = new Set(['A', 'B', 'C', 'Reject']);
const VALID_COST_TYPES = new Set(['labor', 'overhead', 'power', 'sizing', 'other']);

function targetThanStatusForRoll(inspectionStatus, sellUninspected) {
    if (inspectionStatus === 'accepted') return 'available';
    if (inspectionStatus === 'uninspected') return sellUninspected ? 'available' : null;
    if (inspectionStatus === 'hold' || inspectionStatus === 'rework') return 'reserved';
    if (inspectionStatus === 'rejected') return 'damaged';
    return null;
}

export async function computeOrderCosting(conn, orgId, orderId) {
    const [order] = await conn.query(
        `SELECT wpo.*,
                fc.construction_code, fc.construction_name, fc.warp_qty_per_output, fc.weft_qty_per_output,
                fc.warp_yarn_spec_id, fc.weft_yarn_spec_id, fc.product_id,
                fc.target_width_inches, fc.target_gsm,
                wy.unit AS warp_unit, fy.unit AS weft_unit
         FROM weaving_production_orders wpo
         JOIN fabric_constructions fc
           ON fc.construction_id = wpo.construction_id AND fc.organization_id = wpo.organization_id
         JOIN yarn_specs wy
           ON wy.yarn_spec_id = fc.warp_yarn_spec_id AND wy.organization_id = fc.organization_id
         JOIN yarn_specs fy
           ON fy.yarn_spec_id = fc.weft_yarn_spec_id AND fy.organization_id = fc.organization_id
         WHERE wpo.production_order_id = ? AND wpo.organization_id = ?`,
        [orderId, orgId]
    );
    if (!order) throw new WeavingError('Production order not found in organization', 404);

    const yarnMovements = await conn.query(
        `SELECT ym.yarn_lot_id, ym.movement_type, ym.quantity, ym.unit, ym.unit_cost,
                yl.lot_code, yl.yarn_spec_id, yl.unit_cost AS lot_unit_cost
         FROM yarn_movements ym
         JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
         WHERE ym.organization_id = ? AND ym.production_order_id = ?`,
        [orgId, orderId]
    );

    let netWarpQty = 0;
    let netWeftQty = 0;
    let netOtherYarnQty = 0;
    let adjustmentWastageNet = 0;
    let totalYarnCost = 0;
    const missingCostLots = new Set();
    const byLot = new Map();

    for (const m of yarnMovements) {
        if (!['issue', 'return', 'adjustment', 'wastage'].includes(m.movement_type)) continue;

        const qtyDelta = m.movement_type === 'issue' ? Number(m.quantity) : -Number(m.quantity);
        if (m.movement_type === 'adjustment' || m.movement_type === 'wastage') {
            adjustmentWastageNet += qtyDelta;
        }
        if (Number(m.yarn_spec_id) === Number(order.warp_yarn_spec_id)) {
            netWarpQty += qtyDelta;
        } else if (Number(m.yarn_spec_id) === Number(order.weft_yarn_spec_id)) {
            netWeftQty += qtyDelta;
        } else {
            netOtherYarnQty += qtyDelta;
        }

        const effectiveUnitCost = m.unit_cost !== null ? Number(m.unit_cost) : (m.lot_unit_cost !== null ? Number(m.lot_unit_cost) : null);
        if (effectiveUnitCost === null) {
            missingCostLots.add(m.lot_code);
        } else {
            totalYarnCost += qtyDelta * effectiveUnitCost;
        }

        const entry = byLot.get(m.yarn_lot_id) || {
            yarn_lot_id: m.yarn_lot_id,
            lot_code: m.lot_code,
            unit: m.unit,
            net_qty: 0,
            unit_cost: effectiveUnitCost,
            net_cost: 0,
        };
        entry.net_qty = roundNum(entry.net_qty + qtyDelta, 3);
        if (effectiveUnitCost !== null) {
            entry.net_cost = roundNum(entry.net_cost + qtyDelta * effectiveUnitCost, 2);
        }
        byLot.set(m.yarn_lot_id, entry);
    }

    const costEntries = await conn.query(
        `SELECT * FROM weaving_cost_entries
         WHERE organization_id = ? AND production_order_id = ?
         ORDER BY incurred_date DESC, cost_entry_id DESC`,
        [orgId, orderId]
    );

    const conversionByType = { labor: 0, overhead: 0, power: 0, sizing: 0, other: 0 };
    let totalConversionCost = 0;
    for (const c of costEntries) {
        const amt = Number(c.amount || 0);
        conversionByType[c.cost_type] = roundNum((conversionByType[c.cost_type] || 0) + amt, 2);
        totalConversionCost += amt;
    }

    const [rollAgg] = await conn.query(
        `SELECT
            COUNT(*) AS roll_count,
            COALESCE(SUM(measured_length), 0) AS total_received_length,
            COALESCE(SUM(CASE WHEN inspection_status = 'accepted' THEN measured_length ELSE 0 END), 0) AS accepted_length,
            COALESCE(SUM(CASE WHEN inspection_status = 'rejected' THEN measured_length ELSE 0 END), 0) AS rejected_length,
            COALESCE(SUM(COALESCE(weight_kg, 0)), 0) AS total_weight_kg
         FROM weaving_grey_rolls
         WHERE organization_id = ? AND production_order_id = ?`,
        [orgId, orderId]
    );

    const [shiftAgg] = await conn.query(
        `SELECT
            COALESCE(SUM(produced_qty), 0) AS shift_produced_qty,
            COALESCE(SUM(waste_qty), 0) AS total_waste_qty,
            COALESCE(SUM(downtime_minutes), 0) AS total_downtime_minutes
         FROM weaving_shift_entries
         WHERE organization_id = ? AND production_order_id = ?`,
        [orgId, orderId]
    );

    const warpUnit = order.warp_unit || 'kg';
    const weftUnit = order.weft_unit || 'kg';
    const unitsComparable = warpUnit === weftUnit && Math.abs(netOtherYarnQty) < 1e-6;
    const netTotalYarn = unitsComparable ? roundNum(netWarpQty + netWeftQty, 3) : null;
    const totalReceivedLength = roundNum(rollAgg?.total_received_length || 0, 2);
    const acceptedLength = roundNum(rollAgg?.accepted_length || 0, 2);
    const rejectedLength = roundNum(rollAgg?.rejected_length || 0, 2);
    const shiftProducedQty = roundNum(shiftAgg?.shift_produced_qty || 0, 2);
    const outputBasisQty = totalReceivedLength > 0 ? totalReceivedLength : shiftProducedQty;

    const totalRecordedCost = roundNum(totalYarnCost + totalConversionCost, 2);
    const costPerUnit = outputBasisQty > 0 && totalRecordedCost > 0 ? roundNum(totalRecordedCost / outputBasisQty, 2) : null;
    const costPerAcceptedUnit = acceptedLength > 0 && totalRecordedCost > 0 ? roundNum(totalRecordedCost / acceptedLength, 2) : null;

    const hasYarnActivity = roundNum(netWarpQty + netWeftQty + netOtherYarnQty, 3) > 0;
    const missingComponents = [];
    if (!hasYarnActivity) missingComponents.push('yarn_issues');
    if (missingCostLots.size > 0) missingComponents.push(`yarn_unit_cost_missing_for_lots:${[...missingCostLots].join(',')}`);
    if (conversionByType.labor === 0) missingComponents.push('labor');
    if (conversionByType.overhead === 0) missingComponents.push('overhead');
    if (outputBasisQty <= 0) missingComponents.push('produced_or_received_output');

    return {
        production_order_id: order.production_order_id,
        order_number: order.order_number,
        unit: order.unit,
        warp_yarn_spec_id: order.warp_yarn_spec_id,
        weft_yarn_spec_id: order.weft_yarn_spec_id,
        planned_qty: Number(order.planned_qty),
        produced_qty: shiftProducedQty,
        received_roll_qty: totalReceivedLength,
        accepted_roll_qty: acceptedLength,
        rejected_roll_qty: rejectedLength,
        roll_count: Number(rollAgg?.roll_count || 0),
        total_weight_kg: roundNum(rollAgg?.total_weight_kg || 0, 3),
        yarn: {
            warp_unit: warpUnit,
            weft_unit: weftUnit,
            units_comparable: unitsComparable,
            unit_comparison_note: unitsComparable
                ? `Warp & weft both use "${warpUnit}"`
                : `Mixed units (warp: "${warpUnit}", weft: "${weftUnit}") — combined physical qty/yield suppressed; use per-stream warp & weft metrics and currency costs.`,
            planned_warp_estimate: Number(order.planned_warp_qty),
            planned_weft_estimate: Number(order.planned_weft_qty),
            actual_warp_net: roundNum(netWarpQty, 3),
            actual_weft_net: roundNum(netWeftQty, 3),
            actual_other_net: roundNum(netOtherYarnQty, 3),
            actual_adjustment_wastage_net: roundNum(adjustmentWastageNet, 3),
            actual_total_net: netTotalYarn,
            warp_variance: roundNum(netWarpQty - Number(order.planned_warp_qty), 3),
            weft_variance: roundNum(netWeftQty - Number(order.planned_weft_qty), 3),
            total_yarn_cost: roundNum(totalYarnCost, 2),
            by_lot: [...byLot.values()],
            lots_missing_cost: [...missingCostLots],
        },
        yield_and_waste: {
            units_comparable: unitsComparable,
            output_per_warp_unit: netWarpQty > 0 && outputBasisQty > 0 ? roundNum(outputBasisQty / netWarpQty, 3) : null,
            output_per_weft_unit: netWeftQty > 0 && outputBasisQty > 0 ? roundNum(outputBasisQty / netWeftQty, 3) : null,
            output_per_yarn_unit: unitsComparable && netTotalYarn > 0 && outputBasisQty > 0 ? roundNum(outputBasisQty / netTotalYarn, 3) : null,
            reported_waste_qty: roundNum(shiftAgg?.total_waste_qty || 0, 3),
            waste_pct_of_yarn: unitsComparable && netTotalYarn > 0 ? roundNum((Number(shiftAgg?.total_waste_qty || 0) / netTotalYarn) * 100, 2) : null,
            total_downtime_minutes: Number(shiftAgg?.total_downtime_minutes || 0),
        },
        conversion_costs: {
            by_type: conversionByType,
            total_conversion_cost: roundNum(totalConversionCost, 2),
            entries: costEntries.map((c) => ({ ...c, incurred_date: toDateOnly(c.incurred_date, false) })),
        },
        totals: {
            total_recorded_cost: totalRecordedCost,
            cost_per_output_unit: costPerUnit,
            cost_per_accepted_unit: costPerAcceptedUnit,
            output_basis: totalReceivedLength > 0 ? 'received_rolls' : 'shift_reported',
            cost_basis_complete: missingComponents.length === 0,
            missing_cost_components: missingComponents,
        },
    };
}

async function syncRollToThan(conn, orgId, rollId) {
    const [roll] = await conn.query(
        `SELECT wgr.*,
                wpo.order_number, wpo.target_selling_price,
                fc.construction_code, fc.construction_name, fc.target_width_inches, fc.target_gsm, fc.product_id AS const_product_id
         FROM weaving_grey_rolls wgr
         JOIN weaving_production_orders wpo ON wpo.production_order_id = wgr.production_order_id AND wpo.organization_id = wgr.organization_id
         JOIN fabric_constructions fc ON fc.construction_id = wgr.construction_id AND fc.organization_id = wgr.organization_id
         WHERE wgr.roll_id = ? AND wgr.organization_id = ? FOR UPDATE`,
        [rollId, orgId]
    );
    if (!roll) return null;

    // `thans` is metres only; the roll keeps the order's own unit.
    const stockLength = lengthToMeters(roll.measured_length, roll.unit);
    const stockCost = rateToPerMeter(roll.unit_cost_snapshot, roll.unit);

    const policy = await getWeavingPolicy(conn, orgId);
    const targetStatus = targetThanStatusForRoll(roll.inspection_status, policy.sell_uninspected_grey);

    if (roll.than_id) {
        const [existingThan] = await conn.query(
            `SELECT than_id, meter_length, remaining_stock, status
             FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
            [roll.than_id, orgId]
        );
        if (existingThan) {
            const soldMeters = Math.max(
                0,
                roundNum(Number(existingThan.meter_length) - Number(existingThan.remaining_stock), 2)
            );
            const nextLength = stockLength;
            if (nextLength + 1e-6 < soldMeters) {
                throw new WeavingError(
                    `Cannot adjust roll "${roll.roll_code}" length to ${nextLength} m: ${soldMeters} m already sold/deducted in warehouse stock`,
                    409,
                    'ROLL_ALREADY_PARTIALLY_SOLD'
                );
            }
            const nextRemaining = roundNum(nextLength - soldMeters, 2);
            let resolvedStatus = targetStatus || existingThan.status;
            if (resolvedStatus === 'available' && nextRemaining <= 0) {
                resolvedStatus = 'sold_out';
            }
            await conn.query(
                `UPDATE thans
                 SET status = ?,
                     meter_length = ?,
                     remaining_stock = ?,
                     is_remnant = ?,
                     cost_per_meter = COALESCE(?, cost_per_meter),
                     warehouse_location = COALESCE(?, warehouse_location)
                 WHERE than_id = ? AND organization_id = ?`,
                [
                    resolvedStatus,
                    nextLength,
                    nextRemaining,
                    nextLength > 0 && nextLength < 3 ? 1 : 0,
                    stockCost,
                    roll.warehouse_location,
                    roll.than_id,
                    orgId,
                ]
            );
        }
        return roll.than_id;
    }

    if (!targetStatus) {
        return null;
    }

    const costPerMeter = stockCost ?? 0;
    const sellingPrice = rateToPerMeter(roll.target_selling_price, roll.unit) ?? costPerMeter;
    const productId = roll.product_id || roll.const_product_id || null;

    const insThan = await conn.query(
        `INSERT INTO thans
            (organization_id, than_code, bale_id, product_id, fabric_type, color, design, gsm,
             shade_lot, width_inches, shrinkage_pct, finish_type, is_remnant,
             meter_length, cost_per_meter, selling_price, remaining_stock, warehouse_location,
             movement_speed, status, stock_source, weaving_roll_id)
         VALUES (?, ?, NULL, ?, ?, 'Grey / Loom-State', ?, ?, ?, ?, NULL, 'Grey (Unfinished)', ?, ?, ?, ?, ?, ?, 'new', ?, 'weaving_grey', ?)`,
        [
            orgId,
            roll.roll_code,
            productId,
            roll.construction_name,
            roll.construction_code,
            roll.target_gsm ? Math.round(Number(roll.target_gsm)) : null,
            roll.order_number,
            roll.target_width_inches,
            stockLength < 3 ? 1 : 0,
            stockLength,
            costPerMeter,
            sellingPrice,
            stockLength,
            roll.warehouse_location || 'GREY_STORE',
            targetStatus,
            roll.roll_id,
        ]
    );
    const than_id = Number(insThan.insertId);

    await conn.query(
        'UPDATE weaving_grey_rolls SET than_id = ? WHERE roll_id = ? AND organization_id = ?',
        [than_id, roll.roll_id, orgId]
    );

    await conn.query(
        `INSERT INTO inventory_movements
            (organization_id, than_id, movement_type, quantity, from_location, to_location,
             reference_type, reference_id, notes)
         VALUES (?, ?, 'stock_in', ?, 'WEAVING_FLOOR', ?, 'weaving_roll', ?, ?)`,
        [
            orgId,
            than_id,
            stockLength,
            roll.warehouse_location || 'GREY_STORE',
            roll.roll_id,
            `Grey fabric roll ${roll.roll_code} from ${roll.order_number} (${roll.inspection_status})`,
        ]
    );

    return than_id;
}

export async function receiveGreyRoll(pool, orgId, payload, actor = {}) {
    const production_order_id = Number(payload.production_order_id);
    const measured_length = assertPositiveNumber(payload.measured_length, 'measured_length');
    const weight_kg =
        payload.weight_kg !== undefined && payload.weight_kg !== null && payload.weight_kg !== ''
            ? assertPositiveNumber(payload.weight_kg, 'weight_kg')
            : null;
    const loom_id = payload.loom_id ? Number(payload.loom_id) : null;
    const beam_id = payload.beam_id ? Number(payload.beam_id) : null;
    const shift_entry_id = payload.shift_entry_id ? Number(payload.shift_entry_id) : null;
    const warehouse_location = payload.warehouse_location ? String(payload.warehouse_location).trim() : 'GREY_STORE';

    if (!Number.isInteger(production_order_id) || production_order_id <= 0) {
        throw new WeavingError('production_order_id is required', 400);
    }

    const idempotency_key = payload.idempotency_key ? String(payload.idempotency_key).trim().slice(0, 100) : null;

    return withTransaction(pool, async (conn) => {
        const [order] = await conn.query(
            `SELECT wpo.*, fc.product_id AS const_product_id
             FROM weaving_production_orders wpo
             JOIN fabric_constructions fc ON fc.construction_id = wpo.construction_id AND fc.organization_id = wpo.organization_id
             WHERE wpo.production_order_id = ? AND wpo.organization_id = ? FOR UPDATE`,
            [production_order_id, orgId]
        );
        if (!order) throw new WeavingError('Production order not found in organization', 404);
        if (idempotency_key) {
            // The order row is locked, so a retry of the same tap waits here and then finds the first result.
            const [dup] = await conn.query(
                'SELECT * FROM weaving_grey_rolls WHERE organization_id = ? AND idempotency_key = ?',
                [orgId, idempotency_key]
            );
            if (dup) return { ...dup, idempotentReplay: true };
        }
        if (['draft', 'cancelled'].includes(order.status)) {
            throw new WeavingError(`Cannot receive grey roll from order in status "${order.status}"`, 409);
        }

        const resolvedLoomId = loom_id || order.loom_id || null;
        if (resolvedLoomId) {
            const [l] = await conn.query('SELECT loom_id FROM weaving_looms WHERE loom_id = ? AND organization_id = ?', [resolvedLoomId, orgId]);
            if (!l) throw new WeavingError('Loom not found in organization', 404);
        }
        if (beam_id) {
            const [b] = await conn.query('SELECT beam_id, production_order_id FROM weaving_beams WHERE beam_id = ? AND organization_id = ?', [beam_id, orgId]);
            if (!b) throw new WeavingError('Beam not found in organization', 404);
            if (b.production_order_id && Number(b.production_order_id) !== production_order_id) {
                throw new WeavingError('Beam is linked to a different production order', 400);
            }
        }
        if (shift_entry_id) {
            const [s] = await conn.query('SELECT shift_entry_id, production_order_id FROM weaving_shift_entries WHERE shift_entry_id = ? AND organization_id = ?', [shift_entry_id, orgId]);
            if (!s || Number(s.production_order_id) !== production_order_id) {
                throw new WeavingError('Shift entry not found for this production order', 404);
            }
        }

        const costing = await computeOrderCosting(conn, orgId, production_order_id);
        const unitCostSnapshot = costing.totals.cost_per_output_unit;

        const tempCode = `TMP-GR-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        const ins = await conn.query(
            `INSERT INTO weaving_grey_rolls
                (organization_id, roll_code, production_order_id, construction_id, loom_id, beam_id, shift_entry_id,
                 product_id, measured_length, weight_kg, unit, warehouse_location, inspection_status, grade,
                 unit_cost_snapshot, received_by, idempotency_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uninspected', 'pending', ?, ?, ?)`,
            [
                orgId,
                tempCode,
                production_order_id,
                order.construction_id,
                resolvedLoomId,
                beam_id,
                shift_entry_id,
                payload.product_id ? Number(payload.product_id) : order.const_product_id || null,
                measured_length,
                weight_kg,
                order.unit,
                warehouse_location,
                unitCostSnapshot,
                actor.user_id || null,
                idempotency_key,
            ]
        );
        const roll_id = Number(ins.insertId);
        const roll_code = payload.roll_code
            ? String(payload.roll_code).trim().toUpperCase()
            : `GR-${new Date().getFullYear()}-${String(roll_id).padStart(6, '0')}`;

        try {
            await conn.query(
                'UPDATE weaving_grey_rolls SET roll_code = ? WHERE roll_id = ? AND organization_id = ?',
                [roll_code, roll_id, orgId]
            );
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Roll code "${roll_code}" already exists`, 409, 'DUPLICATE_ROLL_CODE');
            }
            throw err;
        }

        const syncedThanId = await syncRollToThan(conn, orgId, roll_id);

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.roll.receive',
            resourceType: 'weaving_grey_roll',
            resourceId: roll_id,
            details: {
                roll_code,
                production_order_id,
                order_number: order.order_number,
                measured_length,
                weight_kg,
                unit: order.unit,
                unit_cost_snapshot: unitCostSnapshot,
                synced_than_id: syncedThanId,
            },
            ipAddress: actor.ipAddress,
        });

        const [created] = await conn.query(
            `SELECT wgr.*, wpo.order_number, fc.construction_code, fc.construction_name,
                    t.than_code, t.status AS than_status
             FROM weaving_grey_rolls wgr
             JOIN weaving_production_orders wpo ON wpo.production_order_id = wgr.production_order_id AND wpo.organization_id = wgr.organization_id
             JOIN fabric_constructions fc ON fc.construction_id = wgr.construction_id AND fc.organization_id = wgr.organization_id
             LEFT JOIN thans t ON t.than_id = wgr.than_id AND t.organization_id = wgr.organization_id
             WHERE wgr.roll_id = ? AND wgr.organization_id = ?`,
            [roll_id, orgId]
        );
        return created;
    }).then((created) => {
        invalidatePortalCaches(orgId);
        return created;
    });
}

export async function inspectGreyRoll(pool, orgId, rollId, payload, actor = {}) {
    const disposition = String(payload.disposition || '').trim().toLowerCase();
    const grade = String(payload.grade || (disposition === 'rejected' ? 'Reject' : 'A')).trim();
    const inspector_name = String(payload.inspector_name || actor.username || '').trim();
    const inspection_date = toDateOnly(payload.inspection_date, true);
    const method = String(payload.method || 'Visual / Defect Count').trim();
    const defects = Array.isArray(payload.defects) ? payload.defects : [];

    if (!VALID_DISPOSITIONS.has(disposition)) {
        throw new WeavingError(`disposition must be one of: ${[...VALID_DISPOSITIONS].join(', ')}`, 400);
    }
    if (!VALID_GRADES.has(grade)) {
        throw new WeavingError(`grade must be one of: ${[...VALID_GRADES].join(', ')}`, 400);
    }
    if (!inspector_name) throw new WeavingError('inspector_name is required', 400);

    return withTransaction(pool, async (conn) => {
        const [roll] = await conn.query(
            'SELECT * FROM weaving_grey_rolls WHERE roll_id = ? AND organization_id = ? FOR UPDATE',
            [rollId, orgId]
        );
        if (!roll) throw new WeavingError('Grey roll not found in organization', 404);

        const measured_qty =
            payload.measured_qty !== undefined && payload.measured_qty !== null && payload.measured_qty !== ''
                ? assertPositiveNumber(payload.measured_qty, 'measured_qty')
                : Number(roll.measured_length);

        const total_defects = defects.reduce((sum, d) => sum + Number(d.count || 1), 0);

        const ins = await conn.query(
            `INSERT INTO weaving_roll_inspections
                (organization_id, roll_id, inspector_user_id, inspector_name, inspection_date,
                 method, measured_qty, defect_summary_json, total_defects, grade, disposition, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                rollId,
                payload.inspector_user_id || actor.user_id || null,
                inspector_name,
                inspection_date,
                method,
                measured_qty,
                JSON.stringify(defects),
                total_defects,
                grade,
                disposition,
                payload.notes || null,
            ]
        );
        const inspection_id = Number(ins.insertId);

        await conn.query(
            `UPDATE weaving_grey_rolls
             SET inspection_status = ?, grade = ?, measured_length = ?
             WHERE roll_id = ? AND organization_id = ?`,
            [disposition, grade, measured_qty, rollId, orgId]
        );

        const latestCosting = await computeOrderCosting(conn, orgId, roll.production_order_id);
        if (latestCosting.totals.cost_per_output_unit !== null) {
            await conn.query(
                `UPDATE weaving_grey_rolls SET unit_cost_snapshot = ?
                 WHERE roll_id = ? AND organization_id = ?`,
                [latestCosting.totals.cost_per_output_unit, rollId, orgId]
            );
        }

        const [rejAgg] = await conn.query(
            `SELECT COALESCE(SUM(CASE WHEN inspection_status = 'rejected' THEN measured_length ELSE 0 END), 0) AS rej_qty
             FROM weaving_grey_rolls
             WHERE organization_id = ? AND production_order_id = ?`,
            [orgId, roll.production_order_id]
        );
        await conn.query(
            `UPDATE weaving_production_orders SET rejected_qty = ?
             WHERE production_order_id = ? AND organization_id = ?`,
            [roundNum(rejAgg?.rej_qty || 0, 2), roll.production_order_id, orgId]
        );

        const syncedThanId = await syncRollToThan(conn, orgId, rollId);

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: `weaving.roll.inspect.${disposition}`,
            resourceType: 'weaving_grey_roll',
            resourceId: rollId,
            details: {
                inspection_id,
                roll_code: roll.roll_code,
                previous_status: roll.inspection_status,
                disposition,
                grade,
                total_defects,
                synced_than_id: syncedThanId,
            },
            ipAddress: actor.ipAddress,
        });

        const [updated] = await conn.query(
            `SELECT wgr.*, wpo.order_number, fc.construction_code, fc.construction_name,
                    t.than_code, t.status AS than_status, t.remaining_stock AS than_remaining_stock
             FROM weaving_grey_rolls wgr
             JOIN weaving_production_orders wpo ON wpo.production_order_id = wgr.production_order_id AND wpo.organization_id = wgr.organization_id
             JOIN fabric_constructions fc ON fc.construction_id = wgr.construction_id AND fc.organization_id = wgr.organization_id
             LEFT JOIN thans t ON t.than_id = wgr.than_id AND t.organization_id = wgr.organization_id
             WHERE wgr.roll_id = ? AND wgr.organization_id = ?`,
            [rollId, orgId]
        );
        return { roll: updated, inspection_id };
    }).then((res) => {
        invalidatePortalCaches(orgId);
        return res;
    });
}

export async function listGreyRolls(pool, orgId, filters = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['wgr.organization_id = ?'];
        const params = [orgId];
        if (filters.inspection_status) {
            clauses.push('wgr.inspection_status = ?');
            params.push(filters.inspection_status);
        }
        if (filters.production_order_id) {
            clauses.push('wgr.production_order_id = ?');
            params.push(Number(filters.production_order_id));
        }
        return await conn.query(
            `SELECT wgr.*,
                    wpo.order_number,
                    fc.construction_code, fc.construction_name,
                    wl.loom_code, wb.beam_code,
                    t.than_code, t.status AS than_status, t.remaining_stock AS than_remaining_stock,
                    (SELECT COUNT(*) FROM weaving_roll_inspections wri
                     WHERE wri.organization_id = wgr.organization_id AND wri.roll_id = wgr.roll_id) AS inspection_count
             FROM weaving_grey_rolls wgr
             JOIN weaving_production_orders wpo ON wpo.production_order_id = wgr.production_order_id AND wpo.organization_id = wgr.organization_id
             JOIN fabric_constructions fc ON fc.construction_id = wgr.construction_id AND fc.organization_id = wgr.organization_id
             LEFT JOIN weaving_looms wl ON wl.loom_id = wgr.loom_id AND wl.organization_id = wgr.organization_id
             LEFT JOIN weaving_beams wb ON wb.beam_id = wgr.beam_id AND wb.organization_id = wgr.organization_id
             LEFT JOIN thans t ON t.than_id = wgr.than_id AND t.organization_id = wgr.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY wgr.roll_id DESC`,
            params
        );
    } finally {
        conn.release();
    }
}

export async function getGreyRollDetail(pool, orgId, rollId) {
    const conn = await pool.getConnection();
    try {
        const [roll] = await conn.query(
            `SELECT wgr.*,
                    wpo.order_number, wpo.status AS order_status,
                    fc.construction_code, fc.construction_name, fc.target_width_inches, fc.target_gsm,
                    wl.loom_code, wl.loom_name,
                    wb.beam_code, yl.lot_code AS warp_lot_code,
                    t.than_code, t.status AS than_status, t.remaining_stock AS than_remaining_stock
             FROM weaving_grey_rolls wgr
             JOIN weaving_production_orders wpo ON wpo.production_order_id = wgr.production_order_id AND wpo.organization_id = wgr.organization_id
             JOIN fabric_constructions fc ON fc.construction_id = wgr.construction_id AND fc.organization_id = wgr.organization_id
             LEFT JOIN weaving_looms wl ON wl.loom_id = wgr.loom_id AND wl.organization_id = wgr.organization_id
             LEFT JOIN weaving_beams wb ON wb.beam_id = wgr.beam_id AND wb.organization_id = wgr.organization_id
             LEFT JOIN yarn_lots yl ON yl.yarn_lot_id = wb.warp_yarn_lot_id AND yl.organization_id = wb.organization_id
             LEFT JOIN thans t ON t.than_id = wgr.than_id AND t.organization_id = wgr.organization_id
             WHERE wgr.roll_id = ? AND wgr.organization_id = ?`,
            [rollId, orgId]
        );
        if (!roll) throw new WeavingError('Grey roll not found in organization', 404);

        const inspections = await conn.query(
            `SELECT * FROM weaving_roll_inspections
             WHERE organization_id = ? AND roll_id = ?
             ORDER BY inspection_id DESC`,
            [orgId, rollId]
        );

        const parsedInspections = inspections.map((i) => ({
            ...i,
            inspection_date: toDateOnly(i.inspection_date, false),
            defects: typeof i.defect_summary_json === 'string' ? JSON.parse(i.defect_summary_json || '[]') : i.defect_summary_json || [],
        }));

        const yarnLotsUsed = await conn.query(
            `SELECT DISTINCT yl.yarn_lot_id, yl.lot_code, ys.spec_code, ys.yarn_name, ym.movement_type
             FROM yarn_movements ym
             JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
             JOIN yarn_specs ys ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
             WHERE ym.organization_id = ? AND ym.production_order_id = ? AND ym.movement_type = 'issue'`,
            [orgId, roll.production_order_id]
        );

        return { roll, inspections: parsedInspections, source_yarn_lots: yarnLotsUsed };
    } finally {
        conn.release();
    }
}

export async function getDefectAnalytics(pool, orgId) {
    const conn = await pool.getConnection();
    try {
        const byLoom = await conn.query(
            `SELECT COALESCE(wl.loom_code, 'UNASSIGNED') AS loom_code,
                    COUNT(DISTINCT wri.roll_id) AS inspected_rolls,
                    COALESCE(SUM(wri.total_defects), 0) AS total_defects,
                    COALESCE(SUM(CASE WHEN wgr.inspection_status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected_rolls
             FROM weaving_roll_inspections wri
             JOIN weaving_grey_rolls wgr ON wgr.roll_id = wri.roll_id AND wgr.organization_id = wri.organization_id
             LEFT JOIN weaving_looms wl ON wl.loom_id = wgr.loom_id AND wl.organization_id = wgr.organization_id
             WHERE wri.organization_id = ?
             GROUP BY COALESCE(wl.loom_code, 'UNASSIGNED')
             ORDER BY total_defects DESC`,
            [orgId]
        );

        const byOrder = await conn.query(
            `SELECT wpo.production_order_id, wpo.order_number, fc.construction_code,
                    COUNT(DISTINCT wgr.roll_id) AS total_rolls,
                    COALESCE(SUM(CASE WHEN wgr.inspection_status = 'accepted' THEN wgr.measured_length ELSE 0 END), 0) AS accepted_qty,
                    COALESCE(SUM(CASE WHEN wgr.inspection_status IN ('hold','rework') THEN wgr.measured_length ELSE 0 END), 0) AS hold_rework_qty,
                    COALESCE(SUM(CASE WHEN wgr.inspection_status = 'rejected' THEN wgr.measured_length ELSE 0 END), 0) AS rejected_qty
             FROM weaving_grey_rolls wgr
             JOIN weaving_production_orders wpo ON wpo.production_order_id = wgr.production_order_id AND wpo.organization_id = wgr.organization_id
             JOIN fabric_constructions fc ON fc.construction_id = wgr.construction_id AND fc.organization_id = wgr.organization_id
             WHERE wgr.organization_id = ?
             GROUP BY wpo.production_order_id, wpo.order_number, fc.construction_code
             ORDER BY wpo.production_order_id DESC`,
            [orgId]
        );

        return { by_loom: byLoom, by_order: byOrder };
    } finally {
        conn.release();
    }
}

// ── Cost Entries & Order Costing Summary ──────────────────────────────────────

export async function addCostEntry(pool, orgId, orderId, payload, actor = {}) {
    const cost_type = String(payload.cost_type || 'labor').trim().toLowerCase();
    const amount = assertNonNegativeNumber(payload.amount, 'amount');
    const incurred_date = toDateOnly(payload.incurred_date, true);

    if (!VALID_COST_TYPES.has(cost_type)) {
        throw new WeavingError(`cost_type must be one of: ${[...VALID_COST_TYPES].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        const [order] = await conn.query(
            'SELECT production_order_id, order_number FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ?',
            [orderId, orgId]
        );
        if (!order) throw new WeavingError('Production order not found in organization', 404);

        const ins = await conn.query(
            `INSERT INTO weaving_cost_entries
                (organization_id, production_order_id, cost_type, amount, description, incurred_date, recorded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [orgId, orderId, cost_type, amount, payload.description || null, incurred_date, actor.user_id || null]
        );
        const cost_entry_id = Number(ins.insertId);

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.cost_entry.create',
            resourceType: 'weaving_production_order',
            resourceId: orderId,
            details: { cost_entry_id, cost_type, amount, incurred_date, description: payload.description || null },
            ipAddress: actor.ipAddress,
        });

        return computeOrderCosting(conn, orgId, orderId);
    });
}

export async function getOrderCostingSummary(pool, orgId, orderId) {
    const conn = await pool.getConnection();
    try {
        return await computeOrderCosting(conn, orgId, orderId);
    } finally {
        conn.release();
    }
}

export async function getOrderReconciliation(pool, orgId, orderId) {
    const conn = await pool.getConnection();
    try {
        const costing = await computeOrderCosting(conn, orgId, orderId);

        const [yarnAgg] = await conn.query(
            `SELECT
                COALESCE(SUM(CASE WHEN ym.movement_type='issue' THEN ym.quantity ELSE 0 END), 0) AS gross_issued_qty,
                COALESCE(SUM(CASE WHEN ym.movement_type='return' THEN ym.quantity ELSE 0 END), 0) AS returned_qty,
                COALESCE(SUM(CASE WHEN ym.movement_type IN ('adjustment','wastage') THEN -ym.quantity ELSE 0 END), 0) AS adjustment_wastage_net_qty,
                COALESCE(SUM(CASE WHEN yl.yarn_spec_id = ? AND ym.movement_type='issue' THEN ym.quantity ELSE 0 END), 0) AS warp_issued_qty,
                COALESCE(SUM(CASE WHEN yl.yarn_spec_id = ? AND ym.movement_type='return' THEN ym.quantity ELSE 0 END), 0) AS warp_returned_qty,
                COALESCE(SUM(CASE WHEN yl.yarn_spec_id = ? AND ym.movement_type IN ('adjustment','wastage') THEN -ym.quantity ELSE 0 END), 0) AS warp_adj_net_qty,
                COALESCE(SUM(CASE WHEN yl.yarn_spec_id = ? AND ym.movement_type='issue' THEN ym.quantity ELSE 0 END), 0) AS weft_issued_qty,
                COALESCE(SUM(CASE WHEN yl.yarn_spec_id = ? AND ym.movement_type='return' THEN ym.quantity ELSE 0 END), 0) AS weft_returned_qty,
                COALESCE(SUM(CASE WHEN yl.yarn_spec_id = ? AND ym.movement_type IN ('adjustment','wastage') THEN -ym.quantity ELSE 0 END), 0) AS weft_adj_net_qty
             FROM yarn_movements ym
             JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
             WHERE ym.organization_id = ? AND ym.production_order_id = ?`,
            [
                costing.warp_yarn_spec_id, costing.warp_yarn_spec_id, costing.warp_yarn_spec_id,
                costing.weft_yarn_spec_id, costing.weft_yarn_spec_id, costing.weft_yarn_spec_id,
                orgId, orderId,
            ]
        );

        const [shiftYarnAgg] = await conn.query(
            `SELECT
                COALESCE(SUM(warp_consumed_qty), 0) AS shift_reported_warp,
                COALESCE(SUM(weft_consumed_qty), 0) AS shift_reported_weft,
                COALESCE(SUM(waste_qty), 0) AS shift_reported_waste
             FROM weaving_shift_entries
             WHERE organization_id = ? AND production_order_id = ?`,
            [orgId, orderId]
        );

        const [rollAgg] = await conn.query(
            `SELECT
                COUNT(*) AS total_rolls,
                COALESCE(SUM(CASE WHEN wgr.inspection_status='uninspected' THEN wgr.measured_length ELSE 0 END), 0) AS uninspected_qty,
                COALESCE(SUM(CASE WHEN wgr.inspection_status='accepted' THEN wgr.measured_length ELSE 0 END), 0) AS accepted_qty,
                COALESCE(SUM(CASE WHEN wgr.inspection_status IN ('hold','rework') THEN wgr.measured_length ELSE 0 END), 0) AS hold_rework_qty,
                COALESCE(SUM(CASE WHEN wgr.inspection_status='rejected' THEN wgr.measured_length ELSE 0 END), 0) AS rejected_qty,
                COALESCE(SUM(COALESCE(t.remaining_stock, 0)), 0) AS warehouse_remaining_qty,
                COALESCE(SUM(CASE WHEN t.than_id IS NOT NULL THEN GREATEST(0, t.meter_length - t.remaining_stock) ELSE 0 END), 0) AS warehouse_sold_or_deducted_qty
             FROM weaving_grey_rolls wgr
             LEFT JOIN thans t ON t.than_id = wgr.than_id AND t.organization_id = wgr.organization_id
             WHERE wgr.organization_id = ? AND wgr.production_order_id = ?`,
            [orgId, orderId]
        );

        const shiftProduced = costing.produced_qty;
        const receivedRolls = costing.received_roll_qty;
        const acceptedQty = roundNum(rollAgg?.accepted_qty || 0, 2);
        const warehouseRem = lengthFromMeters(rollAgg?.warehouse_remaining_qty || 0, costing.unit);
        const warehouseDed = lengthFromMeters(rollAgg?.warehouse_sold_or_deducted_qty || 0, costing.unit);

        const comparable = costing.yarn.units_comparable;
        const shiftWarp = roundNum(shiftYarnAgg?.shift_reported_warp || 0, 3);
        const shiftWeft = roundNum(shiftYarnAgg?.shift_reported_weft || 0, 3);

        return {
            production_order_id: costing.production_order_id,
            order_number: costing.order_number,
            unit: costing.unit,
            yarn_reconciliation: {
                warp_unit: costing.yarn.warp_unit,
                weft_unit: costing.yarn.weft_unit,
                units_comparable: comparable,
                unit_comparison_note: costing.yarn.unit_comparison_note,
                warp: {
                    unit: costing.yarn.warp_unit,
                    planned_estimate: costing.yarn.planned_warp_estimate,
                    store_gross_issued: roundNum(yarnAgg?.warp_issued_qty || 0, 3),
                    store_returned: roundNum(yarnAgg?.warp_returned_qty || 0, 3),
                    store_adjustment_wastage_net: roundNum(yarnAgg?.warp_adj_net_qty || 0, 3),
                    store_net_consumed: costing.yarn.actual_warp_net,
                    shift_reported_consumed: shiftWarp,
                    store_vs_shift_diff: roundNum(costing.yarn.actual_warp_net - shiftWarp, 3),
                },
                weft: {
                    unit: costing.yarn.weft_unit,
                    planned_estimate: costing.yarn.planned_weft_estimate,
                    store_gross_issued: roundNum(yarnAgg?.weft_issued_qty || 0, 3),
                    store_returned: roundNum(yarnAgg?.weft_returned_qty || 0, 3),
                    store_adjustment_wastage_net: roundNum(yarnAgg?.weft_adj_net_qty || 0, 3),
                    store_net_consumed: costing.yarn.actual_weft_net,
                    shift_reported_consumed: shiftWeft,
                    store_vs_shift_diff: roundNum(costing.yarn.actual_weft_net - shiftWeft, 3),
                },
                planned_estimate_total: comparable
                    ? roundNum(costing.yarn.planned_warp_estimate + costing.yarn.planned_weft_estimate, 3)
                    : null,
                store_gross_issued: comparable ? roundNum(yarnAgg?.gross_issued_qty || 0, 3) : null,
                store_returned: comparable ? roundNum(yarnAgg?.returned_qty || 0, 3) : null,
                store_adjustment_wastage_net: comparable ? roundNum(yarnAgg?.adjustment_wastage_net_qty || 0, 3) : null,
                store_net_consumed: costing.yarn.actual_total_net,
                shift_reported_yarn_total: comparable ? roundNum(shiftWarp + shiftWeft, 3) : null,
                shift_reported_waste: roundNum(shiftYarnAgg?.shift_reported_waste || 0, 3),
                store_vs_shift_diff: comparable
                    ? roundNum(costing.yarn.actual_total_net - (shiftWarp + shiftWeft), 3)
                    : null,
            },
            output_reconciliation: {
                planned_qty: costing.planned_qty,
                shift_reported_produced: shiftProduced,
                grey_rolls_received: receivedRolls,
                shift_vs_received_delta: roundNum(receivedRolls - shiftProduced, 2),
                qc_breakdown: {
                    total_rolls: Number(rollAgg?.total_rolls || 0),
                    uninspected_qty: roundNum(rollAgg?.uninspected_qty || 0, 2),
                    accepted_qty: acceptedQty,
                    hold_rework_qty: roundNum(rollAgg?.hold_rework_qty || 0, 2),
                    rejected_qty: roundNum(rollAgg?.rejected_qty || 0, 2),
                },
                warehouse_thans: {
                    remaining_qty: warehouseRem,
                    sold_or_deducted_qty: warehouseDed,
                    synced_total_qty: roundNum(warehouseRem + warehouseDed, 2),
                },
            },
            costing_totals: costing.totals,
        };
    } finally {
        conn.release();
    }
}
