// backend/services/usageMeterService.js
// Per-organization monthly AI message quota & plan enforcement (Milestone 3 SaaS).

import pool from '../db.js'

export const PLAN_LIMITS = Object.freeze({
    starter:    { max_users: 10,  max_ai_messages_mo: 500 },
    growth:     { max_users: 35,  max_ai_messages_mo: 2500 },
    enterprise: { max_users: 200, max_ai_messages_mo: 25000 },
})

export function currentUsagePeriod() {
    return new Date().toISOString().slice(0, 7) // YYYY-MM
}

/**
 * Checks and consumes 1 AI message unit for `orgId`.
 * Automatically rolls over `ai_messages_used_mo` when `usage_period` changes.
 */
export async function consumeAiQuota(orgId, db = pool) {
    const period = currentUsagePeriod()
    const conn = await db.getConnection()
    try {
        await conn.beginTransaction()
        const [org] = await conn.query(
            `SELECT organization_id, is_active, max_ai_messages_mo, ai_messages_used_mo, usage_period
             FROM organizations WHERE organization_id = ? FOR UPDATE`,
            [orgId]
        )
        if (!org) {
            await conn.rollback()
            return { allowed: false, reason: 'Organization not found', statusCode: 404 }
        }
        if (!org.is_active) {
            await conn.rollback()
            return { allowed: false, reason: 'Organization is suspended', statusCode: 403 }
        }

        const used = org.usage_period === period ? Number(org.ai_messages_used_mo || 0) : 0
        const limit = Number(org.max_ai_messages_mo || 500)
        if (used >= limit) {
            await conn.rollback()
            return { allowed: false, used, limit, period, reason: `Monthly AI quota reached (${used}/${limit}). Upgrade plan to continue.`, statusCode: 429 }
        }

        const nextUsed = used + 1
        await conn.query(
            `UPDATE organizations SET ai_messages_used_mo = ?, usage_period = ? WHERE organization_id = ?`,
            [nextUsed, period, orgId]
        )
        await conn.commit()
        return { allowed: true, used: nextUsed, limit, period }
    } catch (err) {
        await conn.rollback()
        throw err
    } finally {
        conn.release()
    }
}
