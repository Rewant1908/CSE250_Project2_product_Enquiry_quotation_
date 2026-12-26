// backend/routes/processing.js
// REST API for /api/processing — manufacturing catalogue and fabric process lots.
// Business rules live in backend/services/processing/*.

import express from 'express';
import pool from '../db.js';
import logger from '../logger.js';
import { checkPermission, PERMISSION_ROLES } from '../middleware/checkPermission.js';
import { WeavingError as DomainError } from '../services/weaving/weavingCommon.js';
import * as lots from '../services/processing/processLotService.js';

const router = express.Router();

const actorFromReq = (req) => ({ user_id: req.user.user_id, username: req.user.username, ipAddress: req.ip });

const handle = (permission, fn, status = 200) => [
    checkPermission(permission),
    async (req, res) => {
        try {
            const data = await fn(req);
            res.status(data.idempotentReplay ? 200 : status).json({ success: true, ...data });
        } catch (err) {
            if (err instanceof DomainError) {
                return res.status(err.status).json({ success: false, error: err.message, code: err.code });
            }
            logger.error({ err, path: req.originalUrl }, '[processing] request failed');
            res.status(500).json({ success: false, error: 'Internal server error' });
        }
    },
];

const lotId = (req) => Number(req.params.id);

router.get('/summary', ...handle('PROCESS_VIEW', async (req) => ({ processes: await lots.getManufacturingSummary(pool, req.orgId) })));
router.get('/issuable-rolls', ...handle('PROCESS_VIEW', async (req) => ({ rows: await lots.listIssuableRolls(pool, req.orgId) })));
router.get('/job-workers', ...handle('PROCESS_VIEW', async (req) => ({
    rows: await pool.query(
        'SELECT supplier_id, supplier_name FROM suppliers WHERE organization_id = ? AND is_deleted = 0 ORDER BY supplier_name',
        [req.orgId]
    ),
})));

router.get('/lots', ...handle('PROCESS_VIEW', async (req) => ({ rows: await lots.listLots(pool, req.orgId, req.query) })));
router.get('/lots/:id', ...handle('PROCESS_VIEW', (req) => lots.getLotDetail(pool, req.orgId, lotId(req))));
router.post('/lots', ...handle('PROCESS_OPERATE', (req) => lots.issueLot(pool, req.orgId, req.body || {}, actorFromReq(req)), 201));
router.post('/lots/:id/receipts', ...handle('PROCESS_OPERATE', (req) => lots.receiveOutput(pool, req.orgId, lotId(req), req.body || {}, actorFromReq(req)), 201));
router.post('/lots/:id/returns', ...handle('PROCESS_OPERATE', (req) => lots.returnUnprocessed(pool, req.orgId, lotId(req), req.body || {}, actorFromReq(req)), 201));
router.post('/lots/:id/costs', ...handle('PROCESS_OPERATE', (req) => lots.addCost(pool, req.orgId, lotId(req), req.body || {}, actorFromReq(req)), 201));
router.post('/lots/:id/outputs/:outputId/inspect', ...handle('PROCESS_OPERATE', (req) =>
    lots.inspectOutput(pool, req.orgId, lotId(req), Number(req.params.outputId), req.body || {}, actorFromReq(req))));
router.post('/lots/:id/close', ...handle('PROCESS_OPERATE', (req) =>
    lots.closeLot(pool, req.orgId, lotId(req), req.body || {}, actorFromReq(req), {
        canApprove: PERMISSION_ROLES.PROCESS_APPROVE.includes(req.user.role),
    })));

export default router;
