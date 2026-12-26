// backend/routes/handler.js — permission check + JSON response + error mapping for thin routers.

import logger from '../logger.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { WeavingError as DomainError } from '../services/weaving/weavingCommon.js';

export const actorFromReq = (req) => ({ user_id: req.user.user_id, username: req.user.username, ipAddress: req.ip });

/** fn(req, res) returns the JSON body, or undefined if it has already sent the response. */
export const handle = (permission, fn, status = 200) => [
    checkPermission(permission),
    async (req, res) => {
        try {
            const data = await fn(req, res);
            if (data !== undefined) res.status(data.idempotentReplay ? 200 : status).json({ success: true, ...data });
        } catch (err) {
            if (err instanceof DomainError) {
                return res.status(err.status).json({ success: false, error: err.message, code: err.code });
            }
            logger.error({ err, path: req.originalUrl }, 'Request failed');
            res.status(500).json({ success: false, error: 'Internal server error' });
        }
    },
];
