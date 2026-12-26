// backend/routes/weaving.js
// Thin REST API router for /api/weaving — Grey-Fabric Weaving Vertical.
// All business logic, tenant scoping, transactions, locking, and audit live in backend/services/weaving/*.

import express from 'express';
import pool from '../db.js';
import logger from '../logger.js';
import { checkPermission, PERMISSION_ROLES } from '../middleware/checkPermission.js';
import { WeavingError } from '../services/weaving/weavingCommon.js';
import * as masters from '../services/weaving/weavingMasterService.js';
import * as stock from '../services/weaving/weavingStockService.js';
import * as production from '../services/weaving/weavingProductionService.js';
import * as rollQc from '../services/weaving/weavingRollQcService.js';

const router = express.Router();

const currentOrgId = (req) => Number(req.orgId || req.user?.org_id || 1);

function actorFromReq(req) {
    return {
        user_id: req.user?.user_id || null,
        username: req.user?.username || 'system',
        role: req.user?.role || null,
        ipAddress: req.ip,
    };
}

function hasPerm(req, perm) {
    const allowed = PERMISSION_ROLES[perm];
    return Boolean(req.user && Array.isArray(allowed) && allowed.includes(req.user.role));
}

function handleError(res, err, label) {
    if (err instanceof WeavingError) {
        return res.status(err.status).json({
            success: false,
            error: err.message,
            code: err.code,
            ...(err.details ? { details: err.details } : {}),
        });
    }
    logger.error({ err }, `[weaving] ${label}`);
    return res.status(500).json({ success: false, error: err.message || 'Internal server error' });
}

// ── Overview & Policy Configuration ───────────────────────────────────────────

router.get('/overview', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const data = await production.getWeavingOverview(pool, currentOrgId(req));
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'GET /overview');
    }
});

router.get('/config', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const config = await masters.getOrgWeavingConfig(pool, currentOrgId(req));
        res.json({ success: true, config });
    } catch (err) {
        handleError(res, err, 'GET /config');
    }
});

router.put('/config', checkPermission('WEAVING_APPROVE_EXCEPTION'), async (req, res) => {
    try {
        const config = await masters.updateOrgWeavingConfig(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.json({ success: true, config });
    } catch (err) {
        handleError(res, err, 'PUT /config');
    }
});

// ── Masters: Yarn Specs, Yarn Lots, Constructions, Looms, Defects ─────────────

router.get('/yarn-specs', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await masters.listYarnSpecs(pool, currentOrgId(req), {
            activeOnly: req.query.active_only === '1' || req.query.active_only === 'true',
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /yarn-specs');
    }
});

router.post('/yarn-specs', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const spec = await masters.createYarnSpec(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, spec });
    } catch (err) {
        handleError(res, err, 'POST /yarn-specs');
    }
});

router.patch('/yarn-specs/:id', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const spec = await masters.updateYarnSpec(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.json({ success: true, spec });
    } catch (err) {
        handleError(res, err, 'PATCH /yarn-specs/:id');
    }
});

router.get('/yarn-lots', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await masters.listYarnLots(pool, currentOrgId(req), {
            yarn_spec_id: req.query.yarn_spec_id,
            quality_status: req.query.quality_status,
            available_only: req.query.available_only === '1' || req.query.available_only === 'true',
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /yarn-lots');
    }
});

router.post('/yarn-lots', checkPermission('WEAVING_ISSUE_MATERIAL'), async (req, res) => {
    try {
        const lot = await masters.receiveYarnLot(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(lot.idempotentReplay ? 200 : 201).json({ success: true, lot, idempotentReplay: Boolean(lot.idempotentReplay) });
    } catch (err) {
        handleError(res, err, 'POST /yarn-lots');
    }
});

router.patch('/yarn-lots/:id/quality', checkPermission('WEAVING_INSPECT_QUALITY'), async (req, res) => {
    try {
        const lot = await masters.updateYarnLotQuality(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.json({ success: true, lot });
    } catch (err) {
        handleError(res, err, 'PATCH /yarn-lots/:id/quality');
    }
});

router.get('/yarn-lots/:id/traceability', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const data = await stock.getLotTraceability(pool, currentOrgId(req), Number(req.params.id));
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'GET /yarn-lots/:id/traceability');
    }
});

