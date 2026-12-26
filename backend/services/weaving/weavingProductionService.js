// backend/services/weaving/weavingProductionService.js
// Weaving production orders, lifecycle state machine, material readiness checks,
// warp beam traceability, loom assignments, immutable shift reporting, and overview metrics.

import { recordAudit } from '../auditService.js';
import { listLooms } from './weavingMasterService.js';
import { lengthToMeters, sqlMeters } from '../units.js';
import { assertModuleOn } from '../moduleService.js';
import {
    WeavingError,
    withTransaction,
    assertPositiveNumber,
    assertNonNegativeNumber,
    toDateOnly,
    roundNum,
    getWeavingPolicy,
} from './weavingCommon.js';

export const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
    draft: ['planned', 'released', 'cancelled'],
    planned: ['released', 'in_progress', 'cancelled'],
    released: ['in_progress', 'partially_produced', 'completed', 'cancelled'],
    in_progress: ['partially_produced', 'completed', 'cancelled'],
    partially_produced: ['in_progress', 'completed', 'cancelled'],
    completed: [],
    cancelled: [],
});

const ACTIVE_LOOM_ORDER_STATUSES = ['planned', 'released', 'in_progress', 'partially_produced'];
const ACTIVE_BEAM_STATUSES = ['assigned', 'in_use'];
const VALID_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);
const VALID_SHIFTS = new Set(['A', 'B', 'C', 'DAY', 'NIGHT']);
const VALID_BEAM_STATUSES = new Set(['prepared', 'assigned', 'in_use', 'completed', 'scrapped', 'returned']);

async function assertLoomAssignable(conn, orgId, loomId, excludeOrderId = null) {
    const [loom] = await conn.query(
        'SELECT * FROM weaving_looms WHERE loom_id = ? AND organization_id = ? FOR UPDATE',
        [loomId, orgId]
    );
    if (!loom) throw new WeavingError('Loom not found in organization', 404);
    if (loom.status !== 'active') {
        throw new WeavingError(
            `Loom "${loom.loom_code}" is in status "${loom.status}" and cannot accept production assignments`,
            409,
            'LOOM_NOT_ACTIVE'
        );
    }

    const conflictRows = await conn.query(
        `SELECT production_order_id, order_number, status
         FROM weaving_production_orders
         WHERE organization_id = ?
           AND loom_id = ?
           AND status IN ('planned','released','in_progress','partially_produced')
           ${excludeOrderId ? 'AND production_order_id <> ?' : ''}`,
        excludeOrderId ? [orgId, loomId, excludeOrderId] : [orgId, loomId]
    );
    if (conflictRows.length > 0) {
        const conflict = conflictRows[0];
        throw new WeavingError(
            `Loom "${loom.loom_code}" is already assigned to active order "${conflict.order_number}" (${conflict.status})`,
            409,
            'LOOM_CONFLICT',
            { conflicting_order: conflict }
        );
    }
    return loom;
}

export async function createProductionOrder(pool, orgId, payload, actor = {}) {
    const construction_id = Number(payload.construction_id);
    const planned_qty = assertPositiveNumber(payload.planned_qty, 'planned_qty');
    const due_date = payload.due_date ? toDateOnly(payload.due_date, false) : null;
    const priority = String(payload.priority || 'normal').trim().toLowerCase();
    const loom_id = payload.loom_id ? Number(payload.loom_id) : null;
    const sales_order_id = payload.sales_order_id ? Number(payload.sales_order_id) : null;
    const customer_id = payload.customer_id ? Number(payload.customer_id) : null;
    const target_selling_price =
        payload.target_selling_price !== undefined && payload.target_selling_price !== null && payload.target_selling_price !== ''
            ? assertNonNegativeNumber(payload.target_selling_price, 'target_selling_price')
            : null;
    const initialStatus = payload.status === 'planned' ? 'planned' : 'draft';

    if (!Number.isInteger(construction_id) || construction_id <= 0) {
        throw new WeavingError('construction_id is required', 400);
    }
    if (!VALID_PRIORITIES.has(priority)) {
        throw new WeavingError(`priority must be one of: ${[...VALID_PRIORITIES].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        await assertModuleOn(conn, orgId, 'weaving');
        const [construction] = await conn.query(
            'SELECT * FROM fabric_constructions WHERE construction_id = ? AND organization_id = ?',
            [construction_id, orgId]
        );
        if (!construction) throw new WeavingError('Fabric construction not found in organization', 404);

        if (sales_order_id) {
            const [so] = await conn.query(
                'SELECT order_id FROM orders WHERE order_id = ? AND organization_id = ?',
                [sales_order_id, orgId]
            );
            if (!so) throw new WeavingError('Linked sales order not found in organization', 404);
        }

        if (customer_id) {
            const [cust] = await conn.query(
                'SELECT customer_id FROM customers WHERE customer_id = ? AND organization_id = ?',
                [customer_id, orgId]
            );
            if (!cust) throw new WeavingError('Linked customer not found in organization', 404);
        }

        if (loom_id) {
            if (initialStatus === 'planned') {
                await assertLoomAssignable(conn, orgId, loom_id, null);
            } else {
                const [loom] = await conn.query(
                    'SELECT loom_id, status FROM weaving_looms WHERE loom_id = ? AND organization_id = ?',
                    [loom_id, orgId]
                );
                if (!loom) throw new WeavingError('Loom not found in organization', 404);
            }
        }

        const shrinkageFactor = 1 + Number(construction.shrinkage_allowance_pct || 0) / 100;
        const planned_warp_qty = roundNum(planned_qty * Number(construction.warp_qty_per_output) * shrinkageFactor, 3);
        const planned_weft_qty = roundNum(planned_qty * Number(construction.weft_qty_per_output) * shrinkageFactor, 3);

        const tempNumber = `TMP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        const ins = await conn.query(
            `INSERT INTO weaving_production_orders
                (organization_id, order_number, construction_id, sales_order_id, customer_id, loom_id,
                 planned_qty, unit, planned_warp_qty, planned_weft_qty, due_date, priority, status,
                 target_selling_price, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId, tempNumber, construction_id, sales_order_id, customer_id, loom_id,
                planned_qty, construction.output_unit, planned_warp_qty, planned_weft_qty,
                due_date, priority, initialStatus, target_selling_price, payload.notes || null,
                actor.user_id || null,
            ]
        );
        const production_order_id = Number(ins.insertId);
        const year = new Date().getFullYear();
        const order_number = payload.order_number
            ? String(payload.order_number).trim().toUpperCase()
            : `WPO-${year}-${String(production_order_id).padStart(6, '0')}`;

        try {
            await conn.query(
                'UPDATE weaving_production_orders SET order_number = ? WHERE production_order_id = ? AND organization_id = ?',
                [order_number, production_order_id, orgId]
            );
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Order number "${order_number}" already exists`, 409, 'DUPLICATE_ORDER_NUMBER');
            }
            throw err;
        }

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.order.create',
            resourceType: 'weaving_production_order',
            resourceId: production_order_id,
            details: { order_number, construction_id, planned_qty, unit: construction.output_unit, initialStatus },
            ipAddress: actor.ipAddress,
        });

        const [created] = await conn.query(
            'SELECT * FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ?',
            [production_order_id, orgId]
        );
        return { ...created, due_date: toDateOnly(created.due_date, false) };
    });
}

