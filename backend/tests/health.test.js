// backend/tests/health.test.js
// Tests for /health and /ready endpoints (Milestone 1)

import { describe, it, before, after } from 'node:test'
import assert                           from 'node:assert/strict'
import app                              from '../server.js'
import * as cache                       from '../cache.js'
import config                           from '../config.js'

describe('health and readiness endpoints', () => {
    let server
    let baseUrl

    before(async () => {
        if (config.redis.cacheEnabled && !cache.isReady()) {
            const deadline = Date.now() + 2000
            while (!cache.isReady() && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 25))
            }
        }
        await new Promise((resolve) => {
            // Listen on ephemeral port for tests
            server = app.listen(0, () => {
                const port = server.address().port
                baseUrl = `http://127.0.0.1:${port}`
                resolve()
            })
        })
    })

    after(async () => {
        if (server) {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    it('GET /health returns 200 with ok status and uptime', async () => {
        const res = await fetch(`${baseUrl}/health`)
        assert.equal(res.status, 200)
        const data = await res.json()
        assert.equal(data.status, 'ok')
        assert.equal(typeof data.uptime, 'number')
        assert.ok(data.ts)
    })

    it('GET /ready returns 200 with db and redis check status', async () => {
        const res = await fetch(`${baseUrl}/ready`)
        assert.equal(res.status, 200)
        const data = await res.json()
        assert.equal(data.status, 'ready')
        assert.equal(data.checks.db, true)
        assert.equal(typeof data.checks.redis, 'boolean')
    })
})