router.get('/constructions', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await masters.listConstructions(pool, currentOrgId(req), {
            activeOnly: req.query.active_only === '1' || req.query.active_only === 'true',
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /constructions');
    }
});

router.post('/constructions', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const construction = await masters.createConstruction(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, construction });
    } catch (err) {
        handleError(res, err, 'POST /constructions');
    }
});

router.get('/looms', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await masters.listLooms(pool, currentOrgId(req));
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /looms');
    }
});

router.post('/looms', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const loom = await masters.createLoom(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, loom });
    } catch (err) {
        handleError(res, err, 'POST /looms');
    }
});

router.patch('/looms/:id', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const loom = await masters.updateLoomStatus(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.json({ success: true, loom });
    } catch (err) {
        handleError(res, err, 'PATCH /looms/:id');
    }
});

router.get('/defect-codes', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await masters.listDefectCodes(pool, currentOrgId(req));
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /defect-codes');
    }
});

router.post('/defect-codes', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const defect = await masters.createDefectCode(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, defect });
    } catch (err) {
        handleError(res, err, 'POST /defect-codes');
    }
});

router.post('/defect-codes/seed-defaults', checkPermission('WEAVING_MASTER_MANAGE'), async (req, res) => {
    try {
        const rows = await masters.seedDefaultDefectCodes(pool, currentOrgId(req), actorFromReq(req));
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'POST /defect-codes/seed-defaults');
    }
});

// ── Yarn Stock Ledger (Issue, Return, Adjustment) ─────────────────────────────

router.get('/yarn-movements', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await stock.listYarnMovements(pool, currentOrgId(req), {
            yarn_lot_id: req.query.yarn_lot_id,
            production_order_id: req.query.production_order_id,
            movement_type: req.query.movement_type,
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /yarn-movements');
    }
});

router.post('/yarn/issue', checkPermission('WEAVING_ISSUE_MATERIAL'), async (req, res) => {
    try {
        if (req.body?.allow_quarantine_override && !hasPerm(req, 'WEAVING_APPROVE_EXCEPTION')) {
            return res.status(403).json({
                success: false,
                error: 'Quarantine override requires WEAVING_APPROVE_EXCEPTION permission',
            });
        }
        const result = await stock.issueYarn(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(result.idempotentReplay ? 200 : 201).json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'POST /yarn/issue');
    }
});

router.post('/yarn/return', checkPermission('WEAVING_ISSUE_MATERIAL'), async (req, res) => {
    try {
        const result = await stock.returnYarn(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(result.idempotentReplay ? 200 : 201).json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'POST /yarn/return');
    }
});

router.post('/yarn/adjust', checkPermission('WEAVING_APPROVE_EXCEPTION'), async (req, res) => {
    try {
        const result = await stock.adjustYarnStock(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(result.idempotentReplay ? 200 : 201).json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'POST /yarn/adjust');
    }
});

// ── Production Orders & Queue ─────────────────────────────────────────────────

router.get('/orders', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await production.listProductionOrders(pool, currentOrgId(req), {
            status: req.query.status,
            loom_id: req.query.loom_id,
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /orders');
    }
});

router.post('/orders', checkPermission('WEAVING_PLAN_ORDER'), async (req, res) => {
    try {
        const order = await production.createProductionOrder(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, order });
    } catch (err) {
        handleError(res, err, 'POST /orders');
    }
});

router.get('/orders/:id', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const detail = await production.getProductionOrderDetail(pool, currentOrgId(req), Number(req.params.id));
        const costing = await rollQc.getOrderCostingSummary(pool, currentOrgId(req), Number(req.params.id));
        res.json({ success: true, ...detail, costing });
    } catch (err) {
        handleError(res, err, 'GET /orders/:id');
    }
});

router.post('/orders/:id/transition', checkPermission('WEAVING_PLAN_ORDER'), async (req, res) => {
    try {
        if (req.body?.force_complete && !hasPerm(req, 'WEAVING_APPROVE_EXCEPTION')) {
            return res.status(403).json({
                success: false,
                error: 'force_complete requires WEAVING_APPROVE_EXCEPTION permission',
            });
        }
        const order = await production.transitionProductionOrder(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.json({ success: true, order });
    } catch (err) {
        handleError(res, err, 'POST /orders/:id/transition');
    }
});

router.get('/orders/:id/reconciliation', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const reconciliation = await rollQc.getOrderReconciliation(pool, currentOrgId(req), Number(req.params.id));
        res.json({ success: true, reconciliation });
    } catch (err) {
        handleError(res, err, 'GET /orders/:id/reconciliation');
    }
});