export async function transitionProductionOrder(pool, orgId, orderId, payload, actor = {}) {
    const target_status = String(payload.target_status || '').trim().toLowerCase();
    const loom_id = payload.loom_id !== undefined && payload.loom_id !== null && payload.loom_id !== '' ? Number(payload.loom_id) : undefined;
    if (!target_status) throw new WeavingError('target_status is required', 400);

    return withTransaction(pool, async (conn) => {
        const [order] = await conn.query(
            'SELECT * FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ? FOR UPDATE',
            [orderId, orgId]
        );
        if (!order) throw new WeavingError('Production order not found in organization', 404);

        const allowed = ALLOWED_ORDER_TRANSITIONS[order.status] || [];
        if (!allowed.includes(target_status)) {
            throw new WeavingError(
                `Invalid transition from "${order.status}" to "${target_status}". Allowed: ${allowed.join(', ') || 'none'}`,
                409,
                'INVALID_ORDER_TRANSITION'
            );
        }

        let resolvedLoomId = order.loom_id;
        if (loom_id !== undefined) resolvedLoomId = loom_id;

        if (ACTIVE_LOOM_ORDER_STATUSES.includes(target_status) && resolvedLoomId) {
            await assertLoomAssignable(conn, orgId, resolvedLoomId, order.production_order_id);
        }

        const sets = ['status = ?', 'loom_id = ?'];
        const params = [target_status, resolvedLoomId];

        if (target_status === 'released' && !order.released_at) {
            sets.push('released_at = NOW()');
        }
        if (target_status === 'completed') {
            if (!payload.force_complete) {
                if (Number(order.produced_qty || 0) <= 0) {
                    throw new WeavingError(
                        'Cannot complete order with zero recorded shift production unless force_complete override is authorized',
                        409,
                        'NO_PRODUCTION_RECORDED'
                    );
                }
                const [uninspectedRow] = await conn.query(
                    `SELECT COUNT(*) AS cnt
                     FROM weaving_grey_rolls
                     WHERE organization_id = ? AND production_order_id = ? AND inspection_status = 'uninspected'`,
                    [orgId, orderId]
                );
                if (Number(uninspectedRow?.cnt || 0) > 0) {
                    throw new WeavingError(
                        `Cannot complete order: ${uninspectedRow.cnt} grey roll(s) remain uninspected`,
                        409,
                        'OPEN_UNINSPECTED_ROLLS'
                    );
                }
                const policy = await getWeavingPolicy(conn, orgId);
                if (!policy.allow_complete_with_hold_rework) {
                    const [holdReworkRow] = await conn.query(
                        `SELECT COUNT(*) AS cnt
                         FROM weaving_grey_rolls
                         WHERE organization_id = ? AND production_order_id = ? AND inspection_status IN ('hold', 'rework')`,
                        [orgId, orderId]
                    );
                    if (Number(holdReworkRow?.cnt || 0) > 0) {
                        throw new WeavingError(
                            `Cannot complete order: ${holdReworkRow.cnt} grey roll(s) remain on hold or rework`,
                            409,
                            'OPEN_HOLD_REWORK_ROLLS'
                        );
                    }
                }
            }
            sets.push('completed_at = NOW()');
        }

        params.push(orderId, orgId);
        await conn.query(
            `UPDATE weaving_production_orders SET ${sets.join(', ')} WHERE production_order_id = ? AND organization_id = ?`,
            params
        );

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: `weaving.order.transition.${target_status}`,
            resourceType: 'weaving_production_order',
            resourceId: orderId,
            details: { from: order.status, to: target_status, loom_id: resolvedLoomId, reason: payload.reason || null },
            ipAddress: actor.ipAddress,
        });

        const [updated] = await conn.query(
            'SELECT * FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ?',
            [orderId, orgId]
        );
        return { ...updated, due_date: toDateOnly(updated.due_date, false) };
    });
}

