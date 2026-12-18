// agentMemory.js — Memory read/write/append layer with Redis caching
// Phase 6 & Milestone 2: Multi-tenant durable agent memory
//
// Three memory scopes (scoped per tenant organization_id):
//   project → shared memory for an agent in this org    (username = 'system')
//   user    → per-user private memory for an agent      (username = owner)
//   local   → agent-session/diagnostic memory           (username = 'system')

import pool       from '../../db.js'
import * as cache from '../../cache.js'
import { getOrgId } from '../../tenantContext.js'

const MEMORY_TTL   = 300 // 5 minutes
const VALID_SCOPES = new Set(['project', 'user', 'local'])

function normalise(rawScope, rawUsername, explicitOrgId) {
    const s = VALID_SCOPES.has(rawScope) ? rawScope : 'project'
    const u = s === 'user' ? String(rawUsername || 'system') : 'system'
    const orgId = explicitOrgId !== undefined && explicitOrgId !== null ? Number(explicitOrgId) : getOrgId(1)
    return { scope: s, username: u, orgId }
}

function memoryCacheKey(orgId, scope, agentName, username = 'system') {
    return `t:${orgId}:memory:${scope}:${username}:${agentName}`
}

/**
 * readMemory — returns memory contents or empty string if not found.
 * Caches in Redis for MEMORY_TTL seconds scoped by tenant.
 */
export async function readMemory(rawScope, agentName, rawUsername = 'system', explicitOrgId) {
    const { scope, username, orgId } = normalise(rawScope, rawUsername, explicitOrgId)
    const key = memoryCacheKey(orgId, scope, agentName, username)

    const cached = await cache.get(key)
    if (cached !== null) return cached

    const [row] = await pool.query(
        'SELECT content FROM agent_memories WHERE organization_id = ? AND scope = ? AND username = ? AND agent_name = ?',
        [orgId, scope, username, agentName]
    )
    const content = row?.content ?? ''

    await cache.set(key, content, MEMORY_TTL)
    return content
}

/**
 * writeMemorySnapshot — overwrites the memory for a scope (upsert) scoped by tenant.
 * Busts Redis cache immediately after writing.
 */
export async function writeMemorySnapshot(rawScope, agentName, rawUsername = 'system', content, explicitOrgId) {
    const { scope, username, orgId } = normalise(rawScope, rawUsername, explicitOrgId)
    await pool.query(
        `INSERT INTO agent_memories (organization_id, scope, agent_name, username, content)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE content = VALUES(content)`,
        [orgId, scope, agentName, username, String(content ?? '')]
    )
    await cache.del(memoryCacheKey(orgId, scope, agentName, username))
}

/**
 * appendMemory — appends a timestamped entry without overwriting.
 * Done in a single SQL statement scoped by tenant.
 */
export async function appendMemory(rawScope, agentName, rawUsername = 'system', newEntry, explicitOrgId) {
    const { scope, username, orgId } = normalise(rawScope, rawUsername, explicitOrgId)
    const timestamp = new Date().toISOString().split('T')[0]
    const entry     = `<!-- appended ${timestamp} -->\n${newEntry}`
    await pool.query(
        `INSERT INTO agent_memories (organization_id, scope, agent_name, username, content)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE content = CONCAT(TRIM(TRAILING FROM content), '\n\n', VALUES(content))`,
        [orgId, scope, agentName, username, entry]
    )
    await cache.del(memoryCacheKey(orgId, scope, agentName, username))
}

/**
 * listMemoryFiles — returns array of { agentName, scope, path, sizeBytes }
 * for all memories under the given scope in the active tenant.
 */
export async function listMemoryFiles(rawScope = 'project', rawUsername = 'system', explicitOrgId) {
    const { scope, username, orgId } = normalise(rawScope, rawUsername, explicitOrgId)
    const rows = await pool.query(
        `SELECT agent_name, OCTET_LENGTH(content) AS size_bytes, updated_at
           FROM agent_memories
          WHERE organization_id = ? AND scope = ? AND username = ?
          ORDER BY agent_name`,
        [orgId, scope, username]
    )
    return rows.map((r) => ({
        agentName: r.agent_name,
        scope,
        path:      `db://agent_memories/${orgId}/${scope}/${username}/${r.agent_name}`,
        sizeBytes: Number(r.size_bytes),
        updatedAt: r.updated_at,
    }))
}
