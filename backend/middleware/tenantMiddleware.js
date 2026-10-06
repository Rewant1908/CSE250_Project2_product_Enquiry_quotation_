/**
 * tenantMiddleware.js — Milestone 2 Multi-Tenancy Resolver
 *
 * Establishes tenant context for all incoming HTTP requests.
 * Extracts tenant from:
 * 1. Authorization: Bearer <jwt> (claim: org_id)
 * 2. X-Organization-Id request header
 * 3. Default fallback: KT Impex (org_id = 1)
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
            if (decoded.org_id) orgId = Number(decoded.org_id);
            if (decoded.user_id) userId = Number(decoded.user_id);
            if (decoded.role) role = decoded.role;
            if (decoded.org_slug) slug = decoded.org_slug;
        } catch {
            // Invalid or expired token: don't throw here; let checkPermission reject if required
        }
    }

    if (!orgId && req.headers['x-organization-id']) {
        const headerOrg = Number(req.headers['x-organization-id']);
        if (!isNaN(headerOrg) && headerOrg > 0) {
            orgId = headerOrg;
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