export async function assignLoomToOrder(pool, orgId, orderId, loomId, actor = {}) {
    const resolvedLoomId = Number(loomId);
    if (!Number.isInteger(resolvedLoomId) || resolvedLoomId <= 0) {
        throw new WeavingError('loom_id is required', 400);
    }

    return withTransaction(pool, async (conn) => {
        const [order] = await conn.query(
            'SELECT * FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ? FOR UPDATE',
            [orderId, orgId]
        );
        if (!order) throw new WeavingError('Production order not found in organization', 404);
        if (order.status === 'completed' || order.status === 'cancelled') {
            throw new WeavingError(`Cannot assign loom to order in status "${order.status}"`, 409);
        }

        const loom = await assertLoomAssignable(conn, orgId, resolvedLoomId, order.production_order_id);
        await conn.query(
            'UPDATE weaving_production_orders SET loom_id = ? WHERE production_order_id = ? AND organization_id = ?',
            [resolvedLoomId, orderId, orgId]
        );

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.order.assign_loom',
            resourceType: 'weaving_production_order',
            resourceId: orderId,
            details: { order_number: order.order_number, loom_id: resolvedLoomId, loom_code: loom.loom_code },
            ipAddress: actor.ipAddress,
        });

        const [updated] = await conn.query(
            'SELECT * FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ?',
            [orderId, orgId]
        );
        return updated;
    });
}

// ── Warp Beams ────────────────────────────────────────────────────────────────

export async function listBeams(pool, orgId, filters = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['wb.organization_id = ?'];
        const params = [orgId];
        if (filters.status) {
            clauses.push('wb.status = ?');
            params.push(filters.status);
        }
        if (filters.production_order_id) {
            clauses.push('wb.production_order_id = ?');
            params.push(Number(filters.production_order_id));
        }
        const rows = await conn.query(
            `SELECT wb.*,
                    wpo.order_number,
                    fc.construction_code, fc.construction_name,
                    wl.loom_code, wl.loom_name,
                    yl.lot_code AS warp_lot_code
             FROM weaving_beams wb
             LEFT JOIN weaving_production_orders wpo ON wpo.production_order_id = wb.production_order_id AND wpo.organization_id = wb.organization_id
             LEFT JOIN fabric_constructions fc ON fc.construction_id = wb.construction_id AND fc.organization_id = wb.organization_id
             LEFT JOIN weaving_looms wl ON wl.loom_id = wb.loom_id AND wl.organization_id = wb.organization_id
             LEFT JOIN yarn_lots yl ON yl.yarn_lot_id = wb.warp_yarn_lot_id AND yl.organization_id = wb.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY wb.prep_date DESC, wb.beam_id DESC`,
            params
        );
        return rows.map((r) => ({ ...r, prep_date: toDateOnly(r.prep_date, false) }));
    } finally {
        conn.release();
    }
}

