// backend/services/weaving/weavingStockService.js
// Transactional yarn stock ledger: lot issues, returns, authorized adjustments,
// row locking (FOR UPDATE), idempotency-key protection, and bidirectional traceability.

import { recordAudit } from '../auditService.js';
import {
    WeavingError,
    withTransaction,
    assertPositiveNumber,
    roundNum,
} from './weavingCommon.js';

async function findDuplicateMovement(conn, orgId, idempotencyKey) {
    if (!idempotencyKey) return null;
    const [existing] = await conn.query(
        `SELECT ym.*, yl.lot_code, yl.available_qty
         FROM yarn_movements ym
         JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
         WHERE ym.organization_id = ? AND ym.idempotency_key = ?`,
        [orgId, idempotencyKey]
    );
    return existing || null;
}

async function validateLinkedTargets(conn, orgId, { production_order_id, beam_id, shift_entry_id }) {
    let order = null;
    if (production_order_id) {
        const [row] = await conn.query(
            `SELECT production_order_id, order_number, status
             FROM weaving_production_orders
             WHERE production_order_id = ? AND organization_id = ?`,
            [production_order_id, orgId]
        );
        if (!row) throw new WeavingError('Production order not found in organization', 404);
        order = row;
    }

    let beam = null;
    if (beam_id) {
        const [row] = await conn.query(
            `SELECT beam_id, beam_code, production_order_id, status, warp_qty_consumed
             FROM weaving_beams
             WHERE beam_id = ? AND organization_id = ? FOR UPDATE`,
            [beam_id, orgId]
        );
        if (!row) throw new WeavingError('Beam not found in organization', 404);
        if (production_order_id && row.production_order_id && Number(row.production_order_id) !== Number(production_order_id)) {
            throw new WeavingError('Beam belongs to a different production order', 400, 'BEAM_ORDER_MISMATCH');
        }
        beam = row;
    }

    if (shift_entry_id) {
        const [row] = await conn.query(
            `SELECT shift_entry_id FROM weaving_shift_entries
             WHERE shift_entry_id = ? AND organization_id = ?`,
            [shift_entry_id, orgId]
        );
        if (!row) throw new WeavingError('Shift entry not found in organization', 404);
    }

    return { order, beam };
}

