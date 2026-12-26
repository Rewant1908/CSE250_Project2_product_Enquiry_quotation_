// backend/services/processing/processLotService.js
// Lot engine for every fabric-in / fabric-out process, in-house or at a job worker.
//
// Rules that keep stock and cost honest:
//   - Issuing deducts metres from the source roll under a row lock, so the same metres can never
//     be sold and processed at once. Issues post as 'transfer', not 'stock_out': stock_out drives
//     the sales-velocity trigger and would make dead stock look fast-moving.
//   - Received rolls become ordinary `thans`, so they can be sold or issued to the next process.
//   - Until a lot closes, output cost is an estimate based on expected loss. Closing replaces it
//     with actual cost, where accepted metres absorb normal loss and rejects.
//   - Loss above the allowance needs an approver and a written reason.

import { recordAudit } from '../auditService.js';
import { invalidatePortalCaches } from '../cacheInvalidation.js';
import {
    WeavingError as DomainError,
    withTransaction,
    assertPositiveNumber,
    assertNonNegativeNumber,
    toDateOnly,
    roundNum,
} from '../weaving/weavingCommon.js';
import { sqlMeters } from '../units.js';
import { assertModuleOn, getModulesOff } from '../moduleService.js';
import { PROCESSES, LOT_PROCESSES } from './processCatalogue.js';

const OPEN_STATUSES = ['in_process', 'partially_received'];
const COST_TYPES = new Set(['dyes_chemicals', 'labor', 'power_steam', 'freight', 'overhead', 'other']);
const GRADES = new Set(['A', 'B', 'C', 'Reject']);
const THAN_STATUS = Object.freeze({ accepted: 'available', hold: 'reserved', rejected: 'damaged' });
// Stentering can lengthen fabric slightly; more gain than this is almost always a typing error.
const MAX_GAIN_PCT = 10;
// Measuring tolerance on top of the expected loss before approval is required.
const LOSS_TOLERANCE_PCT = 1;
const REMNANT_METERS = 3;
const EPS = 1e-6;

const text = (v, max = 500) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
const optionalMoney = (v, field) => (v === undefined || v === null || v === '' ? null : assertNonNegativeNumber(v, field));

function positiveId(value, field) {
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) throw new DomainError(`${field} is required`, 400);
    return n;
}

function meters(value, field) {
    const n = roundNum(assertPositiveNumber(value, field), 2);
    if (n <= 0) throw new DomainError(`${field} must be at least 0.01`, 400, 'INVALID_NUMBER');
    return n;
}

async function lockLot(conn, orgId, lotId) {
    const [lot] = await conn.query(
        'SELECT * FROM process_lots WHERE lot_id = ? AND organization_id = ? FOR UPDATE',
        [lotId, orgId]
    );
    if (!lot) throw new DomainError('Process lot not found in organization', 404);
    return lot;
}

async function lockOpenLot(conn, orgId, lotId) {
    const lot = await lockLot(conn, orgId, lotId);
    if (!OPEN_STATUSES.includes(lot.status)) {
        throw new DomainError(`Lot "${lot.lot_number}" is ${lot.status} and can no longer be changed`, 409, 'LOT_NOT_OPEN');
    }
    return lot;
}

async function postMovement(conn, orgId, { thanId, type, qty, from, to, lot, notes }) {
    await conn.query(
        `INSERT INTO inventory_movements
            (organization_id, than_id, movement_type, quantity, from_location, to_location, reference_type, reference_id, notes)
         VALUES (?, ?, ?, ?, ?, ?, 'process_lot', ?, ?)`,
        [orgId, thanId, type, qty, from, to, lot.lot_id, notes]
    );
}

const audit = (conn, orgId, actor, action, lotId, details) =>
    recordAudit(conn, {
        orgId,
        userId: actor.user_id,
        username: actor.username,
        action: `processing.${action}`,
        resourceType: 'process_lot',
        resourceId: lotId,
        details,
        ipAddress: actor.ipAddress,
    });

// ── Costing ───────────────────────────────────────────────────────────────────

