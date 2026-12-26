// backend/services/floorService.js
// What the phone screens need: which jobs a person sees, finding a roll by its code, moving a rack.

import { recordAudit } from './auditService.js';
import { invalidatePortalCaches } from './cacheInvalidation.js';
import { WeavingError as DomainError, withTransaction } from './weaving/weavingCommon.js';

export const FLOOR_JOBS = Object.freeze(['weave', 'grey', 'check', 'process', 'store']);

const parseJobs = (v) => (v === null || v === undefined ? [...FLOOR_JOBS] : v.split(',').filter((j) => FLOOR_JOBS.includes(j)));

export async function getMyJobs(pool, orgId, user) {
    const [row] = await pool.query(
        'SELECT floor_jobs FROM organization_members WHERE organization_id = ? AND user_id = ?',
        [orgId, user.user_id]
    );
    return parseJobs(row?.floor_jobs);
}

export async function listStaffJobs(pool, orgId) {
    const rows = await pool.query(
        `SELECT om.member_id, u.username, om.floor_jobs
         FROM organization_members om JOIN users u ON u.user_id = om.user_id
         WHERE om.organization_id = ? AND om.role = 'staff' AND om.is_active = 1 ORDER BY u.username`,
        [orgId]
    );
    return rows.map((r) => ({ member_id: r.member_id, username: r.username, jobs: parseJobs(r.floor_jobs) }));
}

export async function setStaffJobs(pool, orgId, memberId, jobs, actor = {}) {
    if (!Array.isArray(jobs) || jobs.length === 0 || jobs.some((j) => !FLOOR_JOBS.includes(j))) {
        throw new DomainError('Choose at least one job', 400);
    }
    const [member] = await pool.query(
        `SELECT member_id FROM organization_members WHERE member_id = ? AND organization_id = ? AND role = 'staff'`, [memberId, orgId]);
    if (!member) throw new DomainError('Staff member not found', 404);
    const picked = FLOOR_JOBS.filter((j) => jobs.includes(j));
    await pool.query('UPDATE organization_members SET floor_jobs = ? WHERE member_id = ? AND organization_id = ?',
        [picked.length === FLOOR_JOBS.length ? null : picked.join(','), memberId, orgId]);
    await recordAudit(pool, {
        orgId, userId: actor.user_id, username: actor.username, ipAddress: actor.ipAddress,
        action: 'setup.floor_jobs', resourceType: 'member', resourceId: memberId, details: { jobs: picked },
    });
    return listStaffJobs(pool, orgId);
}

/** Finds a stock roll, an unchecked grey roll or a process lot from the code on its label. */
export async function scanCode(pool, orgId, rawCode) {
    const code = String(rawCode || '').trim();
    if (!code || code.length > 60) throw new DomainError('Scan or type a code', 400);

    const [stock] = await pool.query(
        `SELECT t.than_id, t.than_code, t.fabric_type, t.color, t.design, t.remaining_stock, t.warehouse_location, t.status,
                g.roll_id, g.inspection_status, o.output_id, o.lot_id, o.disposition, l.status AS lot_status
         FROM thans t
         LEFT JOIN weaving_grey_rolls g ON g.roll_id = t.weaving_roll_id AND g.organization_id = t.organization_id
         LEFT JOIN process_lot_outputs o ON o.than_id = t.than_id AND o.organization_id = t.organization_id
         LEFT JOIN process_lots l ON l.lot_id = o.lot_id AND l.organization_id = o.organization_id
         WHERE t.organization_id = ? AND t.than_code = ?`,
        [orgId, code]
    );
    if (stock) {
        const inspect = stock.roll_id
            ? { kind: 'grey', roll_id: stock.roll_id }
            : stock.output_id && stock.lot_status === 'partially_received'
                ? { kind: 'output', lot_id: stock.lot_id, output_id: stock.output_id }
                : null;
        return {
            kind: 'roll', code: stock.than_code, than_id: stock.than_id, fabric: stock.fabric_type,
            color: stock.color, design: stock.design, length: Number(stock.remaining_stock), unit: 'meter',
            location: stock.warehouse_location, quality: stock.inspection_status || stock.disposition || null,
            stock_status: stock.status, inspect,
        };
    }
    const [grey] = await pool.query(
        `SELECT g.roll_id, g.roll_code, g.measured_length, g.unit, g.warehouse_location, g.inspection_status, c.construction_name
         FROM weaving_grey_rolls g
         JOIN fabric_constructions c ON c.construction_id = g.construction_id AND c.organization_id = g.organization_id
         WHERE g.organization_id = ? AND g.roll_code = ?`,
        [orgId, code]
    );
    if (grey) {
        return {
            kind: 'roll', code: grey.roll_code, than_id: null, fabric: grey.construction_name, color: null, design: null,
            length: Number(grey.measured_length), unit: grey.unit, location: grey.warehouse_location,
            quality: grey.inspection_status, stock_status: null, inspect: { kind: 'grey', roll_id: grey.roll_id },
        };
    }
    const [lot] = await pool.query(
        'SELECT lot_id, lot_number, process_type, target_color, target_design, status FROM process_lots WHERE organization_id = ? AND lot_number = ?',
        [orgId, code]
    );
    if (lot) return { kind: 'lot', code: lot.lot_number, ...lot };
    throw new DomainError(`Nothing found for "${code}"`, 404, 'CODE_NOT_FOUND');
}