export async function createBeam(pool, orgId, payload, actor = {}) {
    const beam_code = String(payload.beam_code || '').trim().toUpperCase();
    const prep_date = toDateOnly(payload.prep_date, true);
    const planned_length =
        payload.planned_length !== undefined && payload.planned_length !== ''
            ? assertNonNegativeNumber(payload.planned_length, 'planned_length')
            : 0;
    const production_order_id = payload.production_order_id ? Number(payload.production_order_id) : null;
    const construction_id = payload.construction_id ? Number(payload.construction_id) : null;
    const loom_id = payload.loom_id ? Number(payload.loom_id) : null;
    const warp_yarn_lot_id = payload.warp_yarn_lot_id ? Number(payload.warp_yarn_lot_id) : null;
    const status = String(payload.status || 'prepared').trim().toLowerCase();

    if (!beam_code) throw new WeavingError('beam_code is required', 400);
    if (!VALID_BEAM_STATUSES.has(status)) {
        throw new WeavingError(`status must be one of: ${[...VALID_BEAM_STATUSES].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        let resolvedConstructionId = construction_id;
        if (production_order_id) {
            const [order] = await conn.query(
                'SELECT production_order_id, construction_id FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ?',
                [production_order_id, orgId]
            );
            if (!order) throw new WeavingError('Production order not found in organization', 404);
            if (!resolvedConstructionId) resolvedConstructionId = order.construction_id;
        }
        if (resolvedConstructionId) {
            const [fc] = await conn.query(
                'SELECT construction_id FROM fabric_constructions WHERE construction_id = ? AND organization_id = ?',
                [resolvedConstructionId, orgId]
            );
            if (!fc) throw new WeavingError('Fabric construction not found in organization', 404);
        }
        if (loom_id) {
            const [loom] = await conn.query(
                'SELECT loom_id FROM weaving_looms WHERE loom_id = ? AND organization_id = ?',
                [loom_id, orgId]
            );
            if (!loom) throw new WeavingError('Loom not found in organization', 404);
        }
        if (warp_yarn_lot_id) {
            const [lot] = await conn.query(
                'SELECT yarn_lot_id FROM yarn_lots WHERE yarn_lot_id = ? AND organization_id = ?',
                [warp_yarn_lot_id, orgId]
            );
            if (!lot) throw new WeavingError('Warp yarn lot not found in organization', 404);
        }

        try {
            const ins = await conn.query(
                `INSERT INTO weaving_beams
                    (organization_id, beam_code, production_order_id, construction_id, loom_id,
                     prep_date, planned_length, warp_yarn_lot_id, status, location, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    orgId, beam_code, production_order_id, resolvedConstructionId, loom_id,
                    prep_date, planned_length, warp_yarn_lot_id, status, payload.location || null, payload.notes || null,
                ]
            );
            const beam_id = Number(ins.insertId);
            await recordAudit(conn, {
                orgId,
                userId: actor.user_id,
                username: actor.username,
                action: 'weaving.beam.create',
                resourceType: 'weaving_beam',
                resourceId: beam_id,
                details: { beam_code, production_order_id, loom_id, status },
                ipAddress: actor.ipAddress,
            });
            const [created] = await conn.query(
                'SELECT * FROM weaving_beams WHERE beam_id = ? AND organization_id = ?',
                [beam_id, orgId]
            );
            return { ...created, prep_date: toDateOnly(created.prep_date, false) };
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Beam code "${beam_code}" already exists`, 409, 'DUPLICATE_BEAM');
            }
            throw err;
        }
    });
}

export async function assignBeam(pool, orgId, beamId, payload, actor = {}) {
    const production_order_id = payload.production_order_id ? Number(payload.production_order_id) : null;
    const loom_id = payload.loom_id ? Number(payload.loom_id) : null;
    const nextStatus = String(payload.status || (loom_id ? 'assigned' : 'prepared')).trim().toLowerCase();

    if (!VALID_BEAM_STATUSES.has(nextStatus)) {
        throw new WeavingError(`status must be one of: ${[...VALID_BEAM_STATUSES].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        const [beam] = await conn.query(
            'SELECT * FROM weaving_beams WHERE beam_id = ? AND organization_id = ? FOR UPDATE',
            [beamId, orgId]
        );
        if (!beam) throw new WeavingError('Beam not found in organization', 404);

        const policy = await getWeavingPolicy(conn, orgId);

        if (ACTIVE_BEAM_STATUSES.includes(nextStatus)) {
            if (['scrapped', 'returned', 'completed'].includes(beam.status)) {
                throw new WeavingError(`Beam "${beam.beam_code}" is "${beam.status}" and cannot be re-assigned`, 409, 'BEAM_CLOSED');
            }
            if (!policy.allow_concurrent_beam && ACTIVE_BEAM_STATUSES.includes(beam.status)) {
                const changingOrder = production_order_id && beam.production_order_id && Number(beam.production_order_id) !== production_order_id;
                const changingLoom = loom_id && beam.loom_id && Number(beam.loom_id) !== loom_id;
                if (changingOrder || changingLoom) {
                    throw new WeavingError(
                        `Beam "${beam.beam_code}" is already "${beam.status}" on order #${beam.production_order_id || '-'} / loom #${beam.loom_id || '-'}. Concurrent beam assignment is disabled.`,
                        409,
                        'BEAM_ALREADY_ACTIVE'
                    );
                }
            }
        }

        let resolvedOrderId = production_order_id !== null ? production_order_id : beam.production_order_id;
        let resolvedLoomId = loom_id !== null ? loom_id : beam.loom_id;

        if (resolvedOrderId) {
            const [order] = await conn.query(
                'SELECT production_order_id, loom_id, construction_id FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ?',
                [resolvedOrderId, orgId]
            );
            if (!order) throw new WeavingError('Production order not found in organization', 404);
            if (beam.construction_id && order.construction_id && Number(beam.construction_id) !== Number(order.construction_id)) {
                throw new WeavingError(
                    `Beam construction #${beam.construction_id} does not match order construction #${order.construction_id}`,
                    409,
                    'BEAM_CONSTRUCTION_MISMATCH'
                );
            }
            if (ACTIVE_BEAM_STATUSES.includes(nextStatus) && resolvedLoomId && order.loom_id && Number(order.loom_id) !== resolvedLoomId) {
                throw new WeavingError(
                    `Beam target loom #${resolvedLoomId} does not match order assigned loom #${order.loom_id}`,
                    409,
                    'BEAM_LOOM_MISMATCH'
                );
            }
        }
        if (resolvedLoomId) {
            const [loom] = await conn.query(
                'SELECT loom_id, status FROM weaving_looms WHERE loom_id = ? AND organization_id = ?',
                [resolvedLoomId, orgId]
            );
            if (!loom) throw new WeavingError('Loom not found in organization', 404);
            if (ACTIVE_BEAM_STATUSES.includes(nextStatus) && loom.status !== 'active') {
                throw new WeavingError('Cannot assign beam to inactive/maintenance loom', 409, 'LOOM_NOT_ACTIVE');
            }
        }

        await conn.query(
            `UPDATE weaving_beams
             SET production_order_id = ?, loom_id = ?, status = ?, location = ?
             WHERE beam_id = ? AND organization_id = ?`,
            [resolvedOrderId, resolvedLoomId, nextStatus, payload.location !== undefined ? payload.location : beam.location, beamId, orgId]
        );

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.beam.assign',
            resourceType: 'weaving_beam',
            resourceId: beamId,
            details: {
                beam_code: beam.beam_code,
                from_status: beam.status,
                to_status: nextStatus,
                production_order_id: resolvedOrderId,
                loom_id: resolvedLoomId,
            },
            ipAddress: actor.ipAddress,
        });

        const [updated] = await conn.query(
            'SELECT * FROM weaving_beams WHERE beam_id = ? AND organization_id = ?',
            [beamId, orgId]
        );
        return { ...updated, prep_date: toDateOnly(updated.prep_date, false) };
    });
}

