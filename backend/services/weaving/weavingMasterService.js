// backend/services/weaving/weavingMasterService.js
// Masters for grey-fabric weaving: yarn specifications, yarn lots (receipt/opening stock),
// versioned fabric constructions, looms, defect codes, and tenant weaving policy.

import { recordAudit } from '../auditService.js';
import {
    WeavingError,
    withTransaction,
    assertPositiveNumber,
    assertNonNegativeNumber,
    toDateOnly,
    getWeavingPolicy,
    setWeavingPolicy,
} from './weavingCommon.js';

const VALID_YARN_UNITS = new Set(['kg', 'cone', 'bag', 'lb']);
const VALID_YARN_QUALITY = new Set(['approved', 'quarantine', 'rejected']);
const VALID_OUTPUT_UNITS = new Set(['meter', 'yard']);
const VALID_LOOM_TYPES = new Set(['rapier', 'airjet', 'waterjet', 'projectile', 'shuttle', 'powerloom']);
const VALID_LOOM_STATUS = new Set(['active', 'maintenance', 'inactive']);
const VALID_DEFECT_SEVERITY = new Set(['minor', 'major', 'critical']);

const DEFAULT_DEFECT_CODES = [
    { defect_code: 'BRK_END', defect_name: 'Broken End (Warp)', severity: 'major', default_points: 2 },
    { defect_code: 'MISS_PICK', defect_name: 'Missing / Broken Pick (Weft)', severity: 'major', default_points: 2 },
    { defect_code: 'SLUB', defect_name: 'Slub / Thick Yarn', severity: 'minor', default_points: 1 },
    { defect_code: 'HOLE', defect_name: 'Hole / Tear', severity: 'critical', default_points: 4 },
    { defect_code: 'OIL_STAIN', defect_name: 'Oil / Grease Stain', severity: 'major', default_points: 3 },
    { defect_code: 'REED_MARK', defect_name: 'Reed Mark / Streak', severity: 'major', default_points: 2 },
];

export async function getOrgWeavingConfig(pool, orgId) {
    const conn = await pool.getConnection();
    try {
        return await getWeavingPolicy(conn, orgId);
    } finally {
        conn.release();
    }
}

export async function updateOrgWeavingConfig(pool, orgId, updates, actor = {}) {
    return withTransaction(pool, async (conn) => {
        const policy = await setWeavingPolicy(conn, orgId, updates);
        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.config.update',
            resourceType: 'weaving_config',
            resourceId: String(orgId),
            details: policy,
            ipAddress: actor.ipAddress,
        });
        return policy;
    });
}

// ── Yarn Specifications ───────────────────────────────────────────────────────

export async function listYarnSpecs(pool, orgId, { activeOnly = false } = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['ys.organization_id = ?'];
        const params = [orgId];
        if (activeOnly) clauses.push('ys.is_active = 1');

        return await conn.query(
            `SELECT ys.*,
                    COALESCE(SUM(CASE WHEN yl.quality_status = 'approved' THEN yl.available_qty ELSE 0 END), 0) AS approved_available_qty,
                    COALESCE(SUM(yl.available_qty), 0) AS total_available_qty
             FROM yarn_specs ys
             LEFT JOIN yarn_lots yl
               ON yl.yarn_spec_id = ys.yarn_spec_id AND yl.organization_id = ys.organization_id
             WHERE ${clauses.join(' AND ')}
             GROUP BY ys.yarn_spec_id
             ORDER BY ys.is_active DESC, ys.spec_code ASC`,
            params
        );
    } finally {
        conn.release();
    }
}

