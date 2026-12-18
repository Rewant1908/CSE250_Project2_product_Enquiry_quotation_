// backend/services/auditService.js
// Non-blocking audit logger recording who changed what across each tenant.

import pool from '../db.js'
import logger from '../logger.js'
import { getOrgId } from '../tenantContext.js'

export async function recordAudit(connOrPool, {
    orgId,
    userId = null,
    username = null,
    action,
    resourceType,
    resourceId = null,
    details = null,
    ipAddress = null,
}) {
    const db = connOrPool || pool
    const tenantId = Number(orgId || getOrgId(1))
    const jsonStr = details !== null && details !== undefined ? JSON.stringify(details) : null
    await db.query(
        `INSERT INTO audit_logs
            (organization_id, user_id, username, action, resource_type, resource_id, details_json, ip_address)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            tenantId,
            userId ? Number(userId) : null,
            username ? String(username).slice(0, 100) : null,
            String(action || 'unknown').slice(0, 80),
            String(resourceType || 'unknown').slice(0, 60),
            resourceId !== null && resourceId !== undefined ? String(resourceId).slice(0, 64) : null,
            jsonStr,
            ipAddress ? String(ipAddress).slice(0, 64) : null,
        ]
    )
}

export function auditFromReq(req, { action, resourceType, resourceId = null, details = null }) {
    const orgId = req.orgId || req.user?.org_id || getOrgId(1)
    const userId = req.user?.user_id || null
    const username = req.user?.username || null
    const ipAddress = req.ip || req.headers['x-forwarded-for'] || null
    recordAudit(pool, {
        orgId,
        userId,
        username,
        action,
        resourceType,
        resourceId,
        details,
        ipAddress,
    }).catch((err) => {
        logger.warn({ err: err.message, action, resourceType }, '[audit] failed to record audit log')
    })
}