export async function issueYarn(pool, orgId, payload, actor = {}) {
    const yarn_lot_id = Number(payload.yarn_lot_id);
    const quantity = assertPositiveNumber(payload.quantity, 'quantity');
    const production_order_id = payload.production_order_id ? Number(payload.production_order_id) : null;
    const beam_id = payload.beam_id ? Number(payload.beam_id) : null;
    const shift_entry_id = payload.shift_entry_id ? Number(payload.shift_entry_id) : null;
    const idempotency_key = payload.idempotency_key ? String(payload.idempotency_key).trim() : null;
    const allowQuarantineOverride = Boolean(payload.allow_quarantine_override);

    if (!Number.isInteger(yarn_lot_id) || yarn_lot_id <= 0) {
        throw new WeavingError('yarn_lot_id is required', 400);
    }
    if (!production_order_id && !beam_id) {
        throw new WeavingError('Either production_order_id or beam_id is required to issue yarn', 400);
    }

    return withTransaction(pool, async (conn) => {
        const dup = await findDuplicateMovement(conn, orgId, idempotency_key);
        if (dup) {
            return { idempotentReplay: true, movement: dup };
        }

        const [lot] = await conn.query(
            `SELECT yl.*, ys.spec_code, ys.standard_cost_per_unit
             FROM yarn_lots yl
             JOIN yarn_specs ys ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
             WHERE yl.yarn_lot_id = ? AND yl.organization_id = ? FOR UPDATE`,
            [yarn_lot_id, orgId]
        );
        if (!lot) throw new WeavingError('Yarn lot not found in organization', 404);

        const requestedUnit = payload.unit ? String(payload.unit).trim().toLowerCase() : lot.unit;
        if (requestedUnit !== lot.unit) {
            throw new WeavingError(
                `Unit mismatch: lot unit is "${lot.unit}", requested "${requestedUnit}"`,
                400,
                'UNIT_MISMATCH'
            );
        }

        if (lot.quality_status === 'rejected') {
            throw new WeavingError(`Cannot issue yarn from rejected lot "${lot.lot_code}"`, 400, 'LOT_REJECTED');
        }
        if (lot.quality_status === 'quarantine' && !allowQuarantineOverride) {
            throw new WeavingError(
                `Yarn lot "${lot.lot_code}" is in quarantine. Quarantine approval/override is required.`,
                409,
                'LOT_QUARANTINED'
            );
        }

        const { order, beam } = await validateLinkedTargets(conn, orgId, {
            production_order_id,
            beam_id,
            shift_entry_id,
        });
        if (order && (order.status === 'cancelled' || order.status === 'draft')) {
            throw new WeavingError(
                `Cannot issue yarn to order "${order.order_number}" in status "${order.status}"`,
                409,
                'ORDER_NOT_ISSUABLE'
            );
        }

        const avail = Number(lot.available_qty);
        if (avail + 1e-6 < quantity) {
            throw new WeavingError(
                `Insufficient yarn stock in lot "${lot.lot_code}": available ${avail} ${lot.unit}, requested ${quantity} ${lot.unit}`,
                409,
                'INSUFFICIENT_YARN_STOCK',
                { available_qty: avail, requested_qty: quantity, unit: lot.unit }
            );
        }

        const nextAvail = roundNum(avail - quantity, 3);
        await conn.query(
            'UPDATE yarn_lots SET available_qty = ? WHERE yarn_lot_id = ? AND organization_id = ?',
            [nextAvail, yarn_lot_id, orgId]
        );

        if (beam) {
            const nextBeamWarp = roundNum(Number(beam.warp_qty_consumed || 0) + quantity, 3);
            await conn.query(
                'UPDATE weaving_beams SET warp_qty_consumed = ? WHERE beam_id = ? AND organization_id = ?',
                [nextBeamWarp, beam.beam_id, orgId]
            );
        }

        const effectiveCost = lot.unit_cost !== null ? Number(lot.unit_cost) : null;
        const ins = await conn.query(
            `INSERT INTO yarn_movements
                (organization_id, yarn_lot_id, production_order_id, beam_id, shift_entry_id,
                 movement_type, quantity, unit, unit_cost, source_location, destination_location,
                 reference_doc, idempotency_key, reason, actor_user_id, actor_username)
             VALUES (?, ?, ?, ?, ?, 'issue', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                yarn_lot_id,
                production_order_id,
                beam_id,
                shift_entry_id,
                quantity,
                lot.unit,
                effectiveCost,
                lot.warehouse_location || 'YARN_STORE',
                payload.destination_location || (order ? order.order_number : beam?.beam_code || 'WEAVING_FLOOR'),
                payload.reference_doc || (order ? order.order_number : beam?.beam_code || null),
                idempotency_key,
                payload.reason || 'Yarn issued to weaving',
                actor.user_id || null,
                actor.username || 'system',
            ]
        );
        const movement_id = Number(ins.insertId);

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.yarn.issue',
            resourceType: 'yarn_lot',
            resourceId: yarn_lot_id,
            details: {
                movement_id,
                lot_code: lot.lot_code,
                quantity,
                unit: lot.unit,
                production_order_id,
                beam_id,
                remaining_available_qty: nextAvail,
                quarantine_override: allowQuarantineOverride && lot.quality_status === 'quarantine',
            },
            ipAddress: actor.ipAddress,
        });

        const [movement] = await conn.query(
            `SELECT ym.*, yl.lot_code, yl.available_qty
             FROM yarn_movements ym
             JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
             WHERE ym.movement_id = ? AND ym.organization_id = ?`,
            [movement_id, orgId]
        );
        return { idempotentReplay: false, movement };
    });
}

export async function returnYarn(pool, orgId, payload, actor = {}) {
    const yarn_lot_id = Number(payload.yarn_lot_id);
    const quantity = assertPositiveNumber(payload.quantity, 'quantity');
    const production_order_id = payload.production_order_id ? Number(payload.production_order_id) : null;
    const beam_id = payload.beam_id ? Number(payload.beam_id) : null;
    const idempotency_key = payload.idempotency_key ? String(payload.idempotency_key).trim() : null;

    if (!Number.isInteger(yarn_lot_id) || yarn_lot_id <= 0) {
        throw new WeavingError('yarn_lot_id is required', 400);
    }

    return withTransaction(pool, async (conn) => {
        const dup = await findDuplicateMovement(conn, orgId, idempotency_key);
        if (dup) {
            return { idempotentReplay: true, movement: dup };
        }

        const [lot] = await conn.query(
            'SELECT * FROM yarn_lots WHERE yarn_lot_id = ? AND organization_id = ? FOR UPDATE',
            [yarn_lot_id, orgId]
        );
        if (!lot) throw new WeavingError('Yarn lot not found in organization', 404);

        const requestedUnit = payload.unit ? String(payload.unit).trim().toLowerCase() : lot.unit;
        if (requestedUnit !== lot.unit) {
            throw new WeavingError(
                `Unit mismatch: lot unit is "${lot.unit}", requested "${requestedUnit}"`,
                400,
                'UNIT_MISMATCH'
            );
        }

        const { order, beam } = await validateLinkedTargets(conn, orgId, {
            production_order_id,
            beam_id,
            shift_entry_id: null,
        });

        // Guard against returning more to a lot than was issued to that order (when returning against an order)
        if (production_order_id) {
            const [issuedSummary] = await conn.query(
                `SELECT
                    COALESCE(SUM(CASE WHEN movement_type = 'issue' THEN quantity ELSE 0 END), 0) AS issued_qty,
                    COALESCE(SUM(CASE WHEN movement_type = 'return' THEN quantity ELSE 0 END), 0) AS returned_qty
                 FROM yarn_movements
                 WHERE organization_id = ? AND yarn_lot_id = ? AND production_order_id = ?`,
                [orgId, yarn_lot_id, production_order_id]
            );
            const netIssued = Number(issuedSummary?.issued_qty || 0) - Number(issuedSummary?.returned_qty || 0);
            if (quantity > netIssued + 1e-6) {
                throw new WeavingError(
                    `Cannot return ${quantity} ${lot.unit}: net issued from lot "${lot.lot_code}" to order "${order.order_number}" is only ${roundNum(netIssued, 3)} ${lot.unit}`,
                    409,
                    'RETURN_EXCEEDS_ISSUED'
                );
            }
        }

        const nextAvail = roundNum(Number(lot.available_qty) + quantity, 3);
        await conn.query(
            'UPDATE yarn_lots SET available_qty = ? WHERE yarn_lot_id = ? AND organization_id = ?',
            [nextAvail, yarn_lot_id, orgId]
        );

        if (beam) {
            const nextBeamWarp = Math.max(0, roundNum(Number(beam.warp_qty_consumed || 0) - quantity, 3));
            await conn.query(
                'UPDATE weaving_beams SET warp_qty_consumed = ? WHERE beam_id = ? AND organization_id = ?',
                [nextBeamWarp, beam.beam_id, orgId]
            );
        }

        const ins = await conn.query(
            `INSERT INTO yarn_movements
                (organization_id, yarn_lot_id, production_order_id, beam_id,
                 movement_type, quantity, unit, unit_cost, source_location, destination_location,
                 reference_doc, idempotency_key, reason, actor_user_id, actor_username)
             VALUES (?, ?, ?, ?, 'return', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                yarn_lot_id,
                production_order_id,
                beam_id,
                quantity,
                lot.unit,
                lot.unit_cost !== null ? Number(lot.unit_cost) : null,
                order ? order.order_number : beam?.beam_code || 'WEAVING_FLOOR',
                lot.warehouse_location || 'YARN_STORE',
                payload.reference_doc || (order ? order.order_number : null),
                idempotency_key,
                payload.reason || 'Unused yarn returned to store',
                actor.user_id || null,
                actor.username || 'system',
            ]
        );
        const movement_id = Number(ins.insertId);

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.yarn.return',
            resourceType: 'yarn_lot',
            resourceId: yarn_lot_id,
            details: { movement_id, lot_code: lot.lot_code, quantity, unit: lot.unit, production_order_id, nextAvail },
            ipAddress: actor.ipAddress,
        });

        const [movement] = await conn.query(
            `SELECT ym.*, yl.lot_code, yl.available_qty
             FROM yarn_movements ym
             JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
             WHERE ym.movement_id = ? AND ym.organization_id = ?`,
            [movement_id, orgId]
        );
        return { idempotentReplay: false, movement };
    });
}