async function computeLotCosting(conn, orgId, lot) {
    const [inp] = await conn.query(
        `SELECT COALESCE(SUM(issued_meters), 0) AS issued,
                COALESCE(SUM(returned_meters), 0) AS returned,
                COALESCE(SUM((issued_meters - returned_meters) * cost_per_meter), 0) AS fabric_cost
         FROM process_lot_inputs WHERE organization_id = ? AND lot_id = ?`,
        [orgId, lot.lot_id]
    );
    const [out] = await conn.query(
        `SELECT COALESCE(SUM(received_meters), 0) AS received,
                COALESCE(SUM(CASE WHEN disposition = 'accepted' THEN received_meters ELSE 0 END), 0) AS accepted,
                COALESCE(SUM(CASE WHEN disposition = 'hold' THEN received_meters ELSE 0 END), 0) AS held,
                COALESCE(SUM(CASE WHEN disposition = 'rejected' THEN received_meters ELSE 0 END), 0) AS rejected
         FROM process_lot_outputs WHERE organization_id = ? AND lot_id = ?`,
        [orgId, lot.lot_id]
    );
    const [entries] = await conn.query(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM process_cost_entries WHERE organization_id = ? AND lot_id = ?',
        [orgId, lot.lot_id]
    );

    const net = roundNum(Number(inp.issued) - Number(inp.returned), 2);
    const received = Number(out.received);
    const accepted = Number(out.accepted);
    const isFinal = lot.status === 'closed';
    const expectedOutput = Math.max(received, net * (1 - Number(lot.expected_loss_pct) / 100));

    const chargeable = lot.job_rate_basis === 'issued' ? net : isFinal ? received : expectedOutput;
    const jobCharge = Number(lot.job_rate) * chargeable;
    const totalCost = Number(inp.fabric_cost) + Number(entries.total) + jobCharge;

    // Rejected metres carry no value while there are accepted metres to absorb their cost.
    const costBasis = isFinal
        ? accepted > 0 ? accepted : received
        : expectedOutput - Number(out.rejected) > EPS ? expectedOutput - Number(out.rejected) : expectedOutput;

    return {
        issued_meters: Number(inp.issued),
        returned_meters: Number(inp.returned),
        net_input_meters: net,
        received_meters: roundNum(received, 2),
        accepted_meters: roundNum(accepted, 2),
        held_meters: roundNum(Number(out.held), 2),
        rejected_meters: roundNum(Number(out.rejected), 2),
        pending_meters: isFinal ? 0 : roundNum(Math.max(0, net - received), 2),
        loss_pct: net > 0 ? roundNum(((net - received) / net) * 100, 2) : null,
        fabric_cost: roundNum(inp.fabric_cost, 2),
        process_cost: roundNum(entries.total, 2),
        job_charge: roundNum(jobCharge, 2),
        total_cost: roundNum(totalCost, 2),
        cost_per_meter: costBasis > 0 ? roundNum(totalCost / costBasis, 2) : null,
        cost_is_final: isFinal,
    };
}

// Re-prices this lot's rolls. Completed sales keep the cost captured on their transaction.
async function applyOutputCost(conn, orgId, lot, costing) {
    if (costing.cost_per_meter === null) return;
    const rejectCost = costing.accepted_meters > 0 || !costing.cost_is_final ? 0 : costing.cost_per_meter;
    await conn.query(
        `UPDATE thans t
         JOIN process_lot_outputs o ON o.than_id = t.than_id AND o.organization_id = t.organization_id
         SET t.cost_per_meter = CASE WHEN o.disposition = 'rejected' THEN ? ELSE ? END
         WHERE o.organization_id = ? AND o.lot_id = ?`,
        [rejectCost, costing.cost_per_meter, orgId, lot.lot_id]
    );
}

// ── Commands ──────────────────────────────────────────────────────────────────

