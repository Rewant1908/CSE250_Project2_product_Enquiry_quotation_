// cache.js — Redis client for KT Impex
// Uses ioredis. Graceful fallback: if Redis is unavailable,
// all operations are silent no-ops — the server never crashes.

import Redis from 'ioredis'
import config from './config.js'

const CACHE_ENABLED = config.redis.cacheEnabled
const REDIS_URL     = config.redis.url

let client       = null
let ready        = false
let _loggedOnce  = false   // only print the "unavailable" line once

if (CACHE_ENABLED) {
    client = new Redis(REDIS_URL, {
        lazyConnect:          true,
        enableOfflineQueue:   false,
        maxRetriesPerRequest: 1,
        retryStrategy: (times) => {
            // Never give up: a transient Redis outage must not disable caching
            // and sessions until the next deploy. Back off up to 10 s.
            return Math.min(times * 500, 10000)
        },
    })

    client.on('ready', () => {
        ready       = true
        _loggedOnce = false
        console.log('[cache] Redis connected')
    })

    client.on('error', (err) => {
        ready = false
        if (!_loggedOnce) {
            _loggedOnce = true
            console.warn('[cache] Redis unavailable — caching disabled (server still works normally)')
        }
    })

    // Remove 'reconnecting' listener entirely — no more spam
    client.connect().catch(() => {})
}

/** get(key) — returns parsed value or null */
export async function get(key) {
    if (!ready || !client) return null
    try {
        const raw = await client.get(key)
        return raw ? JSON.parse(raw) : null
    } catch { return null }
}

/** set(key, value, ttlSeconds) — stores JSON-serialised value */
export async function set(key, value, ttlSeconds = 60) {
    if (!ready || !client) return
    try {
        await client.set(key, JSON.stringify(value), 'EX', ttlSeconds)
    } catch {}
}

/** del(...keys) — deletes one or more cache keys */
export async function del(...keys) {
    if (!ready || !client || keys.length === 0) return
    try { await client.del(...keys) } catch {}
}

/** flush(pattern) — deletes all keys matching a glob pattern via SCAN */
export async function flush(pattern) {
    if (!ready || !client) return
    try {
        let cursor = '0'
        do {
            const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100)
            cursor = nextCursor
            if (keys.length > 0) await client.del(...keys)
        } while (cursor !== '0')
    } catch {}
}

export const isReady = () => ready

/** redisClient() — raw ioredis client when connected, else null (for atomic ops) */
export const redisClient = () => (ready ? client : null)

/**
 * setIfAbsent(key, value, ttlSeconds) — atomic SET NX.
 * Returns true if the key was set (first writer), false if it already existed.
 * When Redis is unavailable returns null so callers can decide on a fallback.
 */
export async function setIfAbsent(key, value, ttlSeconds) {
    if (!ready || !client) return null
    try {
        const res = await client.set(key, JSON.stringify(value), 'EX', ttlSeconds, 'NX')
        return res === 'OK'
    } catch { return null }
}

/** quit() — closes the connection (graceful shutdown / tests) */
export async function quit() {
    if (!client) return
    try { await client.quit() } catch { client.disconnect() }
    ready = false
}