export async function moveRoll(pool, orgId, payload, actor = {}) {
    const to = String(payload.to_location || '').trim().slice(0, 80);
    if (!to) throw new DomainError('Enter the new rack', 400);
    const result = await withTransaction(pool, async (conn) => {
        const [roll] = await conn.query(
            'SELECT than_id, than_code, warehouse_location, remaining_stock FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE',
            [Number(payload.than_id) || 0, orgId]
        );
        if (!roll) throw new DomainError('Roll not found', 404);
        if (Number(roll.remaining_stock) <= 0) throw new DomainError(`Roll "${roll.than_code}" has no stock left`, 409, 'ROLL_EMPTY');
        if (roll.warehouse_location !== to) {
            await conn.query('UPDATE thans SET warehouse_location = ? WHERE than_id = ?', [to, roll.than_id]);
            await conn.query(
                `INSERT INTO inventory_movements
                    (organization_id, than_id, movement_type, quantity, from_location, to_location, reference_type, reference_id, notes)
                 VALUES (?, ?, 'transfer', ?, ?, ?, 'rack_transfer', ?, ?)`,
                [orgId, roll.than_id, roll.remaining_stock, roll.warehouse_location, to, roll.than_id, `Moved by ${actor.username || 'floor'}`]
            );
        }
        return { code: roll.than_code, location: to };
    });
    invalidatePortalCaches(orgId);
    return result;
}

export async function listFloorWork(pool, orgId) {
    const [orders, lots] = await Promise.all([
        pool.query(
            `SELECT o.production_order_id, o.order_number, o.unit, o.planned_qty, o.produced_qty, o.loom_id, l.loom_code, c.construction_name
             FROM weaving_production_orders o
             JOIN fabric_constructions c ON c.construction_id = o.construction_id AND c.organization_id = o.organization_id
             LEFT JOIN weaving_looms l ON l.loom_id = o.loom_id AND l.organization_id = o.organization_id
             WHERE o.organization_id = ? AND o.status IN ('released','in_progress','partially_produced')
             ORDER BY l.loom_code, o.production_order_id`, [orgId]),
        pool.query(
            `SELECT l.lot_id, l.lot_number, l.process_type, l.target_color, l.target_design, s.supplier_name AS job_worker
             FROM process_lots l
             LEFT JOIN suppliers s ON s.supplier_id = l.supplier_id AND s.organization_id = l.organization_id
             WHERE l.organization_id = ? AND l.status IN ('in_process','partially_received') ORDER BY l.lot_id DESC LIMIT 200`, [orgId]),
    ]);
    return { orders, lots };
}
