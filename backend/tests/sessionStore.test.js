// backend/tests/sessionStore.test.js
// Tests for user-scoped session store (Milestone 1)

import { describe, it, before, after } from 'node:test'
import assert                           from 'node:assert/strict'
import {
    getHistory,
    appendMessages,
    appendToSession,
    clearSession,
    sessionInfo,
    sessionKey,
    MAX_HISTORY_LEN
} from '../agents/runner/sessionStore.js'
import * as cache from '../cache.js'

describe('sessionStore (user-scoped)', () => {
    const testSessionId = `test_sid_${Date.now()}`
    const userA = 101
    const userB = 102

    after(async () => {
        await clearSession(testSessionId, userA)
        await clearSession(testSessionId, userB)
    })

    it('requires userId when generating sessionKey', () => {
        assert.throws(() => sessionKey('s1', null), /userId is required/)
        assert.throws(() => sessionKey('s1', undefined), /userId is required/)
        assert.equal(sessionKey('s1', 42), 'agent:session:42:s1')
    })

    it('returns empty array for non-existent session', async () => {
        const history = await getHistory(`missing_${Date.now()}`, userA)
        assert.deepEqual(history, [])
    })

    it('stores and retrieves history for userA', async () => {
        await appendToSession(testSessionId, 'user', 'Hello assistant', userA)
        await appendToSession(testSessionId, 'assistant', 'Hello! How can I help?', userA)

        const history = await getHistory(testSessionId, userA)
        assert.equal(history.length, 2)
        assert.equal(history[0].role, 'user')
        assert.equal(history[0].content, 'Hello assistant')
        assert.equal(history[1].role, 'assistant')
    })

    it('enforces tenant/user isolation: userB cannot see userA session history', async () => {
        const historyB = await getHistory(testSessionId, userB)
        assert.deepEqual(historyB, [], 'userB should see empty history for userA session ID')
    })

    it('caps history length at MAX_HISTORY_LEN', async () => {
        const bulkSession = `bulk_${Date.now()}`
        const msgs = Array.from({ length: MAX_HISTORY_LEN + 10 }, (_, i) => ({
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: `Message ${i}`,
        }))

        await appendMessages(bulkSession, userA, msgs, 'dealer')
        const history = await getHistory(bulkSession, userA)
        assert.equal(history.length, MAX_HISTORY_LEN)
        // Kept most recent messages
        assert.equal(history[history.length - 1].content, `Message ${MAX_HISTORY_LEN + 9}`)

        const info = await sessionInfo(bulkSession, userA)
        assert.equal(info.agentName, 'dealer')
        assert.equal(info.messages, MAX_HISTORY_LEN)

        await clearSession(bulkSession, userA)
    })

    it('clears session for specific user', async () => {
        await clearSession(testSessionId, userA)
        const history = await getHistory(testSessionId, userA)
        assert.deepEqual(history, [])
    })
})
