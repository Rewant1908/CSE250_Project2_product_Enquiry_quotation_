// agentMemory.js — Memory read/write/append layer with Redis caching
// Phase 6: AI Memory Design
//
// Three memory scopes:
//   project → shared memory for an agent                (username = 'system')
//   user    → per-user private memory for an agent      (username = owner)
//   local   → agent-session/diagnostic memory           (username = 'system')
//
// Milestone 1 (SaaS roadmap): storage moved from backend/memory/**/*.MEMORY.md
// files to the `agent_memories` table (see migrations 002 + 003). Files on a
// Railway container disk are lost on every redeploy and are not shared between
// replicas; the database is durable and shared. The public API is unchanged.
// The legacy .md files are kept in git only as the initial seed.
//
// Memory update sentinel:
//   Agents signal a memory update by wrapping content between:
//     MEMORY_UPDATE:
//     ...content...
//     END_MEMORY
//   agentRunner.js extracts this block and calls writeMemorySnapshot().
//
// Redis caching:
//   - readMemory()          checks Redis (TTL: 5 min) before hitting the DB
//   - writeMemorySnapshot() writes the DB then busts the Redis key immediately
//   - appendMemory()        appends atomically in SQL, then busts cache

import pool       from '../../db.js'
import * as cache from '../../cache.js'

const MEMORY_TTL   = 300 // 5 minutes
const VALID_SCOPES = new Set(['project', 'user', 'local'])

function normalise(scope, username) {
    const s = VALID_SCOPES.has(scope) ? scope : 'project'
    // Only the 'user' scope is owned by a specific user.
    const u = s === 'user' ? String(username || 'system') : 'system'
    return { scope: s, username: u }
}

function memoryCacheKey(scope, agentName, username = 'system') {
    return `memory:${scope}:${username}:${agentName}`
}

/**
 * readMemory — returns memory contents or empty string if not found.
 * Caches in Redis for MEMORY_TTL seconds to avoid repeated DB reads.
 * Falls back gracefully if Redis is unavailable.
 */
export async function readMemory(rawScope, agentName, rawUsername = 'system') {
    const { scope, username } = normalise(rawScope, rawUsername)
    const key = memoryCacheKey(scope, agentName, username)

    const cached = await cache.get(key)
    if (cached !== null) return cached

    const [row] = await pool.query(
        'SELECT content FROM agent_memories WHERE scope = ? AND username = ? AND agent_name = ?',
        [scope, username, agentName]
    )
    const content = row?.content ?? ''

    await cache.set(key, content, MEMORY_TTL)
    return content
}

/**
 * writeMemorySnapshot — overwrites the memory for a scope (upsert).
 * Busts Redis cache immediately after writing.
 */
export async function writeMemorySnapshot(rawScope, agentName, rawUsername = 'system', content) {
    const { scope, username } = normalise(rawScope, rawUsername)
    await pool.query(
        `INSERT INTO agent_memories (scope, agent_name, username, content)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE content = VALUES(content)`,
        [scope, agentName, username, String(content ?? '')]
    )
    await cache.del(memoryCacheKey(scope, agentName, username))
}

/**
 * appendMemory — appends a timestamped entry without overwriting.
 * Done in a single SQL statement so concurrent appends from different
 * replicas never lose each other's entries.
 */
export async function appendMemory(rawScope, agentName, rawUsername = 'system', newEntry) {
    const { scope, username } = normalise(rawScope, rawUsername)
    const timestamp = new Date().toISOString().split('T')[0]
    const entry     = `<!-- appended ${timestamp} -->\n${newEntry}`
    await pool.query(
        `INSERT INTO agent_memories (scope, agent_name, username, content)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE content = CONCAT(TRIM(TRAILING FROM content), '\n\n', VALUES(content))`,
        [scope, agentName, username, entry]
    )
    await cache.del(memoryCacheKey(scope, agentName, username))
}

/**
 * listMemoryFiles — returns array of { agentName, scope, path, sizeBytes }
 * for all memories under the given scope. `path` is a logical identifier
 * (db://agent_memories/...) kept for API compatibility.
 * Used by the admin memory inspection endpoint.
 */
export async function listMemoryFiles(rawScope = 'project', rawUsername = 'system') {
    const { scope, username } = normalise(rawScope, rawUsername)
    const rows = await pool.query(
        `SELECT agent_name, OCTET_LENGTH(content) AS size_bytes, updated_at
           FROM agent_memories
          WHERE scope = ? AND username = ?
          ORDER BY agent_name`,
        [scope, username]
    )
    return rows.map((r) => ({
        agentName: r.agent_name,
        scope,
        path:      `db://agent_memories/${scope}/${username}/${r.agent_name}`,
        sizeBytes: Number(r.size_bytes),
        updatedAt: r.updated_at,
    }))
}
