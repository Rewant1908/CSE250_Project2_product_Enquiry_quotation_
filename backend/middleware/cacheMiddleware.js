// cacheMiddleware.js — Express middleware for route-level caching
// Milestone 2: Multi-tenant cache partitioning (prefixes keys with t:{orgId}:)

import { get, set, del } from '../cache.js'
import { getOrgId } from '../tenantContext.js'

function resolveKey(req, keyOrFn) {
    const raw = typeof keyOrFn === 'function' ? keyOrFn(req) : keyOrFn
    const orgId = req.orgId || getOrgId(1)
    return raw.startsWith('t:') ? raw : `t:${orgId}:${raw}`
}

/**
 * cache(keyOrFn, ttlSeconds)
 * Middleware: serves cached response if available, otherwise runs the handler
 * and caches its JSON response scoped to the tenant.
 */
export function cache(keyOrFn, ttlSeconds = 60) {
    return async (req, res, next) => {
        const key = resolveKey(req, keyOrFn)

        // Try cache first
        const cached = await get(key)
        if (cached !== null) {
            res.setHeader('X-Cache', 'HIT')
            return res.json(cached)
        }

        // Intercept res.json to cache the response
        const originalJson = res.json.bind(res)
        res.json = async (body) => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
                await set(key, body, ttlSeconds)
            }
            res.setHeader('X-Cache', 'MISS')
            return originalJson(body)
        }

        next()
    }
}

/**
 * invalidate(...keys)
 * Middleware: deletes the specified cache keys (scoped to the active tenant)
 * AFTER the handler runs successfully.
 */
export function invalidate(...keys) {
    return (req, res, next) => {
        res.on('finish', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
                const orgId = req.orgId || getOrgId(1)
                const scopedKeys = keys.map((k) => (k.startsWith('t:') ? k : `t:${orgId}:${k}`))
                del(...scopedKeys).catch(() => {})
            }
        })
        next()
    }
}