export async function issueLot(pool, orgId, payload, actor = {}) {
    const process = LOT_PROCESSES.get(String(payload.process_type || ''));
    if (!process) throw new DomainError(`process_type must be one of: ${[...LOT_PROCESSES.keys()].join(', ')}`, 400);

    const execution = payload.execution === 'job_work' ? 'job_work' : 'in_house';
    const supplierId = execution === 'job_work' ? positiveId(payload.supplier_id, 'supplier_id (job worker)') : null;
    const targetColor = text(payload.target_color, 80);
    const targetDesign = text(payload.target_design, 120);
    if (process.requires === 'color' && !targetColor) throw new DomainError(`target_color is required for ${process.name}`, 400);
    if (process.requires === 'design' && !targetDesign) throw new DomainError(`target_design is required for ${process.name}`, 400);

    const expectedLoss = assertNonNegativeNumber(payload.expected_loss_pct ?? 0, 'expected_loss_pct');
    if (expectedLoss >= 100) throw new DomainError('expected_loss_pct must be below 100', 400);
    const jobRate = execution === 'job_work' ? assertNonNegativeNumber(payload.job_rate ?? 0, 'job_rate') : 0;
    const rateBasis = payload.job_rate_basis === 'issued' ? 'issued' : 'received';
    const sellingPrice = optionalMoney(payload.target_selling_price, 'target_selling_price');
    const issueDate = toDateOnly(payload.issue_date, true);
    const dueDate = payload.due_date ? toDateOnly(payload.due_date, false) : null;
    if (dueDate && dueDate < issueDate) throw new DomainError('due_date cannot be before issue_date', 400);
    const idem = text(payload.idempotency_key, 100);

    if (!Array.isArray(payload.inputs) || payload.inputs.length === 0) {
        throw new DomainError('Select at least one roll to issue', 400);
    }
    const inputs = payload.inputs
        .map((i) => ({ than_id: positiveId(i.than_id, 'than_id'), qty: meters(i.meters, 'meters') }))
        .sort((a, b) => a.than_id - b.than_id); // same lock order everywhere avoids deadlocks
    if (new Set(inputs.map((i) => i.than_id)).size !== inputs.length) {
        throw new DomainError('The same roll is listed more than once', 400, 'DUPLICATE_INPUT');
    }

    const result = await withTransaction(pool, async (conn) => {
        if (idem) {
            const [dup] = await conn.query(
                'SELECT lot_id FROM process_lots WHERE organization_id = ? AND idempotency_key = ?',
                [orgId, idem]
            );
            if (dup) return { lot_id: dup.lot_id, idempotentReplay: true };
        }
        await assertModuleOn(conn, orgId, process.code);

        let destination = `${process.name} floor`;
        if (supplierId) {
            const [worker] = await conn.query(
                'SELECT supplier_name FROM suppliers WHERE supplier_id = ? AND organization_id = ? AND is_deleted = 0',
                [supplierId, orgId]
            );
            if (!worker) throw new DomainError('Job worker not found in organization', 404);
            destination = worker.supplier_name;
        }

        const rolls = [];
        for (const input of inputs) {
            const [roll] = await conn.query(
                `SELECT than_id, than_code, fabric_type, remaining_stock, status, cost_per_meter, warehouse_location, bundle_id
                 FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
                [input.than_id, orgId]
            );
            if (!roll) throw new DomainError(`Roll #${input.than_id} not found in organization`, 404);
            if (roll.status !== 'available') {
                throw new DomainError(`Roll "${roll.than_code}" is ${roll.status} and cannot be issued`, 409, 'ROLL_NOT_AVAILABLE');
            }
            if (roll.bundle_id) {
                throw new DomainError(`Roll "${roll.than_code}" belongs to a cut-piece bundle`, 409, 'ROLL_IN_BUNDLE');
            }
            if (Number(roll.remaining_stock) + EPS < input.qty) {
                throw new DomainError(
                    `Roll "${roll.than_code}" has ${roll.remaining_stock} m left, ${input.qty} m requested`,
                    409,
                    'INSUFFICIENT_STOCK'
                );
            }
            rolls.push({ ...roll, qty: input.qty });
        }
        const fabrics = [...new Set(rolls.map((r) => r.fabric_type))];
        if (fabrics.length > 1) {
            throw new DomainError(`One lot must hold one fabric; found: ${fabrics.join(', ')}`, 400, 'MIXED_FABRIC');
        }

        const ins = await conn.query(
            `INSERT INTO process_lots
                (organization_id, lot_number, process_type, execution, supplier_id, challan_no, machine,
                 target_color, target_design, expected_loss_pct, job_rate, job_rate_basis, target_selling_price,
                 issue_date, due_date, idempotency_key, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId, `TMP-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, process.code, execution, supplierId,
                text(payload.challan_no, 60), text(payload.machine, 80), targetColor, targetDesign, expectedLoss,
                jobRate, rateBasis, sellingPrice, issueDate, dueDate, idem, text(payload.notes), actor.user_id || null,
            ]
        );
        const lot = {
            lot_id: Number(ins.insertId),
            lot_number: `${process.prefix}-${issueDate.slice(0, 4)}-${String(ins.insertId).padStart(6, '0')}`,
        };
        await conn.query('UPDATE process_lots SET lot_number = ? WHERE lot_id = ?', [lot.lot_number, lot.lot_id]);

        for (const roll of rolls) {
            await conn.query(
                `INSERT INTO process_lot_inputs (organization_id, lot_id, than_id, issued_meters, cost_per_meter)
                 VALUES (?, ?, ?, ?, ?)`,
                [orgId, lot.lot_id, roll.than_id, roll.qty, roll.cost_per_meter]
            );
            const left = roundNum(Number(roll.remaining_stock) - roll.qty, 2);
            await conn.query(
                `UPDATE thans SET remaining_stock = ?, status = ?, is_remnant = ? WHERE than_id = ? AND organization_id = ?`,
                [left, left > 0 ? 'available' : 'sold_out', left > 0 && left < REMNANT_METERS ? 1 : 0, roll.than_id, orgId]
            );
            await postMovement(conn, orgId, {
                thanId: roll.than_id, type: 'transfer', qty: roll.qty,
                from: roll.warehouse_location, to: destination.slice(0, 80), lot,
                notes: `Issued to ${lot.lot_number}`,
            });
        }
        await audit(conn, orgId, actor, 'lot.issue', lot.lot_id, {
            lot_number: lot.lot_number, execution, supplier_id: supplierId,
            rolls: rolls.map((r) => ({ than_code: r.than_code, meters: r.qty })),
        });
        return { lot_id: lot.lot_id, idempotentReplay: false };
    });
    if (!result.idempotentReplay) invalidatePortalCaches(orgId);
    return { ...(await getLotDetail(pool, orgId, result.lot_id)), idempotentReplay: result.idempotentReplay };
}

