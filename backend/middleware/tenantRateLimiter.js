// backend/middleware/tenantRateLimiter.js
// Per-tenant API rate limiter (Redis-backed when available, in-memory sliding fallback).

import * as cache from '../cache.js'

const WINDOW_MS = 60 * 1000 // 1 minute
const DEFAULT_MAX_PER_MIN = Number(
    process.env.TENANT_RATE_LIMIT_PER_MIN || (process.env.NODE_ENV === 'test' ? 5000 : 1000)
)

const localBuckets = new Map()

/**
 * Factory for a tenant-aware rate limiter middleware.
 * Keys by `org:{orgId}` when authenticated (falling back to IP before auth).
 */
export function createTenantRateLimiter({ maxPerWindow = DEFAULT_MAX_PER_MIN, windowMs = WINDOW_MS } = {}) {
    return async function tenantRateLimiter(req, res, next) {
        if (req.path === '/health' || req.path === '/ready') return next()

        const ns = process.env.NODE_ENV === 'test' ? 'rl:test' : 'rl'
        const tenantKey = req.orgId
            ? `${ns}:t:${req.orgId}`
            : `${ns}:ip:${req.ip || 'unknown'}`

        const now = Date.now()
        try {
            const client = cache.redisClient?.()
            if (client) {
                const count = await client.incr(tenantKey)
                if (count === 1) await client.pexpire(tenantKey, windowMs)
                res.setHeader('X-Tenant-RateLimit-Limit', String(maxPerWindow))
                res.setHeader('X-Tenant-RateLimit-Remaining', String(Math.max(0, maxPerWindow - count)))
                if (count > maxPerWindow) {
                    return res.status(429).json({
                        error: 'Tenant API rate limit exceeded. Please slow down.',
                        code: 'TENANT_RATE_LIMITED',
                    })
                }
                return next()
            }
        } catch {
            // Fall through cleanly to in-process bucket
        }

        let bucket = localBuckets.get(tenantKey)
        if (!bucket || now >= bucket.resetAt) {
            bucket = { count: 0, resetAt: now + windowMs }
            localBuckets.set(tenantKey, bucket)
        }
        bucket.count += 1
        res.setHeader('X-Tenant-RateLimit-Limit', String(maxPerWindow))
        res.setHeader('X-Tenant-RateLimit-Remaining', String(Math.max(0, maxPerWindow - bucket.count)))
        if (bucket.count > maxPerWindow) {
            return res.status(429).json({
                error: 'Tenant API rate limit exceeded. Please slow down.',
                code: 'TENANT_RATE_LIMITED',
            })
        }
        return next()
    }
}