// ── Shift Production Reporting (Immutable + Corrective Entries) ───────────────

export async function recordShiftEntry(pool, orgId, payload, actor = {}) {
    const production_order_id = Number(payload.production_order_id);
    const loom_id = Number(payload.loom_id);
    const beam_id = payload.beam_id ? Number(payload.beam_id) : null;
    const report_date = toDateOnly(payload.report_date, true);
    const shift_name = String(payload.shift_name || 'A').trim().toUpperCase();
    const operator_name = String(payload.operator_name || actor.username || '').trim();
    const entry_type = payload.entry_type === 'correction' ? 'correction' : 'production';
    const corrects_entry_id = payload.corrects_entry_id ? Number(payload.corrects_entry_id) : null;
    const produced_qty = Number(payload.produced_qty ?? 0);
    const warp_consumed_qty = assertNonNegativeNumber(payload.warp_consumed_qty ?? 0, 'warp_consumed_qty');
    const weft_consumed_qty = assertNonNegativeNumber(payload.weft_consumed_qty ?? 0, 'weft_consumed_qty');
    const waste_qty = assertNonNegativeNumber(payload.waste_qty ?? 0, 'waste_qty');
    const downtime_minutes = Number(payload.downtime_minutes ?? 0);

    if (!Number.isInteger(production_order_id) || production_order_id <= 0) {
        throw new WeavingError('production_order_id is required', 400);
    }
    if (!Number.isInteger(loom_id) || loom_id <= 0) {
        throw new WeavingError('loom_id is required', 400);
    }
    if (!VALID_SHIFTS.has(shift_name)) {
        throw new WeavingError(`shift_name must be one of: ${[...VALID_SHIFTS].join(', ')}`, 400);
    }
    if (!operator_name) throw new WeavingError('operator_name is required', 400);
    if (!Number.isFinite(produced_qty)) throw new WeavingError('produced_qty must be finite', 400);
    if (entry_type === 'production' && produced_qty < 0) {
        throw new WeavingError('produced_qty cannot be negative on a production shift entry', 400);
    }
    if (entry_type === 'correction' && !corrects_entry_id) {
        throw new WeavingError('corrects_entry_id is required for corrective entries', 400);
    }
    if (!Number.isInteger(downtime_minutes) || downtime_minutes < 0 || downtime_minutes > 1440) {
        throw new WeavingError('downtime_minutes must be an integer between 0 and 1440', 400);
    }

    return withTransaction(pool, async (conn) => {
        const [order] = await conn.query(
            'SELECT * FROM weaving_production_orders WHERE production_order_id = ? AND organization_id = ? FOR UPDATE',
            [production_order_id, orgId]
        );
        if (!order) throw new WeavingError('Production order not found in organization', 404);
        if (['draft', 'planned', 'cancelled'].includes(order.status)) {
            throw new WeavingError(
                `Order "${order.order_number}" must be released before logging shift production (current status: "${order.status}")`,
                409,
                'INVALID_ORDER_STATUS'
            );
        }
        if (order.status === 'completed' && entry_type !== 'correction') {
            throw new WeavingError('Order is already completed; only corrective adjustments are permitted', 409, 'ORDER_COMPLETED');
        }

        const [loom] = await conn.query(
            'SELECT loom_id, status FROM weaving_looms WHERE loom_id = ? AND organization_id = ?',
            [loom_id, orgId]
        );
        if (!loom) throw new WeavingError('Loom not found in organization', 404);
        if (order.loom_id && Number(order.loom_id) !== loom_id) {
            throw new WeavingError(
                `Shift loom #${loom_id} does not match order "${order.order_number}" assigned loom #${order.loom_id}`,
                409,
                'LOOM_ORDER_MISMATCH'
            );
        }

        let beam = null;
        if (beam_id) {
            const [beamRow] = await conn.query(
                'SELECT * FROM weaving_beams WHERE beam_id = ? AND organization_id = ? FOR UPDATE',
                [beam_id, orgId]
            );
            if (!beamRow) throw new WeavingError('Beam not found in organization', 404);
            if (beamRow.status === 'scrapped' || beamRow.status === 'returned') {
                throw new WeavingError(`Beam "${beamRow.beam_code}" is "${beamRow.status}"`, 409);
            }
            if (beamRow.production_order_id && Number(beamRow.production_order_id) !== production_order_id) {
                throw new WeavingError(
                    `Beam "${beamRow.beam_code}" belongs to production order #${beamRow.production_order_id}, not #${production_order_id}`,
                    409,
                    'BEAM_ORDER_MISMATCH'
                );
            }
            if (beamRow.loom_id && Number(beamRow.loom_id) !== loom_id) {
                throw new WeavingError(
                    `Beam "${beamRow.beam_code}" is mounted on loom #${beamRow.loom_id}, not loom #${loom_id}`,
                    409,
                    'BEAM_LOOM_MISMATCH'
                );
            }
            beam = beamRow;
        }

        if (entry_type === 'production') {
            const [dup] = await conn.query(
                `SELECT shift_entry_id FROM weaving_shift_entries
                 WHERE organization_id = ? AND production_order_id = ? AND loom_id = ?
                   AND report_date = ? AND shift_name = ? AND entry_type = 'production'`,
                [orgId, production_order_id, loom_id, report_date, shift_name]
            );
            if (dup) {
                throw new WeavingError(
                    `Shift "${shift_name}" on ${report_date} for this loom & order was already posted (entry #${dup.shift_entry_id}). Post a corrective entry instead.`,
                    409,
                    'DUPLICATE_SHIFT_ENTRY'
                );
            }
        } else {
            const [orig] = await conn.query(
                `SELECT shift_entry_id, production_order_id
                 FROM weaving_shift_entries
                 WHERE shift_entry_id = ? AND organization_id = ?`,
                [corrects_entry_id, orgId]
            );
            if (!orig || Number(orig.production_order_id) !== production_order_id) {
                throw new WeavingError('Referenced shift entry to correct was not found on this order', 404);
            }
        }

        const nextProduced = roundNum(Number(order.produced_qty) + produced_qty, 2);
        if (nextProduced < 0) {
            throw new WeavingError('Correction would make order produced_qty negative', 409, 'NEGATIVE_PRODUCED_QTY');
        }

        if (beam) {
            const nextActualLen = Math.max(0, roundNum(Number(beam.actual_length || 0) + produced_qty, 2));
            await conn.query(
                `UPDATE weaving_beams
                 SET actual_length = ?,
                     production_order_id = COALESCE(production_order_id, ?),
                     loom_id = COALESCE(loom_id, ?),
                     status = CASE WHEN status IN ('prepared','assigned') THEN 'in_use' ELSE status END
                 WHERE beam_id = ? AND organization_id = ?`,
                [nextActualLen, production_order_id, loom_id, beam.beam_id, orgId]
            );
        }

        const ins = await conn.query(
            `INSERT INTO weaving_shift_entries
                (organization_id, production_order_id, loom_id, beam_id, report_date, shift_name,
                 operator_user_id, operator_name, produced_qty, unit, warp_consumed_qty, weft_consumed_qty,
                 waste_qty, downtime_minutes, downtime_reason, entry_type, corrects_entry_id, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId, production_order_id, loom_id, beam_id, report_date, shift_name,
                payload.operator_user_id || actor.user_id || null, operator_name,
                produced_qty, order.unit, warp_consumed_qty, weft_consumed_qty, waste_qty,
                downtime_minutes, payload.downtime_reason || null, entry_type, corrects_entry_id,
                payload.notes || null, actor.user_id || null,
            ]
        );
        const shift_entry_id = Number(ins.insertId);

        let nextStatus = order.status;
        if (['planned', 'released'].includes(order.status)) {
            nextStatus = nextProduced > 0 && nextProduced < Number(order.planned_qty) ? 'partially_produced' : 'in_progress';
        } else if (order.status === 'in_progress' && nextProduced > 0 && nextProduced < Number(order.planned_qty)) {
            nextStatus = 'partially_produced';
        }

        await conn.query(
            `UPDATE weaving_production_orders
             SET produced_qty = ?, status = ?, loom_id = COALESCE(loom_id, ?)
             WHERE production_order_id = ? AND organization_id = ?`,
            [nextProduced, nextStatus, loom_id, production_order_id, orgId]
        );

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: `weaving.shift.${entry_type}`,
            resourceType: 'weaving_shift_entry',
            resourceId: shift_entry_id,
            details: {
                production_order_id,
                order_number: order.order_number,
                loom_id,
                report_date,
                shift_name,
                produced_qty,
                total_produced_qty: nextProduced,
                corrects_entry_id,
            },
            ipAddress: actor.ipAddress,
        });

        const [entry] = await conn.query(
            'SELECT * FROM weaving_shift_entries WHERE shift_entry_id = ? AND organization_id = ?',
            [shift_entry_id, orgId]
        );
        return {
            entry: { ...entry, report_date: toDateOnly(entry.report_date, false) },
            order_totals: {
                production_order_id,
                planned_qty: Number(order.planned_qty),
                produced_qty: nextProduced,
                remaining_qty: Math.max(0, roundNum(Number(order.planned_qty) - nextProduced, 2)),
                status: nextStatus,
            },
        };
    });
}

// ── Queries: Orders, Detail (Actual vs Estimate), Queue & Overview ────────────

export async function listProductionOrders(pool, orgId, filters = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['wpo.organization_id = ?'];
        const params = [orgId];
        if (filters.status) {
            clauses.push('wpo.status = ?');
            params.push(filters.status);
        }
        if (filters.loom_id) {
            clauses.push('wpo.loom_id = ?');
            params.push(Number(filters.loom_id));
        }
        const rows = await conn.query(
            `SELECT wpo.*,
                    fc.construction_code, fc.construction_name, fc.version AS construction_version,
                    fc.warp_yarn_spec_id, fc.weft_yarn_spec_id,
                    wy.spec_code AS warp_spec_code, wy.yarn_name AS warp_yarn_name, wy.unit AS warp_unit,
                    fy.spec_code AS weft_spec_code, fy.yarn_name AS weft_yarn_name, fy.unit AS weft_unit,
                    wl.loom_code, wl.loom_name, wl.status AS loom_status,
                    c.customer_name,
                    so.order_number AS sales_order_number,
                    GREATEST(0, ROUND(wpo.planned_qty - wpo.produced_qty, 2)) AS remaining_qty,
                    (SELECT COALESCE(SUM(CASE WHEN ym.movement_type='issue' THEN ym.quantity WHEN ym.movement_type='return' THEN -ym.quantity ELSE 0 END),0)
                     FROM yarn_movements ym
                     JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
                     WHERE ym.organization_id = wpo.organization_id
                       AND ym.production_order_id = wpo.production_order_id
                       AND yl.yarn_spec_id = fc.warp_yarn_spec_id) AS actual_warp_issued_qty,
                    (SELECT COALESCE(SUM(CASE WHEN ym.movement_type='issue' THEN ym.quantity WHEN ym.movement_type='return' THEN -ym.quantity ELSE 0 END),0)
                     FROM yarn_movements ym
                     JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
                     WHERE ym.organization_id = wpo.organization_id
                       AND ym.production_order_id = wpo.production_order_id
                       AND yl.yarn_spec_id = fc.weft_yarn_spec_id) AS actual_weft_issued_qty,
                    (SELECT COALESCE(SUM(yl.available_qty),0)
                     FROM yarn_lots yl
                     WHERE yl.organization_id = wpo.organization_id
                       AND yl.yarn_spec_id = fc.warp_yarn_spec_id
                       AND yl.quality_status = 'approved') AS store_warp_available_qty,
                    (SELECT COALESCE(SUM(yl.available_qty),0)
                     FROM yarn_lots yl
                     WHERE yl.organization_id = wpo.organization_id
                       AND yl.yarn_spec_id = fc.weft_yarn_spec_id
                       AND yl.quality_status = 'approved') AS store_weft_available_qty,
                    (SELECT COALESCE(SUM(wgr.measured_length),0)
                     FROM weaving_grey_rolls wgr
                     WHERE wgr.organization_id = wpo.organization_id
                       AND wgr.production_order_id = wpo.production_order_id) AS received_roll_qty
             FROM weaving_production_orders wpo
             JOIN fabric_constructions fc ON fc.construction_id = wpo.construction_id AND fc.organization_id = wpo.organization_id
             JOIN yarn_specs wy ON wy.yarn_spec_id = fc.warp_yarn_spec_id AND wy.organization_id = fc.organization_id
             JOIN yarn_specs fy ON fy.yarn_spec_id = fc.weft_yarn_spec_id AND fy.organization_id = fc.organization_id
             LEFT JOIN weaving_looms wl ON wl.loom_id = wpo.loom_id AND wl.organization_id = wpo.organization_id
             LEFT JOIN customers c ON c.customer_id = wpo.customer_id AND c.organization_id = wpo.organization_id
             LEFT JOIN orders so ON so.order_id = wpo.sales_order_id AND so.organization_id = wpo.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY
                CASE WHEN wpo.status IN ('completed','cancelled') THEN 1 ELSE 0 END ASC,
                CASE wpo.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC,
                wpo.due_date IS NULL ASC, wpo.due_date ASC, wpo.production_order_id DESC`,
            params
        );

        const today = toDateOnly(new Date(), true);
        return rows.map((r) => {
            const dueDate = toDateOnly(r.due_date, false);
            const warpNeededMore = Math.max(0, roundNum(Number(r.planned_warp_qty) - Number(r.actual_warp_issued_qty), 3));
            const weftNeededMore = Math.max(0, roundNum(Number(r.planned_weft_qty) - Number(r.actual_weft_issued_qty), 3));
            const warpShortage = !['completed', 'cancelled'].includes(r.status) && Number(r.store_warp_available_qty) + 1e-6 < warpNeededMore;
            const weftShortage = !['completed', 'cancelled'].includes(r.status) && Number(r.store_weft_available_qty) + 1e-6 < weftNeededMore;
            const isOverdue = Boolean(dueDate && !['completed', 'cancelled'].includes(r.status) && dueDate < today);
            return {
                ...r,
                due_date: dueDate,
                is_overdue: isOverdue,
                material_shortage: warpShortage || weftShortage,
                warp_shortage_qty: warpShortage ? roundNum(warpNeededMore - Number(r.store_warp_available_qty), 3) : 0,
                weft_shortage_qty: weftShortage ? roundNum(weftNeededMore - Number(r.store_weft_available_qty), 3) : 0,
            };
        });
    } finally {
        conn.release();
    }
}

export async function getProductionOrderDetail(pool, orgId, orderId) {
    const conn = await pool.getConnection();
    try {
        const orders = await listProductionOrders(pool, orgId);
        const order = orders.find((o) => Number(o.production_order_id) === Number(orderId));
        if (!order) throw new WeavingError('Production order not found in organization', 404);

        const [beams, shifts, movements, rolls] = await Promise.all([
            conn.query(
                `SELECT wb.*, wl.loom_code, yl.lot_code AS warp_lot_code
                 FROM weaving_beams wb
                 LEFT JOIN weaving_looms wl ON wl.loom_id = wb.loom_id AND wl.organization_id = wb.organization_id
                 LEFT JOIN yarn_lots yl ON yl.yarn_lot_id = wb.warp_yarn_lot_id AND yl.organization_id = wb.organization_id
                 WHERE wb.organization_id = ? AND wb.production_order_id = ?
                 ORDER BY wb.beam_id DESC`,
                [orgId, orderId]
            ),
            conn.query(
                `SELECT wse.*, wl.loom_code, wb.beam_code
                 FROM weaving_shift_entries wse
                 JOIN weaving_looms wl ON wl.loom_id = wse.loom_id AND wl.organization_id = wse.organization_id
                 LEFT JOIN weaving_beams wb ON wb.beam_id = wse.beam_id AND wb.organization_id = wse.organization_id
                 WHERE wse.organization_id = ? AND wse.production_order_id = ?
                 ORDER BY wse.report_date DESC, wse.shift_entry_id DESC`,
                [orgId, orderId]
            ),
            conn.query(
                `SELECT ym.*, yl.lot_code, ys.spec_code, ys.yarn_name
                 FROM yarn_movements ym
                 JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
                 JOIN yarn_specs ys ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
                 WHERE ym.organization_id = ? AND ym.production_order_id = ?
                 ORDER BY ym.created_at DESC, ym.movement_id DESC`,
                [orgId, orderId]
            ),
            conn.query(
                `SELECT wgr.*, wl.loom_code, wb.beam_code, t.status AS than_status, t.than_code
                 FROM weaving_grey_rolls wgr
                 LEFT JOIN weaving_looms wl ON wl.loom_id = wgr.loom_id AND wl.organization_id = wgr.organization_id
                 LEFT JOIN weaving_beams wb ON wb.beam_id = wgr.beam_id AND wb.organization_id = wgr.organization_id
                 LEFT JOIN thans t ON t.than_id = wgr.than_id AND t.organization_id = wgr.organization_id
                 WHERE wgr.organization_id = ? AND wgr.production_order_id = ?
                 ORDER BY wgr.roll_id DESC`,
                [orgId, orderId]
            ),
        ]);

        return {
            order,
            allowed_transitions: ALLOWED_ORDER_TRANSITIONS[order.status] || [],
            beams: beams.map((b) => ({ ...b, prep_date: toDateOnly(b.prep_date, false) })),
            shift_entries: shifts.map((s) => ({ ...s, report_date: toDateOnly(s.report_date, false) })),
            yarn_movements: movements,
            grey_rolls: rolls,
        };
    } finally {
        conn.release();
    }
}

export async function getWeavingOverview(pool, orgId) {
    const conn = await pool.getConnection();
    try {
        const [orders, looms, rollStats, yarnSummary, policy] = await Promise.all([
            listProductionOrders(pool, orgId),
            listLooms(pool, orgId),
            conn.query(
                `SELECT inspection_status,
                        COUNT(*) AS roll_count,
                        COALESCE(SUM(${sqlMeters('measured_length', 'unit')}), 0) AS total_length
                 FROM weaving_grey_rolls
                 WHERE organization_id = ?
                 GROUP BY inspection_status`,
                [orgId]
            ),
            conn.query(
                `SELECT
                    COUNT(*) AS lot_count,
                    COALESCE(SUM(CASE WHEN quality_status='approved' THEN available_qty ELSE 0 END), 0) AS approved_qty,
                    COALESCE(SUM(CASE WHEN quality_status='quarantine' THEN available_qty ELSE 0 END), 0) AS quarantine_qty
                 FROM yarn_lots
                 WHERE organization_id = ?`,
                [orgId]
            ),
            getWeavingPolicy(conn, orgId),
        ]);

        const byStatus = {};
        for (const o of orders) {
            byStatus[o.status] = (byStatus[o.status] || 0) + 1;
        }
        const overdueOrders = orders.filter((o) => o.is_overdue);
        const shortageOrders = orders.filter((o) => o.material_shortage);

        const loomOrderCounts = new Map();
        for (const o of orders) {
            if (o.loom_id && ACTIVE_LOOM_ORDER_STATUSES.includes(o.status)) {
                loomOrderCounts.set(o.loom_id, (loomOrderCounts.get(o.loom_id) || 0) + 1);
            }
        }
        const loomConflicts = looms
            .filter((l) => (loomOrderCounts.get(l.loom_id) || 0) > 1)
            .map((l) => ({ loom_id: l.loom_id, loom_code: l.loom_code, active_orders: loomOrderCounts.get(l.loom_id) }));

        const rollMap = {};
        for (const r of rollStats) {
            rollMap[r.inspection_status] = {
                count: Number(r.roll_count),
                length: roundNum(r.total_length, 2),
            };
        }

        const totalPlannedOpen = orders
            .filter((o) => !['completed', 'cancelled'].includes(o.status))
            .reduce((s, o) => s + lengthToMeters(o.planned_qty || 0, o.unit), 0);
        const totalProducedOpen = orders
            .filter((o) => !['completed', 'cancelled'].includes(o.status))
            .reduce((s, o) => s + lengthToMeters(o.produced_qty || 0, o.unit), 0);

        return {
            policy,
            orders_by_status: byStatus,
            queue_alerts: {
                overdue_count: overdueOrders.length,
                shortage_count: shortageOrders.length,
                loom_conflict_count: loomConflicts.length,
                overdue_orders: overdueOrders.slice(0, 10),
                shortage_orders: shortageOrders.slice(0, 10),
                loom_conflicts: loomConflicts,
            },
            wip: {
                open_orders: orders.filter((o) => !['completed', 'cancelled'].includes(o.status)).length,
                planned_qty: roundNum(totalPlannedOpen, 2),
                produced_qty: roundNum(totalProducedOpen, 2),
            },
            looms: {
                total: looms.length,
                active: looms.filter((l) => l.status === 'active').length,
                maintenance: looms.filter((l) => l.status === 'maintenance').length,
                busy: looms.filter((l) => l.active_order_number).length,
            },
            yarn: yarnSummary[0] || { lot_count: 0, approved_qty: 0, quarantine_qty: 0 },
            grey_rolls: rollMap,
            quality_holds: (rollMap.hold?.count || 0) + (rollMap.rework?.count || 0),
        };
    } finally {
        conn.release();
    }
}