export async function receiveOutput(pool, orgId, lotId, payload, actor = {}) {
    if (!Array.isArray(payload.outputs) || payload.outputs.length === 0) {
        throw new DomainError('Enter at least one received roll', 400);
    }
    const idem = text(payload.idempotency_key, 100);
    const outputs = payload.outputs.map((o) => {
        const disposition = String(o.disposition || 'accepted');
        const grade = String(o.grade || (disposition === 'rejected' ? 'Reject' : 'A'));
        if (!THAN_STATUS[disposition]) throw new DomainError('disposition must be accepted, hold or rejected', 400);
        if (!GRADES.has(grade)) throw new DomainError('grade must be A, B, C or Reject', 400);
        return {
            qty: meters(o.meters, 'meters'),
            disposition,
            grade,
            width: o.width_inches ? assertPositiveNumber(o.width_inches, 'width_inches') : null,
            price: optionalMoney(o.selling_price, 'selling_price'),
            location: text(o.warehouse_location, 80) || 'FINISHED_STORE',
            notes: text(o.qc_notes, 300),
        };
    });

    const replay = await withTransaction(pool, async (conn) => {
        const lot = await lockLot(conn, orgId, lotId);
        if (idem) {
            const [dup] = await conn.query(
                'SELECT lot_id FROM process_receipts WHERE organization_id = ? AND idempotency_key = ?',
                [orgId, idem]
            );
            if (dup) {
                if (Number(dup.lot_id) !== Number(lot.lot_id)) {
                    throw new DomainError('idempotency_key was already used for another lot', 409, 'IDEMPOTENCY_CONFLICT');
                }
                return true;
            }
        }
        if (!OPEN_STATUSES.includes(lot.status)) {
            throw new DomainError(`Lot "${lot.lot_number}" is ${lot.status} and can no longer be changed`, 409, 'LOT_NOT_OPEN');
        }

        const before = await computeLotCosting(conn, orgId, lot);
        const incoming = outputs.reduce((s, o) => s + o.qty, 0);
        const ceiling = roundNum(before.net_input_meters * (1 + MAX_GAIN_PCT / 100), 2);
        if (before.received_meters + incoming > ceiling + EPS) {
            throw new DomainError(
                `Receiving ${roundNum(before.received_meters + incoming, 2)} m against ${before.net_input_meters} m issued is more than the ${MAX_GAIN_PCT}% gain limit`,
                409,
                'OUTPUT_EXCEEDS_INPUT'
            );
        }
        const missingPrice = outputs.some((o) => o.disposition !== 'rejected' && o.price === null);
        if (missingPrice && lot.target_selling_price === null) {
            throw new DomainError('selling_price is required because the lot has no target selling price', 400, 'PRICE_REQUIRED');
        }

        const [source] = await conn.query(
            `SELECT t.product_id, t.fabric_type, t.color, t.design, t.gsm, t.width_inches
             FROM process_lot_inputs i
             JOIN thans t ON t.than_id = i.than_id AND t.organization_id = i.organization_id
             WHERE i.organization_id = ? AND i.lot_id = ? ORDER BY i.input_id LIMIT 1`,
            [orgId, lotId]
        );
        const [{ n: existing }] = await conn.query(
            'SELECT COUNT(*) AS n FROM process_lot_outputs WHERE organization_id = ? AND lot_id = ?',
            [orgId, lotId]
        );
        const process = LOT_PROCESSES.get(lot.process_type);

        const rec = await conn.query(
            `INSERT INTO process_receipts (organization_id, lot_id, receipt_date, document_no, idempotency_key, received_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [orgId, lotId, toDateOnly(payload.receipt_date, true), text(payload.document_no, 60), idem, actor.user_id || null]
        );

        let seq = Number(existing);
        for (const o of outputs) {
            seq += 1;
            const code = `${lot.lot_number}-${String(seq).padStart(2, '0')}`;
            const than = await conn.query(
                `INSERT INTO thans
                    (organization_id, than_code, product_id, fabric_type, color, design, gsm, shade_lot, width_inches,
                     finish_type, is_remnant, meter_length, cost_per_meter, selling_price, remaining_stock,
                     warehouse_location, movement_speed, status, stock_source)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'new', ?, 'processed')`,
                [
                    orgId, code, source.product_id, source.fabric_type, lot.target_color || source.color,
                    lot.target_design || source.design, source.gsm, lot.lot_number, o.width ?? source.width_inches,
                    process.finish, o.qty < REMNANT_METERS ? 1 : 0, o.qty, o.price ?? Number(lot.target_selling_price || 0),
                    o.qty, o.location, THAN_STATUS[o.disposition],
                ]
            );
            const thanId = Number(than.insertId);
            await conn.query(
                `INSERT INTO process_lot_outputs
                    (organization_id, lot_id, receipt_id, than_id, received_meters, grade, disposition, qc_notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [orgId, lotId, Number(rec.insertId), thanId, o.qty, o.grade, o.disposition, o.notes]
            );
            await postMovement(conn, orgId, {
                thanId, type: 'stock_in', qty: o.qty, from: process.name, to: o.location, lot,
                notes: `Received from ${lot.lot_number} (${o.disposition})`,
            });
        }
        await conn.query(`UPDATE process_lots SET status = 'partially_received' WHERE lot_id = ?`, [lotId]);
        await applyOutputCost(conn, orgId, lot, await computeLotCosting(conn, orgId, lot));
        await audit(conn, orgId, actor, 'lot.receive', lotId, { lot_number: lot.lot_number, rolls: outputs.length, meters: roundNum(incoming, 2) });
        return false;
    });
    if (!replay) invalidatePortalCaches(orgId);
    return { ...(await getLotDetail(pool, orgId, lotId)), idempotentReplay: replay };
}

