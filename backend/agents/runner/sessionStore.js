// sessionStore.js — Conversation session store (short-term agent memory)
//
// Stores per-user, per-session chat history so follow-up questions work
// naturally without re-sending the full DB context.
//
// Milestone 1 (SaaS roadmap):
//   - Backed by Redis so sessions survive restarts/redeploys and are shared
//     across every API replica. Falls back to an in-process Map only when
//     Redis is unavailable (local dev) — never rely on that in production.
//   - Sessions are bound to the owning user: the key is
//       agent:session:{userId}:{sessionId}
//     so a client-supplied sessionId can never read another user's history.
//   - All functions are async.
//
// Sessions expire after SESSION_TTL_SECONDS (default 30 min) of inactivity.

import * as cache from '../../cache.js'
import logger     from '../../logger.js'

export const SESSION_TTL_SECONDS = 30 * 60   // 30 minutes
export const MAX_HISTORY_LEN     = 40        // max messages kept per session (20 turns)
const SWEEP_INTERVAL_MS          = 5 * 60 * 1000

// ── In-process fallback (dev only) ───────────────────────────────────────────
const memorySessions = new Map()
let warnedFallback   = false

const sweeper = setInterval(() => {
    const cutoff = Date.now() - SESSION_TTL_SECONDS * 1000
    for (const [key, s] of memorySessions) {
        if (s.lastActive < cutoff) memorySessions.delete(key)
    }
}, SWEEP_INTERVAL_MS)
sweeper.unref() // never keep the process alive just for the sweeper

function useFallback() {
    if (cache.isReady()) return false
    if (!warnedFallback) {
        warnedFallback = true
        logger.warn('[sessionStore] Redis unavailable — using in-process sessions (NOT safe for multiple replicas)')
    }
    return true
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function ownerId(userId) {
    if (userId === undefined || userId === null || userId === '') {
        throw new Error('sessionStore: userId is required (sessions are user-scoped)')
    }
    return String(userId)
}

export function sessionKey(sessionId, userId) {
    if (!sessionId) throw new Error('sessionStore: sessionId is required')
    return `agent:session:${ownerId(userId)}:${sessionId}`
}

function emptySession() {
    return { history: [], lastActive: Date.now(), agentName: null }
}

async function load(key) {
    if (useFallback()) return memorySessions.get(key) || null
    return cache.get(key)
}

async function save(key, session) {
    session.lastActive = Date.now()
    if (useFallback()) { memorySessions.set(key, session); return }
    await cache.set(key, session, SESSION_TTL_SECONDS)
}

// ── Public API ───────────────────────────────────────────────────────────────

/** getHistory(sessionId, userId) → [{role, content}] (empty if none) */
export async function getHistory(sessionId, userId) {
    const s = await load(sessionKey(sessionId, userId))
    return Array.isArray(s?.history) ? s.history : []
}

/**
 * appendMessages(sessionId, userId, messages, agentName?)
 * messages: [{ role: 'user' | 'assistant', content }]
 * Trims history to MAX_HISTORY_LEN (keeps the most recent) and refreshes TTL.
 */
export async function appendMessages(sessionId, userId, messages, agentName = null) {
    const key     = sessionKey(sessionId, userId)
    const session = (await load(key)) || emptySession()
    for (const m of messages) {
        session.history.push({ role: m.role, content: String(m.content ?? '') })
    }
    if (session.history.length > MAX_HISTORY_LEN) {
        session.history = session.history.slice(-MAX_HISTORY_LEN)
    }
    if (agentName) session.agentName = agentName
    await save(key, session)
}

/** appendToSession(sessionId, role, content, userId) — single-message helper */
export async function appendToSession(sessionId, role, content, userId) {
    await appendMessages(sessionId, userId, [{ role, content }])
}

/** clearSession(sessionId, userId) — wipes history (user started a new topic) */
export async function clearSession(sessionId, userId) {
    const key = sessionKey(sessionId, userId)
    memorySessions.delete(key)
    await cache.del(key)
}

/** sessionInfo(sessionId, userId) — metadata for debugging, or null */
export async function sessionInfo(sessionId, userId) {
    const s = await load(sessionKey(sessionId, userId))
    if (!s) return null
    return {
        sessionId,
        agentName:  s.agentName,
        turns:      Math.floor(s.history.length / 2),
        messages:   s.history.length,
        lastActive: new Date(s.lastActive).toISOString(),
    }
}