router.post('/orders/:id/assign-loom', checkPermission('WEAVING_PLAN_ORDER'), async (req, res) => {
    try {
        const order = await production.assignLoomToOrder(pool, currentOrgId(req), Number(req.params.id), req.body?.loom_id, actorFromReq(req));
        res.json({ success: true, order });
    } catch (err) {
        handleError(res, err, 'POST /orders/:id/assign-loom');
    }
});

// ── Warp Beams ────────────────────────────────────────────────────────────────

router.get('/beams', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await production.listBeams(pool, currentOrgId(req), {
            status: req.query.status,
            production_order_id: req.query.production_order_id,
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /beams');
    }
});

router.post('/beams', checkPermission('WEAVING_PLAN_ORDER'), async (req, res) => {
    try {
        const beam = await production.createBeam(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, beam });
    } catch (err) {
        handleError(res, err, 'POST /beams');
    }
});

router.post('/beams/:id/assign', checkPermission('WEAVING_PLAN_ORDER'), async (req, res) => {
    try {
        const beam = await production.assignBeam(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.json({ success: true, beam });
    } catch (err) {
        handleError(res, err, 'POST /beams/:id/assign');
    }
});

// ── Shift Reporting ───────────────────────────────────────────────────────────

router.post('/shifts', checkPermission('WEAVING_REPORT_PRODUCTION'), async (req, res) => {
    try {
        if (req.body?.entry_type === 'correction' && !hasPerm(req, 'WEAVING_APPROVE_EXCEPTION')) {
            return res.status(403).json({
                success: false,
                error: 'Corrective shift entries require WEAVING_APPROVE_EXCEPTION permission',
            });
        }
        const result = await production.recordShiftEntry(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'POST /shifts');
    }
});

// ── Grey Rolls & Quality Inspection ───────────────────────────────────────────

router.get('/rolls', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const rows = await rollQc.listGreyRolls(pool, currentOrgId(req), {
            inspection_status: req.query.inspection_status,
            production_order_id: req.query.production_order_id,
        });
        res.json({ success: true, rows });
    } catch (err) {
        handleError(res, err, 'GET /rolls');
    }
});

router.post('/rolls', checkPermission('WEAVING_RECEIVE_ROLL'), async (req, res) => {
    try {
        const roll = await rollQc.receiveGreyRoll(pool, currentOrgId(req), req.body || {}, actorFromReq(req));
        res.status(roll.idempotentReplay ? 200 : 201).json({ success: true, roll });
    } catch (err) {
        handleError(res, err, 'POST /rolls');
    }
});

router.get('/rolls/:id', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const detail = await rollQc.getGreyRollDetail(pool, currentOrgId(req), Number(req.params.id));
        res.json({ success: true, ...detail });
    } catch (err) {
        handleError(res, err, 'GET /rolls/:id');
    }
});

router.post('/rolls/:id/inspect', checkPermission('WEAVING_INSPECT_QUALITY'), async (req, res) => {
    try {
        const result = await rollQc.inspectGreyRoll(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'POST /rolls/:id/inspect');
    }
});

router.get('/quality/analytics', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const data = await rollQc.getDefectAnalytics(pool, currentOrgId(req));
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'GET /quality/analytics');
    }
});

// ── Costing & Variance ────────────────────────────────────────────────────────

router.get('/orders/:id/costing', checkPermission('WEAVING_VIEW'), async (req, res) => {
    try {
        const costing = await rollQc.getOrderCostingSummary(pool, currentOrgId(req), Number(req.params.id));
        res.json({ success: true, costing });
    } catch (err) {
        handleError(res, err, 'GET /orders/:id/costing');
    }
});

router.post('/orders/:id/cost-entries', checkPermission('WEAVING_APPROVE_EXCEPTION'), async (req, res) => {
    try {
        const costing = await rollQc.addCostEntry(pool, currentOrgId(req), Number(req.params.id), req.body || {}, actorFromReq(req));
        res.status(201).json({ success: true, costing });
    } catch (err) {
        handleError(res, err, 'POST /orders/:id/cost-entries');
    }
});

export default router;