export async function inspectOutput(pool, orgId, lotId, outputId, payload, actor = {}) {
    const disposition = String(payload.disposition || '');
    const grade = String(payload.grade || (disposition === 'rejected' ? 'Reject' : 'A'));
    if (!THAN_STATUS[disposition]) throw new DomainError('disposition must be accepted, hold or rejected', 400);
    if (!GRADES.has(grade)) throw new DomainError('grade must be A, B, C or Reject', 400);

    await withTransaction(pool, async (conn) => {
        const lot = await lockOpenLot(conn, orgId, lotId);
        const [out] = await conn.query(
            `SELECT o.disposition, t.than_id, t.than_code, t.meter_length, t.remaining_stock
             FROM process_lot_outputs o
             JOIN thans t ON t.than_id = o.than_id AND t.organization_id = o.organization_id
             WHERE o.output_id = ? AND o.lot_id = ? AND o.organization_id = ? FOR UPDATE`,
            [outputId, lotId, orgId]
        );
        if (!out) throw new DomainError('Output roll not found on this lot', 404);
        if (disposition !== 'accepted' && Number(out.remaining_stock) + EPS < Number(out.meter_length)) {
            throw new DomainError(`Roll "${out.than_code}" is already partly sold or issued`, 409, 'ROLL_ALREADY_USED');
        }
        const status = disposition === 'accepted' && Number(out.remaining_stock) <= 0 ? 'sold_out' : THAN_STATUS[disposition];
        await conn.query(
            'UPDATE process_lot_outputs SET disposition = ?, grade = ?, qc_notes = COALESCE(?, qc_notes) WHERE output_id = ?',
            [disposition, grade, text(payload.qc_notes, 300), outputId]
        );
        await conn.query('UPDATE thans SET status = ? WHERE than_id = ? AND organization_id = ?', [status, out.than_id, orgId]);
        await applyOutputCost(conn, orgId, lot, await computeLotCosting(conn, orgId, lot));
        await audit(conn, orgId, actor, 'output.inspect', lotId, { than_code: out.than_code, from: out.disposition, to: disposition, grade });
    });
    invalidatePortalCaches(orgId);
    return getLotDetail(pool, orgId, lotId);
}

