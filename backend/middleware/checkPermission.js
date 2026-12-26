/**
 * checkPermission middleware
 * Verifies JWT from Authorization: Bearer <token> header.
 * Attaches decoded user to req.user.
 *
 * Milestone 2: Multi-tenancy support.
 * - Extracts org_id strictly from verified JWT payload (rejects header overrides).
 * - Enforces permissions supporting 'owner', 'admin', 'staff', 'dealer', 'user'.
 * - Runs subsequent middleware and route handlers inside runWithTenant() context.
 */

import jwt from 'jsonwebtoken';
import config from '../config.js';
import { runWithTenant } from '../tenantContext.js';

const JWT_SECRET = config.auth.jwtSecret;

export const PERMISSION_ROLES = {
    // Operations / analytics
    VIEW_OPERATIONS:          ['owner', 'admin'],
    VIEW_ANALYTICS:           ['owner', 'admin'],

    // Products
    VIEW_PRODUCTS:            ['owner', 'admin', 'dealer', 'user', 'staff'],
    MANAGE_PRODUCTS:          ['owner', 'admin'],

    // Quotations
    VIEW_QUOTATIONS:          ['owner', 'admin', 'dealer', 'user', 'staff'],
    CREATE_QUOTATION:         ['owner', 'admin', 'dealer', 'user', 'staff'],
    UPDATE_QUOTATION:         ['owner', 'admin'],
    MANAGE_QUOTATION_STATUS:  ['owner', 'admin'],
    DELETE_QUOTATION:         ['owner', 'admin'],

    // Retailers
    VIEW_RETAILERS:           ['owner', 'admin', 'user', 'dealer', 'staff'],
    CREATE_RETAILER:          ['owner', 'admin', 'dealer', 'user', 'staff'],
    UPDATE_RETAILER:          ['owner', 'admin'],
    DELETE_RETAILER:          ['owner', 'admin'],

    // Suppliers
    VIEW_SUPPLIERS:           ['owner', 'admin', 'user', 'dealer', 'staff'],
    MANAGE_SUPPLIERS:         ['owner', 'admin'],

    // Bales / inventory
    MANAGE_BALES:             ['owner', 'admin'],

    // Sales / transactions
    RECORD_SALE:              ['owner', 'admin'],
    VIEW_SALES:               ['owner', 'admin'],

    // Orders, Dispatches, Invoices & Payments (Admin ERP)
    MANAGE_ORDERS:            ['owner', 'admin'],
    MANAGE_INVOICES:          ['owner', 'admin'],
    RECORD_PAYMENT:           ['owner', 'admin'],

    // Grey-Fabric Weaving Vertical (internal manufacturing roles only)
    WEAVING_VIEW:              ['owner', 'admin', 'staff'],
    WEAVING_MASTER_MANAGE:     ['owner', 'admin'],
    WEAVING_PLAN_ORDER:        ['owner', 'admin', 'staff'],
    WEAVING_ISSUE_MATERIAL:    ['owner', 'admin', 'staff'],
    WEAVING_REPORT_PRODUCTION: ['owner', 'admin', 'staff'],
    WEAVING_RECEIVE_ROLL:      ['owner', 'admin', 'staff'],
    WEAVING_INSPECT_QUALITY:   ['owner', 'admin', 'staff'],
    WEAVING_APPROVE_EXCEPTION: ['owner', 'admin'],

    // Fabric Processing Vertical (dyeing, printing, finishing, job work …)
    PROCESS_VIEW:              ['owner', 'admin', 'staff'],
    PROCESS_OPERATE:           ['owner', 'admin', 'staff'],
    PROCESS_APPROVE:           ['owner', 'admin'],

    // AI agents
    USE_AGENTS:               ['owner', 'admin'],
    USE_DEALER_AGENT:         ['owner', 'admin', 'dealer', 'user', 'staff'],

    MANAGE_SYSTEM:            ['owner', 'admin'],
};

export function checkPermission(requiredPermission) {
    return (req, res, next) => {
        const authHeader = req.headers['authorization'];
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Unauthorized: missing or malformed token' });
        }

        const token = authHeader.slice(7);

        let decoded;
        try {
            decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        } catch (err) {
            if (err.name === 'TokenExpiredError') {
                return res.status(401).json({ error: 'Token expired — please log in again' });
            }
            return res.status(401).json({ error: 'Invalid token' });
        }

        const allowedRoles = PERMISSION_ROLES[requiredPermission];

        if (!allowedRoles) {
            console.warn(`[checkPermission] Unknown permission: '${requiredPermission}' — denying request`);
            return res.status(403).json({ error: `Forbidden: unknown permission '${requiredPermission}'` });
        }

        if (!allowedRoles.includes(decoded.role)) {
            return res.status(403).json({ error: `Forbidden: requires ${requiredPermission}` });
        }

        const orgId = Number(decoded.org_id);
        if (!Number.isInteger(orgId) || orgId <= 0) {
            return res.status(401).json({ error: 'Unauthorized: token missing valid organization context' });
        }

        const headerOrgRaw = req.headers['x-organization-id'];
        if (headerOrgRaw !== undefined && String(headerOrgRaw).trim() !== '') {
            const headerOrg = Number(headerOrgRaw);
            if (!Number.isInteger(headerOrg) || headerOrg !== orgId) {
                return res.status(403).json({ error: 'Forbidden: X-Organization-Id header cannot override authenticated tenant' });
            }
        }

        req.user = decoded;
        req.orgId = orgId;

        // Wrap execution in AsyncLocalStorage tenant context
        runWithTenant({
            orgId,
            userId: decoded.user_id,
            role: decoded.role,
            slug: decoded.org_slug || null,
        }, () => {
            next();
        });
    };
}
