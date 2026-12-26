// backend/routes/floor.js — /api/floor: phone screens. Production, receipts and checks are posted
// through /api/weaving and /api/processing, so the same rules apply on a phone and on a desk.

import express from 'express';
import pool from '../db.js';
import { handle, actorFromReq } from './handler.js';
import * as floor from '../services/floorService.js';

const router = express.Router();

router.get('/me', ...handle('PROCESS_VIEW', async (req) => ({ jobs: await floor.getMyJobs(pool, req.orgId, req.user) })));
router.get('/work', ...handle('PROCESS_VIEW', (req) => floor.listFloorWork(pool, req.orgId)));
router.get('/scan', ...handle('PROCESS_VIEW', async (req) => ({ found: await floor.scanCode(pool, req.orgId, req.query.code) })));
router.post('/move', ...handle('PROCESS_OPERATE', (req) => floor.moveRoll(pool, req.orgId, req.body || {}, actorFromReq(req))));

export default router;