export async function returnUnprocessed(pool, orgId, lotId, payload, actor = {}) {
    const inputId = positiveId(payload.input_id, 'input_id');
    const qty = meters(payload.meters, 'meters');

    await withTransaction(pool, async (conn) => {
        const lot = await lockOpenLot(conn, orgId, lotId);
        await returnInput(conn, orgId, lot, inputId, qty);
        const costing = await computeLotCosting(conn, orgId, lot);
        if (costing.received_meters > costing.net_input_meters * (1 + MAX_GAIN_PCT / 100) + EPS) {
            throw new DomainError('That return would leave less fabric issued than already received', 409, 'RETURN_EXCEEDS_PENDING');
        }
        if (costing.net_input_meters <= 0) {
            await conn.query(`UPDATE process_lots SET status = 'cancelled', closed_at = NOW() WHERE lot_id = ?`, [lotId]);
        } else {
            await applyOutputCost(conn, orgId, lot, costing);
        }
        await audit(conn, orgId, actor, 'lot.return', lotId, { lot_number: lot.lot_number, input_id: inputId, meters: qty });
    });
    invalidatePortalCaches(orgId);
    return getLotDetail(pool, orgId, lotId);
}

async function returnInput(conn, orgId, lot, inputId, qty) {
    const [input] = await conn.query(
        `SELECT i.*, t.than_code, t.remaining_stock, t.status, t.warehouse_location
         FROM process_lot_inputs i
         JOIN thans t ON t.than_id = i.than_id AND t.organization_id = i.organization_id
         WHERE i.input_id = ? AND i.lot_id = ? AND i.organization_id = ? FOR UPDATE`,
        [inputId, lot.lot_id, orgId]
    );
    if (!input) throw new DomainError('Issued roll not found on this lot', 404);
    const open = roundNum(Number(input.issued_meters) - Number(input.returned_meters), 2);
    if (qty > open + EPS) {
        throw new DomainError(`Only ${open} m of roll "${input.than_code}" is still with this lot`, 409, 'RETURN_EXCEEDS_ISSUED');
    }
    const stock = roundNum(Number(input.remaining_stock) + qty, 2);
    await conn.query('UPDATE process_lot_inputs SET returned_meters = returned_meters + ? WHERE input_id = ?', [qty, inputId]);
    // Only undo the 'sold_out' this module may have set; keep hold/damaged set by QC elsewhere.
    await conn.query(
        `UPDATE thans SET remaining_stock = ?, status = IF(status = 'sold_out', 'available', status), is_remnant = ?
         WHERE than_id = ? AND organization_id = ?`,
        [stock, stock < REMNANT_METERS ? 1 : 0, input.than_id, orgId]
    );
    await postMovement(conn, orgId, {
        thanId: input.than_id, type: 'transfer', qty,
        from: LOT_PROCESSES.get(lot.process_type).name, to: input.warehouse_location, lot,
        notes: `Returned unprocessed from ${lot.lot_number}`,
    });
}

