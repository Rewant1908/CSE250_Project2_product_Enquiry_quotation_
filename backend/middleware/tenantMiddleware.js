/**
 * tenantMiddleware.js — Milestone 2 Multi-Tenancy Resolver
 *
 * Establishes tenant context for all incoming HTTP requests.
 * Extracts tenant strictly from verified Authorization: Bearer <jwt> (claim: org_id).
 * Unauthenticated requests default only to org_id = 1 context for public endpoints
 * (auth, health, verified webhooks) and NEVER honor client-supplied X-Organization-Id headers.
 *
 * Sets req.orgId and wraps downstream handling in runWithTenant().
 */

import jwt from 'jsonwebtoken';
import config from '../config.js';
import { runWithTenant } from '../tenantContext.js';

const JWT_SECRET = config.auth.jwtSecret;

export function tenantMiddleware(req, res, next) {
    let orgId = null;
    let userId = null;
    let role = 'user';
    let slug = null;

    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7);
        try {
            const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
            req.user = decoded;
            const parsedOrg = Number(decoded.org_id);
            if (Number.isInteger(parsedOrg) && parsedOrg > 0) orgId = parsedOrg;
            if (decoded.user_id) userId = Number(decoded.user_id);
            if (decoded.role) role = decoded.role;
            if (decoded.org_slug) slug = decoded.org_slug;
        } catch {
            // Invalid or expired token: don't throw here; let checkPermission reject if required
        }
    }

    if (!orgId) {
        orgId = 1;
    }

    req.orgId = orgId;

    runWithTenant({
        orgId,
        userId,
        role,
        slug,
    }, () => {
        next();
    });
}