export async function adjustYarnStock(pool, orgId, payload, actor = {}) {
    const yarn_lot_id = Number(payload.yarn_lot_id);
    const quantity_delta = Number(payload.quantity_delta);
    const reason = String(payload.reason || '').trim();
    const movement_type = payload.movement_type === 'wastage' ? 'wastage' : 'adjustment';
    const idempotency_key = payload.idempotency_key ? String(payload.idempotency_key).trim() : null;

    if (!Number.isInteger(yarn_lot_id) || yarn_lot_id <= 0) {
        throw new WeavingError('yarn_lot_id is required', 400);
    }
    if (!Number.isFinite(quantity_delta) || quantity_delta === 0) {
        throw new WeavingError('quantity_delta must be a non-zero number', 400);
    }
    if (movement_type === 'wastage' && quantity_delta > 0) {
        throw new WeavingError('wastage adjustment must use a negative quantity_delta', 400);
    }
    if (!reason) {
        throw new WeavingError('reason is required for yarn stock adjustments', 400);
    }

    return withTransaction(pool, async (conn) => {
        const dup = await findDuplicateMovement(conn, orgId, idempotency_key);
        if (dup) {
            return { idempotentReplay: true, movement: dup };
        }

        const [lot] = await conn.query(
            'SELECT * FROM yarn_lots WHERE yarn_lot_id = ? AND organization_id = ? FOR UPDATE',
            [yarn_lot_id, orgId]
        );
        if (!lot) throw new WeavingError('Yarn lot not found in organization', 404);

        const nextAvail = roundNum(Number(lot.available_qty) + quantity_delta, 3);
        if (nextAvail < 0) {
            throw new WeavingError(
                `Adjustment would make stock negative for lot "${lot.lot_code}" (current ${lot.available_qty}, delta ${quantity_delta})`,
                409,
                'NEGATIVE_STOCK'
            );
        }

        await conn.query(
            'UPDATE yarn_lots SET available_qty = ? WHERE yarn_lot_id = ? AND organization_id = ?',
            [nextAvail, yarn_lot_id, orgId]
        );

        const ins = await conn.query(
            `INSERT INTO yarn_movements
                (organization_id, yarn_lot_id, production_order_id, movement_type, quantity, unit, unit_cost,
                 source_location, destination_location, reference_doc, idempotency_key, reason, actor_user_id, actor_username)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                yarn_lot_id,
                payload.production_order_id ? Number(payload.production_order_id) : null,
                movement_type,
                quantity_delta,
                lot.unit,
                lot.unit_cost !== null ? Number(lot.unit_cost) : null,
                lot.warehouse_location || 'YARN_STORE',
                'ADJUSTMENT',
                payload.reference_doc || null,
                idempotency_key,
                reason,
                actor.user_id || null,
                actor.username || 'system',
            ]
        );
        const movement_id = Number(ins.insertId);

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: `weaving.yarn.${movement_type}`,
            resourceType: 'yarn_lot',
            resourceId: yarn_lot_id,
            details: { movement_id, lot_code: lot.lot_code, quantity_delta, nextAvail, reason },
            ipAddress: actor.ipAddress,
        });

        const [movement] = await conn.query(
            `SELECT ym.*, yl.lot_code, yl.available_qty
             FROM yarn_movements ym
             JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
             WHERE ym.movement_id = ? AND ym.organization_id = ?`,
            [movement_id, orgId]
        );
        return { idempotentReplay: false, movement };
    });
}

export async function listYarnMovements(pool, orgId, filters = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['ym.organization_id = ?'];
        const params = [orgId];
        if (filters.yarn_lot_id) {
            clauses.push('ym.yarn_lot_id = ?');
            params.push(Number(filters.yarn_lot_id));
        }
        if (filters.production_order_id) {
            clauses.push('ym.production_order_id = ?');
            params.push(Number(filters.production_order_id));
        }
        if (filters.movement_type) {
            clauses.push('ym.movement_type = ?');
            params.push(filters.movement_type);
        }
        return await conn.query(
            `SELECT ym.*,
                    yl.lot_code, ys.spec_code, ys.yarn_name,
                    wpo.order_number,
                    wb.beam_code
             FROM yarn_movements ym
             JOIN yarn_lots yl ON yl.yarn_lot_id = ym.yarn_lot_id AND yl.organization_id = ym.organization_id
             JOIN yarn_specs ys ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
             LEFT JOIN weaving_production_orders wpo ON wpo.production_order_id = ym.production_order_id AND wpo.organization_id = ym.organization_id
             LEFT JOIN weaving_beams wb ON wb.beam_id = ym.beam_id AND wb.organization_id = ym.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY ym.created_at DESC, ym.movement_id DESC
             LIMIT 250`,
            params
        );
    } finally {
        conn.release();
    }
}

export async function getLotTraceability(pool, orgId, lotId) {
    const conn = await pool.getConnection();
    try {
        const [lot] = await conn.query(
            `SELECT yl.*, ys.spec_code, ys.yarn_name, ys.yarn_count, s.supplier_name, po.po_number
             FROM yarn_lots yl
             JOIN yarn_specs ys ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
             LEFT JOIN suppliers s ON s.supplier_id = yl.supplier_id AND s.organization_id = yl.organization_id
             LEFT JOIN purchase_orders po ON po.po_id = yl.po_id AND po.organization_id = yl.organization_id
             WHERE yl.yarn_lot_id = ? AND yl.organization_id = ?`,
            [lotId, orgId]
        );
        if (!lot) throw new WeavingError('Yarn lot not found', 404);

        const movements = await conn.query(
            `SELECT ym.*, wpo.order_number, wb.beam_code
             FROM yarn_movements ym
             LEFT JOIN weaving_production_orders wpo ON wpo.production_order_id = ym.production_order_id AND wpo.organization_id = ym.organization_id
             LEFT JOIN weaving_beams wb ON wb.beam_id = ym.beam_id AND wb.organization_id = ym.organization_id
             WHERE ym.organization_id = ? AND ym.yarn_lot_id = ?
             ORDER BY ym.created_at ASC, ym.movement_id ASC`,
            [orgId, lotId]
        );

        const productionOrders = await conn.query(
            `SELECT DISTINCT wpo.production_order_id, wpo.order_number, wpo.status,
                    fc.construction_code, fc.construction_name
             FROM yarn_movements ym
             JOIN weaving_production_orders wpo ON wpo.production_order_id = ym.production_order_id AND wpo.organization_id = ym.organization_id
             JOIN fabric_constructions fc ON fc.construction_id = wpo.construction_id AND fc.organization_id = wpo.organization_id
             WHERE ym.organization_id = ? AND ym.yarn_lot_id = ? AND ym.movement_type IN ('issue','return')`,
            [orgId, lotId]
        );

        const greyRolls = await conn.query(
            `SELECT DISTINCT wgr.roll_id, wgr.roll_code, wgr.measured_length, wgr.unit,
                    wgr.inspection_status, wgr.grade, wgr.than_id, wpo.order_number
             FROM yarn_movements ym
             JOIN weaving_production_orders wpo ON wpo.production_order_id = ym.production_order_id AND wpo.organization_id = ym.organization_id
             JOIN weaving_grey_rolls wgr ON wgr.production_order_id = wpo.production_order_id AND wgr.organization_id = wpo.organization_id
             WHERE ym.organization_id = ? AND ym.yarn_lot_id = ? AND ym.movement_type = 'issue'`,
            [orgId, lotId]
        );

        return { lot, movements, production_orders: productionOrders, downstream_grey_rolls: greyRolls };
    } finally {
        conn.release();
    }
}
