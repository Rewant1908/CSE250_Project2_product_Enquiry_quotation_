// backend/routes/setup.js — /api/setup: module switches, opening-data import, Tally export, staff jobs.

import express from 'express';
import pool from '../db.js';
import { handle, actorFromReq } from './handler.js';
import * as modules from '../services/moduleService.js';
import * as imports from '../services/importService.js';
import * as tally from '../services/tallyExportService.js';
import * as floor from '../services/floorService.js';

const router = express.Router();

router.get('/modules', ...handle('PROCESS_VIEW', async (req) => ({ modules: await modules.listModules(pool, req.orgId) })));
router.put('/modules/:code', ...handle('MANAGE_SYSTEM', async (req) => ({
    modules: await modules.setModule(pool, req.orgId, req.params.code, req.body?.is_on, actorFromReq(req)),
})));

router.get('/imports', ...handle('MANAGE_SYSTEM', async (req) => ({
    types: imports.describeImports(), history: await imports.listImports(pool, req.orgId),
})));
router.post('/imports', ...handle('MANAGE_SYSTEM', (req) => imports.runImport(pool, req.orgId, req.body || {}, actorFromReq(req))));

router.get('/tally/settings', ...handle('MANAGE_INVOICES', async (req) => ({ settings: await tally.getTallySettings(pool, req.orgId) })));
router.put('/tally/settings', ...handle('MANAGE_SYSTEM', async (req) => ({ settings: await tally.saveTallySettings(pool, req.orgId, req.body || {}) })));
router.get('/tally/preview', ...handle('MANAGE_INVOICES', (req) => tally.previewTally(pool, req.orgId, req.query)));

const xmlFile = (build, name) => handle('MANAGE_INVOICES', async (req, res) => {
    const body = await build(pool, req.orgId, req.query);
    res.set({
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="tally-${name}-${req.query.from}-to-${req.query.to}.xml"`,
    }).send(body);
});
router.get('/tally/ledgers.xml', ...xmlFile(tally.exportLedgers, 'ledgers'));
router.get('/tally/vouchers.xml', ...xmlFile(tally.exportVouchers, 'vouchers'));

router.get('/staff-jobs', ...handle('MANAGE_SYSTEM', async (req) => ({ jobs: floor.FLOOR_JOBS, staff: await floor.listStaffJobs(pool, req.orgId) })));
router.put('/staff-jobs/:memberId', ...handle('MANAGE_SYSTEM', async (req) => ({
    staff: await floor.setStaffJobs(pool, req.orgId, Number(req.params.memberId), req.body?.jobs, actorFromReq(req)),
})));

export default router;