export async function createYarnSpec(pool, orgId, payload, actor = {}) {
    const spec_code = String(payload.spec_code || '').trim().toUpperCase();
    const yarn_name = String(payload.yarn_name || '').trim();
    const yarn_count = String(payload.yarn_count || '').trim();
    const unit = String(payload.unit || 'kg').trim().toLowerCase();
    const composition = String(payload.composition || '100% Cotton').trim();
    const ply = payload.ply !== undefined && payload.ply !== null ? Number(payload.ply) : 1;
    const twist = payload.twist ? String(payload.twist).trim() : null;
    const standard_cost_per_unit =
        payload.standard_cost_per_unit !== undefined && payload.standard_cost_per_unit !== '' && payload.standard_cost_per_unit !== null
            ? assertNonNegativeNumber(payload.standard_cost_per_unit, 'standard_cost_per_unit')
            : null;
    const is_active = payload.is_active === undefined ? 1 : payload.is_active ? 1 : 0;

    if (!spec_code) throw new WeavingError('spec_code is required', 400);
    if (!yarn_name) throw new WeavingError('yarn_name is required', 400);
    if (!yarn_count) throw new WeavingError('yarn_count is required', 400);
    if (!VALID_YARN_UNITS.has(unit)) {
        throw new WeavingError(`unit must be one of: ${[...VALID_YARN_UNITS].join(', ')}`, 400);
    }
    if (!Number.isInteger(ply) || ply < 1 || ply > 16) {
        throw new WeavingError('ply must be an integer between 1 and 16', 400);
    }

    return withTransaction(pool, async (conn) => {
        try {
            const res = await conn.query(
                `INSERT INTO yarn_specs
                    (organization_id, spec_code, yarn_name, yarn_count, unit, composition, ply, twist, standard_cost_per_unit, is_active, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [orgId, spec_code, yarn_name, yarn_count, unit, composition, ply, twist, standard_cost_per_unit, is_active, payload.notes || null]
            );
            const yarn_spec_id = Number(res.insertId);
            const [created] = await conn.query(
                'SELECT * FROM yarn_specs WHERE yarn_spec_id = ? AND organization_id = ?',
                [yarn_spec_id, orgId]
            );
            await recordAudit(conn, {
                orgId,
                userId: actor.user_id,
                username: actor.username,
                action: 'weaving.yarn_spec.create',
                resourceType: 'yarn_spec',
                resourceId: yarn_spec_id,
                details: { spec_code, yarn_count, unit },
                ipAddress: actor.ipAddress,
            });
            return created;
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Yarn spec code "${spec_code}" already exists`, 409, 'DUPLICATE_SPEC');
            }
            throw err;
        }
    });
}

export async function updateYarnSpec(pool, orgId, specId, payload, actor = {}) {
    return withTransaction(pool, async (conn) => {
        const [existing] = await conn.query(
            'SELECT * FROM yarn_specs WHERE yarn_spec_id = ? AND organization_id = ? FOR UPDATE',
            [specId, orgId]
        );
        if (!existing) throw new WeavingError('Yarn specification not found', 404);

        const nextName = payload.yarn_name !== undefined ? String(payload.yarn_name).trim() : existing.yarn_name;
        const nextActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : existing.is_active;
        const nextCost =
            payload.standard_cost_per_unit !== undefined
                ? payload.standard_cost_per_unit === null || payload.standard_cost_per_unit === ''
                    ? null
                    : assertNonNegativeNumber(payload.standard_cost_per_unit, 'standard_cost_per_unit')
                : existing.standard_cost_per_unit;

        if (!nextName) throw new WeavingError('yarn_name cannot be empty', 400);

        await conn.query(
            `UPDATE yarn_specs
             SET yarn_name = ?, is_active = ?, standard_cost_per_unit = ?, twist = ?, notes = ?
             WHERE yarn_spec_id = ? AND organization_id = ?`,
            [
                nextName,
                nextActive,
                nextCost,
                payload.twist !== undefined ? payload.twist : existing.twist,
                payload.notes !== undefined ? payload.notes : existing.notes,
                specId,
                orgId,
            ]
        );
        const [updated] = await conn.query(
            'SELECT * FROM yarn_specs WHERE yarn_spec_id = ? AND organization_id = ?',
            [specId, orgId]
        );
        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.yarn_spec.update',
            resourceType: 'yarn_spec',
            resourceId: specId,
            details: { is_active: nextActive, standard_cost_per_unit: nextCost },
            ipAddress: actor.ipAddress,
        });
        return updated;
    });
}

// ── Yarn Lots (Purchase Receipt / Opening Stock) ──────────────────────────────

export async function listYarnLots(pool, orgId, filters = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['yl.organization_id = ?'];
        const params = [orgId];
        if (filters.yarn_spec_id) {
            clauses.push('yl.yarn_spec_id = ?');
            params.push(Number(filters.yarn_spec_id));
        }
        if (filters.quality_status) {
            clauses.push('yl.quality_status = ?');
            params.push(filters.quality_status);
        }
        if (filters.available_only) {
            clauses.push('yl.available_qty > 0');
        }
        const rows = await conn.query(
            `SELECT yl.*,
                    ys.spec_code, ys.yarn_name, ys.yarn_count, ys.composition,
                    s.supplier_name,
                    po.po_number
             FROM yarn_lots yl
             JOIN yarn_specs ys
               ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
             LEFT JOIN suppliers s
               ON s.supplier_id = yl.supplier_id AND s.organization_id = yl.organization_id
             LEFT JOIN purchase_orders po
               ON po.po_id = yl.po_id AND po.organization_id = yl.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY yl.receipt_date DESC, yl.yarn_lot_id DESC`,
            params
        );
        return rows.map((r) => ({ ...r, receipt_date: toDateOnly(r.receipt_date, false) }));
    } finally {
        conn.release();
    }
}