export async function addCost(pool, orgId, lotId, payload, actor = {}) {
    const type = String(payload.cost_type || '');
    if (!COST_TYPES.has(type)) throw new DomainError(`cost_type must be one of: ${[...COST_TYPES].join(', ')}`, 400);
    const amount = roundNum(assertPositiveNumber(payload.amount, 'amount'), 2);

    await withTransaction(pool, async (conn) => {
        const lot = await lockOpenLot(conn, orgId, lotId);
        await conn.query(
            `INSERT INTO process_cost_entries (organization_id, lot_id, cost_type, amount, description, recorded_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [orgId, lotId, type, amount, text(payload.description, 255), actor.user_id || null]
        );
        await applyOutputCost(conn, orgId, lot, await computeLotCosting(conn, orgId, lot));
        await audit(conn, orgId, actor, 'cost.add', lotId, { lot_number: lot.lot_number, cost_type: type, amount });
    });
    invalidatePortalCaches(orgId);
    return getLotDetail(pool, orgId, lotId);
}

export async function closeLot(pool, orgId, lotId, payload, actor = {}, { canApprove = false } = {}) {
    const reason = text(payload.loss_reason, 300);

    await withTransaction(pool, async (conn) => {
        const lot = await lockOpenLot(conn, orgId, lotId);
        const costing = await computeLotCosting(conn, orgId, { ...lot, status: 'closed' });
        if (costing.received_meters <= 0) {
            throw new DomainError('Nothing has been received. Return the fabric to cancel the lot instead', 409, 'NOTHING_RECEIVED');
        }
        if (costing.held_meters > 0) {
            throw new DomainError(`${costing.held_meters} m is still on hold. Accept or reject it first`, 409, 'OUTPUT_ON_HOLD');
        }
        const allowed = Number(lot.expected_loss_pct) + LOSS_TOLERANCE_PCT;
        const excess = costing.loss_pct > allowed + EPS;
        if (excess && !canApprove) {
            throw new DomainError(`Loss of ${costing.loss_pct}% is above the ${allowed}% allowance; an owner or admin must close this lot`, 403, 'EXCESS_LOSS_APPROVAL');
        }
        if (excess && !reason) {
            throw new DomainError(`Loss of ${costing.loss_pct}% is above the ${allowed}% allowance; loss_reason is required`, 409, 'EXCESS_LOSS_REASON');
        }
        await conn.query(
            `UPDATE process_lots
             SET status = 'closed', closed_at = NOW(), final_loss_pct = ?, final_cost_per_meter = ?, loss_reason = ?
             WHERE lot_id = ?`,
            [costing.loss_pct, costing.cost_per_meter, reason, lotId]
        );
        await applyOutputCost(conn, orgId, lot, costing);
        await audit(conn, orgId, actor, 'lot.close', lotId, {
            lot_number: lot.lot_number, loss_pct: costing.loss_pct, excess_loss: excess,
            loss_reason: reason, cost_per_meter: costing.cost_per_meter,
        });
    });
    invalidatePortalCaches(orgId);
    return getLotDetail(pool, orgId, lotId);
}

// ── Queries ───────────────────────────────────────────────────────────────────

const LOT_SELECT = `
    SELECT l.*, s.supplier_name AS job_worker,
           DATEDIFF(COALESCE(l.closed_at, NOW()), l.issue_date) AS days_out,
           (l.due_date < CURDATE() AND l.status IN ('in_process','partially_received')) AS is_overdue,
           (SELECT COALESCE(SUM(i.issued_meters - i.returned_meters), 0) FROM process_lot_inputs i WHERE i.lot_id = l.lot_id) AS net_input_meters,
           (SELECT COALESCE(SUM(o.received_meters), 0) FROM process_lot_outputs o WHERE o.lot_id = l.lot_id) AS received_meters
    FROM process_lots l
    LEFT JOIN suppliers s ON s.supplier_id = l.supplier_id AND s.organization_id = l.organization_id`;

const presentLot = (l) => ({
    ...l,
    issue_date: toDateOnly(l.issue_date, false),
    due_date: toDateOnly(l.due_date, false),
    is_overdue: Boolean(l.is_overdue),
});

export async function listLots(pool, orgId, filters = {}) {
    const clauses = ['l.organization_id = ?'];
    const params = [orgId];
    if (filters.process_type) {
        clauses.push('l.process_type = ?');
        params.push(String(filters.process_type));
    }
    if (filters.status) {
        clauses.push('l.status = ?');
        params.push(String(filters.status));
    }
    const rows = await pool.query(
        `${LOT_SELECT} WHERE ${clauses.join(' AND ')}
         ORDER BY l.status IN ('closed','cancelled'), l.due_date IS NULL, l.due_date, l.lot_id DESC LIMIT 200`,
        params
    );
    return rows.map(presentLot);
}

export async function getLotDetail(pool, orgId, lotId) {
    const conn = await pool.getConnection();
    try {
        const [lot] = await conn.query(`${LOT_SELECT} WHERE l.lot_id = ? AND l.organization_id = ?`, [lotId, orgId]);
        if (!lot) throw new DomainError('Process lot not found in organization', 404);
        const inputs = await conn.query(
            `SELECT i.*, t.than_code, t.fabric_type, t.color, t.stock_source,
                    parent.lot_id AS source_lot_id, parent.lot_number AS source_lot_number, gr.roll_code AS source_grey_roll
             FROM process_lot_inputs i
             JOIN thans t ON t.than_id = i.than_id AND t.organization_id = i.organization_id
             LEFT JOIN process_lot_outputs po ON po.than_id = i.than_id AND po.organization_id = i.organization_id
             LEFT JOIN process_lots parent ON parent.lot_id = po.lot_id AND parent.organization_id = po.organization_id
             LEFT JOIN weaving_grey_rolls gr ON gr.roll_id = t.weaving_roll_id AND gr.organization_id = t.organization_id
             WHERE i.organization_id = ? AND i.lot_id = ? ORDER BY i.input_id`,
            [orgId, lotId]
        );
        const outputs = await conn.query(
            `SELECT o.*, r.receipt_date, r.document_no, t.than_code, t.status AS than_status,
                    t.remaining_stock, t.cost_per_meter, t.selling_price
             FROM process_lot_outputs o
             JOIN process_receipts r ON r.receipt_id = o.receipt_id
             JOIN thans t ON t.than_id = o.than_id AND t.organization_id = o.organization_id
             WHERE o.organization_id = ? AND o.lot_id = ? ORDER BY o.output_id`,
            [orgId, lotId]
        );
        const costs = await conn.query(
            'SELECT * FROM process_cost_entries WHERE organization_id = ? AND lot_id = ? ORDER BY cost_entry_id',
            [orgId, lotId]
        );
        return {
            lot: presentLot(lot),
            inputs,
            outputs: outputs.map((o) => ({ ...o, receipt_date: toDateOnly(o.receipt_date, false) })),
            costs,
            costing: await computeLotCosting(conn, orgId, lot),
        };
    } finally {
        conn.release();
    }
}

export async function listIssuableRolls(pool, orgId) {
    return pool.query(
        `SELECT than_id, than_code, fabric_type, color, design, finish_type, remaining_stock, warehouse_location, stock_source
         FROM thans
         WHERE organization_id = ? AND status = 'available' AND remaining_stock > 0 AND bundle_id IS NULL
         ORDER BY fabric_type, than_id DESC LIMIT 500`,
        [orgId]
    );
}

export async function getManufacturingSummary(pool, orgId) {
    const [off, lots, wip, weaving] = await Promise.all([
        getModulesOff(pool, orgId),
        pool.query(
            `SELECT process_type, COUNT(*) AS open_lots,
                    SUM(execution = 'job_work') AS job_work_lots,
                    SUM(COALESCE(due_date < CURDATE(), 0)) AS overdue_lots
             FROM process_lots
             WHERE organization_id = ? AND status IN ('in_process','partially_received')
             GROUP BY process_type`,
            [orgId]
        ),
        pool.query(
            `SELECT l.process_type,
                    SUM(GREATEST(0, i.net - COALESCE(o.received, 0))) AS wip_meters
             FROM process_lots l
             JOIN (SELECT lot_id, SUM(issued_meters - returned_meters) AS net FROM process_lot_inputs
                   WHERE organization_id = ? GROUP BY lot_id) i ON i.lot_id = l.lot_id
             LEFT JOIN (SELECT lot_id, SUM(received_meters) AS received FROM process_lot_outputs
                   WHERE organization_id = ? GROUP BY lot_id) o ON o.lot_id = l.lot_id
             WHERE l.organization_id = ? AND l.status IN ('in_process','partially_received')
             GROUP BY l.process_type`,
            [orgId, orgId, orgId]
        ),
        pool.query(
            `SELECT COUNT(*) AS open_lots, SUM(COALESCE(due_date < CURDATE(), 0)) AS overdue_lots,
                    SUM(GREATEST(0, ${sqlMeters('(planned_qty - produced_qty)', 'unit')})) AS wip_meters
             FROM weaving_production_orders
             WHERE organization_id = ? AND status NOT IN ('completed','cancelled')`,
            [orgId]
        ),
    ]);
    const lotMap = new Map(lots.map((r) => [r.process_type, r]));
    const wipMap = new Map(wip.map((r) => [r.process_type, r.wip_meters]));
    return PROCESSES.map(({ code, name, flow, engine, requires }) => {
        const row = engine === 'weaving' ? weaving[0] : lotMap.get(code);
        return {
            code, name, flow, engine, requires: requires || null, is_on: !off.has(code),
            open: Number(row?.open_lots || 0),
            overdue: Number(row?.overdue_lots || 0),
            job_work: Number(row?.job_work_lots || 0),
            pending_qty: roundNum(engine === 'weaving' ? row?.wip_meters : wipMap.get(code), 2),
        };
    });
}
