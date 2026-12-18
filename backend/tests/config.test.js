// backend/tests/config.test.js
// Tests for configuration validation (Milestone 1)

import { describe, it } from 'node:test'
import assert           from 'node:assert/strict'
import { loadConfig }   from '../config.js'

describe('config.js validation', () => {
    it('loads defaults in test mode', () => {
        const conf = loadConfig()
        assert.ok(conf)
        assert.equal(conf.env, 'test')
        assert.equal(typeof conf.port, 'number')
        assert.equal(typeof conf.db.host, 'string')
        assert.equal(conf.auth.passwordMinLength, 8)
        assert.ok(Array.isArray(conf.cors.allowedOrigins))
    })

    it('uses dev JWT secret fallback in test/dev when none is provided', () => {
        const conf = loadConfig()
        assert.ok(conf.auth.jwtSecret.length >= 32)
    })

    it('exposes Redis, CORS, rate limits and worker flags', () => {
        const conf = loadConfig()
        assert.equal(typeof conf.redis.cacheEnabled, 'boolean')
        assert.equal(typeof conf.redis.url, 'string')
        assert.equal(typeof conf.rateLimit.global, 'number')
        assert.equal(typeof conf.rateLimit.auth, 'number')
        assert.equal(typeof conf.worker.inProcess, 'boolean')
        assert.equal(typeof conf.shutdownTimeoutMs, 'number')
    })
})