export async function receiveYarnLot(pool, orgId, payload, actor = {}) {
    const yarn_spec_id = Number(payload.yarn_spec_id);
    const lot_code = String(payload.lot_code || '').trim().toUpperCase();
    const received_qty = assertPositiveNumber(payload.received_qty, 'received_qty');
    const receipt_date = toDateOnly(payload.receipt_date, true);
    const quality_status = String(payload.quality_status || 'approved').trim().toLowerCase();
    const supplier_id = payload.supplier_id ? Number(payload.supplier_id) : null;
    const po_id = payload.po_id ? Number(payload.po_id) : null;
    const warehouse_location = payload.warehouse_location ? String(payload.warehouse_location).trim() : null;
    const unit_cost =
        payload.unit_cost !== undefined && payload.unit_cost !== null && payload.unit_cost !== ''
            ? assertNonNegativeNumber(payload.unit_cost, 'unit_cost')
            : null;
    const idempotency_key = payload.idempotency_key ? String(payload.idempotency_key).trim() : null;

    if (!Number.isInteger(yarn_spec_id) || yarn_spec_id <= 0) {
        throw new WeavingError('yarn_spec_id is required', 400);
    }
    if (!lot_code) throw new WeavingError('lot_code is required', 400);
    if (!VALID_YARN_QUALITY.has(quality_status)) {
        throw new WeavingError(`quality_status must be one of: ${[...VALID_YARN_QUALITY].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        if (idempotency_key) {
            const [dupMove] = await conn.query(
                `SELECT movement_id, yarn_lot_id FROM yarn_movements
                 WHERE organization_id = ? AND idempotency_key = ?`,
                [orgId, idempotency_key]
            );
            if (dupMove) {
                const [existingLot] = await conn.query(
                    'SELECT * FROM yarn_lots WHERE yarn_lot_id = ? AND organization_id = ?',
                    [dupMove.yarn_lot_id, orgId]
                );
                return { ...existingLot, receipt_date: toDateOnly(existingLot.receipt_date, false), idempotentReplay: true };
            }
        }

        const [spec] = await conn.query(
            'SELECT yarn_spec_id, unit, is_active FROM yarn_specs WHERE yarn_spec_id = ? AND organization_id = ?',
            [yarn_spec_id, orgId]
        );
        if (!spec) throw new WeavingError('Yarn specification not found in organization', 404);

        const unit = payload.unit ? String(payload.unit).trim().toLowerCase() : spec.unit;
        if (unit !== spec.unit) {
            throw new WeavingError(
                `Unit mismatch: yarn spec unit is "${spec.unit}", received "${unit}". Implicit unit conversion is disabled.`,
                400,
                'UNIT_MISMATCH'
            );
        }

        if (supplier_id) {
            const [sup] = await conn.query(
                'SELECT supplier_id FROM suppliers WHERE supplier_id = ? AND organization_id = ?',
                [supplier_id, orgId]
            );
            if (!sup) throw new WeavingError('Supplier not found in organization', 404);
        }

        let referenceDoc = payload.reference_doc ? String(payload.reference_doc).trim() : null;
        if (po_id) {
            const [po] = await conn.query(
                'SELECT po_id, po_number FROM purchase_orders WHERE po_id = ? AND organization_id = ?',
                [po_id, orgId]
            );
            if (!po) throw new WeavingError('Purchase order not found in organization', 404);
            if (!referenceDoc) referenceDoc = po.po_number;
        }

        let yarn_lot_id;
        try {
            const ins = await conn.query(
                `INSERT INTO yarn_lots
                    (organization_id, yarn_spec_id, supplier_id, po_id, lot_code, receipt_date,
                     received_qty, available_qty, unit, unit_cost, warehouse_location, quality_status, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    orgId, yarn_spec_id, supplier_id, po_id, lot_code, receipt_date,
                    received_qty, received_qty, unit, unit_cost, warehouse_location, quality_status,
                    payload.notes || null,
                ]
            );
            yarn_lot_id = Number(ins.insertId);
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Yarn lot code "${lot_code}" already exists`, 409, 'DUPLICATE_LOT');
            }
            throw err;
        }

        await conn.query(
            `INSERT INTO yarn_movements
                (organization_id, yarn_lot_id, movement_type, quantity, unit, unit_cost,
                 source_location, destination_location, reference_doc, idempotency_key,
                 reason, actor_user_id, actor_username)
             VALUES (?, ?, 'receipt', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                yarn_lot_id,
                received_qty,
                unit,
                unit_cost,
                po_id ? 'PURCHASE_ORDER' : 'OPENING_OR_DIRECT',
                warehouse_location || 'YARN_STORE',
                referenceDoc || lot_code,
                idempotency_key,
                payload.reason || (po_id ? 'Yarn purchase receipt' : 'Opening / direct yarn receipt'),
                actor.user_id || null,
                actor.username || 'system',
            ]
        );

        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.yarn_lot.receive',
            resourceType: 'yarn_lot',
            resourceId: yarn_lot_id,
            details: { lot_code, yarn_spec_id, received_qty, unit, unit_cost, quality_status, po_id },
            ipAddress: actor.ipAddress,
        });

        const [lot] = await conn.query(
            `SELECT yl.*, ys.spec_code, ys.yarn_name, ys.yarn_count
             FROM yarn_lots yl
             JOIN yarn_specs ys ON ys.yarn_spec_id = yl.yarn_spec_id AND ys.organization_id = yl.organization_id
             WHERE yl.yarn_lot_id = ? AND yl.organization_id = ?`,
            [yarn_lot_id, orgId]
        );
        return { ...lot, receipt_date: toDateOnly(lot.receipt_date, false) };
    });
}

export async function updateYarnLotQuality(pool, orgId, lotId, { quality_status, reason }, actor = {}) {
    const status = String(quality_status || '').trim().toLowerCase();
    if (!VALID_YARN_QUALITY.has(status)) {
        throw new WeavingError(`quality_status must be one of: ${[...VALID_YARN_QUALITY].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        const [lot] = await conn.query(
            'SELECT * FROM yarn_lots WHERE yarn_lot_id = ? AND organization_id = ? FOR UPDATE',
            [lotId, orgId]
        );
        if (!lot) throw new WeavingError('Yarn lot not found', 404);

        const prev = lot.quality_status;
        await conn.query(
            'UPDATE yarn_lots SET quality_status = ? WHERE yarn_lot_id = ? AND organization_id = ?',
            [status, lotId, orgId]
        );
        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.yarn_lot.quality_change',
            resourceType: 'yarn_lot',
            resourceId: lotId,
            details: { from: prev, to: status, reason: reason || null },
            ipAddress: actor.ipAddress,
        });
        const [updated] = await conn.query(
            'SELECT * FROM yarn_lots WHERE yarn_lot_id = ? AND organization_id = ?',
            [lotId, orgId]
        );
        return { ...updated, receipt_date: toDateOnly(updated.receipt_date, false) };
    });
}

// ── Fabric Constructions (Versioned Specifications) ───────────────────────────

export async function listConstructions(pool, orgId, { activeOnly = false } = {}) {
    const conn = await pool.getConnection();
    try {
        const clauses = ['fc.organization_id = ?'];
        const params = [orgId];
        if (activeOnly) clauses.push('fc.is_active = 1');

        const rows = await conn.query(
            `SELECT fc.*,
                    wy.spec_code AS warp_spec_code, wy.yarn_name AS warp_yarn_name, wy.yarn_count AS warp_yarn_count, wy.unit AS warp_unit,
                    fy.spec_code AS weft_spec_code, fy.yarn_name AS weft_yarn_name, fy.yarn_count AS weft_yarn_count, fy.unit AS weft_unit,
                    p.product_name AS linked_product_name
             FROM fabric_constructions fc
             JOIN yarn_specs wy ON wy.yarn_spec_id = fc.warp_yarn_spec_id AND wy.organization_id = fc.organization_id
             JOIN yarn_specs fy ON fy.yarn_spec_id = fc.weft_yarn_spec_id AND fy.organization_id = fc.organization_id
             LEFT JOIN products p ON p.product_id = fc.product_id AND p.organization_id = fc.organization_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY fc.construction_code ASC, fc.version DESC`,
            params
        );
        return rows.map((r) => ({ ...r, effective_date: toDateOnly(r.effective_date, false) }));
    } finally {
        conn.release();
    }
}

export async function createConstruction(pool, orgId, payload, actor = {}) {
    const construction_code = String(payload.construction_code || '').trim().toUpperCase();
    const construction_name = String(payload.construction_name || '').trim();
    const warp_yarn_spec_id = Number(payload.warp_yarn_spec_id);
    const weft_yarn_spec_id = Number(payload.weft_yarn_spec_id);
    const target_width_inches = assertPositiveNumber(payload.target_width_inches, 'target_width_inches');
    const target_gsm =
        payload.target_gsm !== undefined && payload.target_gsm !== null && payload.target_gsm !== ''
            ? assertPositiveNumber(payload.target_gsm, 'target_gsm')
            : null;
    const epi = payload.epi !== undefined && payload.epi !== null && payload.epi !== '' ? assertPositiveNumber(payload.epi, 'epi') : null;
    const ppi = payload.ppi !== undefined && payload.ppi !== null && payload.ppi !== '' ? assertPositiveNumber(payload.ppi, 'ppi') : null;
    const warp_qty_per_output =
        payload.warp_qty_per_output !== undefined && payload.warp_qty_per_output !== ''
            ? assertPositiveNumber(payload.warp_qty_per_output, 'warp_qty_per_output')
            : 0.12;
    const weft_qty_per_output =
        payload.weft_qty_per_output !== undefined && payload.weft_qty_per_output !== ''
            ? assertPositiveNumber(payload.weft_qty_per_output, 'weft_qty_per_output')
            : 0.11;
    const shrinkage_allowance_pct =
        payload.shrinkage_allowance_pct !== undefined && payload.shrinkage_allowance_pct !== ''
            ? assertNonNegativeNumber(payload.shrinkage_allowance_pct, 'shrinkage_allowance_pct')
            : 2.0;
    const output_unit = String(payload.output_unit || 'meter').trim().toLowerCase();
    const effective_date = toDateOnly(payload.effective_date, true);
    const product_id = payload.product_id ? Number(payload.product_id) : null;

    if (!construction_code) throw new WeavingError('construction_code is required', 400);
    if (!construction_name) throw new WeavingError('construction_name is required', 400);
    if (!Number.isInteger(warp_yarn_spec_id) || !Number.isInteger(weft_yarn_spec_id)) {
        throw new WeavingError('warp_yarn_spec_id and weft_yarn_spec_id are required', 400);
    }
    if (!VALID_OUTPUT_UNITS.has(output_unit)) {
        throw new WeavingError(`output_unit must be one of: ${[...VALID_OUTPUT_UNITS].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        const specs = await conn.query(
            'SELECT yarn_spec_id FROM yarn_specs WHERE organization_id = ? AND yarn_spec_id IN (?, ?)',
            [orgId, warp_yarn_spec_id, weft_yarn_spec_id]
        );
        const foundIds = new Set(specs.map((s) => Number(s.yarn_spec_id)));
        if (!foundIds.has(warp_yarn_spec_id) || !foundIds.has(weft_yarn_spec_id)) {
            throw new WeavingError('Warp or weft yarn spec not found in organization', 404);
        }

        if (product_id) {
            const [prod] = await conn.query(
                'SELECT product_id FROM products WHERE product_id = ? AND organization_id = ?',
                [product_id, orgId]
            );
            if (!prod) throw new WeavingError('Linked product not found in organization', 404);
        }

        const [verRow] = await conn.query(
            `SELECT COALESCE(MAX(version), 0) AS max_ver
             FROM fabric_constructions
             WHERE organization_id = ? AND construction_code = ?`,
            [orgId, construction_code]
        );
        const version = Number(verRow?.max_ver || 0) + 1;

        const ins = await conn.query(
            `INSERT INTO fabric_constructions
                (organization_id, construction_code, construction_name, version, effective_date,
                 warp_yarn_spec_id, weft_yarn_spec_id, epi, ppi, target_width_inches, target_gsm,
                 warp_qty_per_output, weft_qty_per_output, shrinkage_allowance_pct, output_unit, product_id, is_active, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            [
                orgId, construction_code, construction_name, version, effective_date,
                warp_yarn_spec_id, weft_yarn_spec_id, epi, ppi, target_width_inches, target_gsm,
                warp_qty_per_output, weft_qty_per_output, shrinkage_allowance_pct, output_unit, product_id, payload.notes || null,
            ]
        );
        const construction_id = Number(ins.insertId);
        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.construction.create',
            resourceType: 'fabric_construction',
            resourceId: construction_id,
            details: { construction_code, version, effective_date, output_unit },
            ipAddress: actor.ipAddress,
        });
        const [created] = await conn.query(
            'SELECT * FROM fabric_constructions WHERE construction_id = ? AND organization_id = ?',
            [construction_id, orgId]
        );
        return { ...created, effective_date: toDateOnly(created.effective_date, false) };
    });
}

// ── Looms / Work Centers ──────────────────────────────────────────────────────

export async function listLooms(pool, orgId) {
    const conn = await pool.getConnection();
    try {
        return await conn.query(
            `SELECT wl.*,
                    (SELECT wpo.order_number FROM weaving_production_orders wpo
                     WHERE wpo.organization_id = wl.organization_id
                       AND wpo.loom_id = wl.loom_id
                       AND wpo.status IN ('planned','released','in_progress','partially_produced')
                     ORDER BY wpo.updated_at DESC LIMIT 1) AS active_order_number
             FROM weaving_looms wl
             WHERE wl.organization_id = ?
             ORDER BY wl.loom_code ASC`,
            [orgId]
        );
    } finally {
        conn.release();
    }
}

export async function createLoom(pool, orgId, payload, actor = {}) {
    const loom_code = String(payload.loom_code || '').trim().toUpperCase();
    const loom_name = String(payload.loom_name || '').trim();
    const loom_type = String(payload.loom_type || 'rapier').trim().toLowerCase();
    const status = String(payload.status || 'active').trim().toLowerCase();
    const reed_space_inches =
        payload.reed_space_inches !== undefined && payload.reed_space_inches !== null && payload.reed_space_inches !== ''
            ? assertPositiveNumber(payload.reed_space_inches, 'reed_space_inches')
            : null;
    const rpm = payload.rpm ? assertPositiveNumber(payload.rpm, 'rpm') : null;
    const daily_capacity_m =
        payload.daily_capacity_m !== undefined && payload.daily_capacity_m !== null && payload.daily_capacity_m !== ''
            ? assertPositiveNumber(payload.daily_capacity_m, 'daily_capacity_m')
            : null;

    if (!loom_code) throw new WeavingError('loom_code is required', 400);
    if (!loom_name) throw new WeavingError('loom_name is required', 400);
    if (!VALID_LOOM_TYPES.has(loom_type)) {
        throw new WeavingError(`loom_type must be one of: ${[...VALID_LOOM_TYPES].join(', ')}`, 400);
    }
    if (!VALID_LOOM_STATUS.has(status)) {
        throw new WeavingError(`status must be one of: ${[...VALID_LOOM_STATUS].join(', ')}`, 400);
    }

    return withTransaction(pool, async (conn) => {
        try {
            const ins = await conn.query(
                `INSERT INTO weaving_looms
                    (organization_id, loom_code, loom_name, loom_type, reed_space_inches, rpm, daily_capacity_m, location, status, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [orgId, loom_code, loom_name, loom_type, reed_space_inches, rpm, daily_capacity_m, payload.location || null, status, payload.notes || null]
            );
            const loom_id = Number(ins.insertId);
            await recordAudit(conn, {
                orgId,
                userId: actor.user_id,
                username: actor.username,
                action: 'weaving.loom.create',
                resourceType: 'weaving_loom',
                resourceId: loom_id,
                details: { loom_code, loom_type, status },
                ipAddress: actor.ipAddress,
            });
            const [created] = await conn.query(
                'SELECT * FROM weaving_looms WHERE loom_id = ? AND organization_id = ?',
                [loom_id, orgId]
            );
            return created;
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Loom code "${loom_code}" already exists`, 409, 'DUPLICATE_LOOM');
            }
            throw err;
        }
    });
}

export async function updateLoomStatus(pool, orgId, loomId, { status, location, notes }, actor = {}) {
    const nextStatus = status !== undefined ? String(status).trim().toLowerCase() : null;
    if (nextStatus && !VALID_LOOM_STATUS.has(nextStatus)) {
        throw new WeavingError(`status must be one of: ${[...VALID_LOOM_STATUS].join(', ')}`, 400);
    }
    return withTransaction(pool, async (conn) => {
        const [loom] = await conn.query(
            'SELECT * FROM weaving_looms WHERE loom_id = ? AND organization_id = ? FOR UPDATE',
            [loomId, orgId]
        );
        if (!loom) throw new WeavingError('Loom not found', 404);

        const resolvedStatus = nextStatus || loom.status;
        await conn.query(
            `UPDATE weaving_looms SET status = ?, location = ?, notes = ?
             WHERE loom_id = ? AND organization_id = ?`,
            [
                resolvedStatus,
                location !== undefined ? location : loom.location,
                notes !== undefined ? notes : loom.notes,
                loomId,
                orgId,
            ]
        );
        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.loom.update',
            resourceType: 'weaving_loom',
            resourceId: loomId,
            details: { from: loom.status, to: resolvedStatus },
            ipAddress: actor.ipAddress,
        });
        const [updated] = await conn.query(
            'SELECT * FROM weaving_looms WHERE loom_id = ? AND organization_id = ?',
            [loomId, orgId]
        );
        return updated;
    });
}

// ── Defect Classifications ────────────────────────────────────────────────────

export async function listDefectCodes(pool, orgId) {
    const conn = await pool.getConnection();
    try {
        return await conn.query(
            `SELECT * FROM weaving_defect_codes
             WHERE organization_id = ?
             ORDER BY is_active DESC, defect_code ASC`,
            [orgId]
        );
    } finally {
        conn.release();
    }
}

export async function createDefectCode(pool, orgId, payload, actor = {}) {
    const defect_code = String(payload.defect_code || '').trim().toUpperCase();
    const defect_name = String(payload.defect_name || '').trim();
    const severity = String(payload.severity || 'minor').trim().toLowerCase();
    const default_points = payload.default_points !== undefined ? Number(payload.default_points) : 1;

    if (!defect_code) throw new WeavingError('defect_code is required', 400);
    if (!defect_name) throw new WeavingError('defect_name is required', 400);
    if (!VALID_DEFECT_SEVERITY.has(severity)) {
        throw new WeavingError(`severity must be one of: ${[...VALID_DEFECT_SEVERITY].join(', ')}`, 400);
    }
    if (!Number.isInteger(default_points) || default_points < 0 || default_points > 20) {
        throw new WeavingError('default_points must be an integer between 0 and 20', 400);
    }

    return withTransaction(pool, async (conn) => {
        try {
            const ins = await conn.query(
                `INSERT INTO weaving_defect_codes
                    (organization_id, defect_code, defect_name, severity, default_points, is_active)
                 VALUES (?, ?, ?, ?, ?, 1)`,
                [orgId, defect_code, defect_name, severity, default_points]
            );
            const defect_id = Number(ins.insertId);
            await recordAudit(conn, {
                orgId,
                userId: actor.user_id,
                username: actor.username,
                action: 'weaving.defect_code.create',
                resourceType: 'weaving_defect_code',
                resourceId: defect_id,
                details: { defect_code, severity, default_points },
                ipAddress: actor.ipAddress,
            });
            const [created] = await conn.query(
                'SELECT * FROM weaving_defect_codes WHERE defect_id = ? AND organization_id = ?',
                [defect_id, orgId]
            );
            return created;
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                throw new WeavingError(`Defect code "${defect_code}" already exists`, 409, 'DUPLICATE_DEFECT');
            }
            throw err;
        }
    });
}

export async function seedDefaultDefectCodes(pool, orgId, actor = {}) {
    return withTransaction(pool, async (conn) => {
        for (const d of DEFAULT_DEFECT_CODES) {
            await conn.query(
                `INSERT IGNORE INTO weaving_defect_codes
                    (organization_id, defect_code, defect_name, severity, default_points, is_active)
                 VALUES (?, ?, ?, ?, ?, 1)`,
                [orgId, d.defect_code, d.defect_name, d.severity, d.default_points]
            );
        }
        await recordAudit(conn, {
            orgId,
            userId: actor.user_id,
            username: actor.username,
            action: 'weaving.defect_code.seed_defaults',
            resourceType: 'weaving_defect_code',
            resourceId: String(orgId),
            details: { count: DEFAULT_DEFECT_CODES.length },
            ipAddress: actor.ipAddress,
        });
        return conn.query('SELECT * FROM weaving_defect_codes WHERE organization_id = ? ORDER BY defect_code ASC', [orgId]);
    });
}
