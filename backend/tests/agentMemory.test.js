// backend/tests/agentMemory.test.js
// Tests for durable DB-backed agent memory (Milestone 1)

import { describe, it, after } from 'node:test'
import assert                 from 'node:assert/strict'
import {
    readMemory,
    writeMemorySnapshot,
    appendMemory,
    listMemoryFiles
} from '../agents/runner/agentMemory.js'
import pool from '../db.js'

describe('agentMemory (DB-backed)', () => {
    const testAgent = `test_agent_${Date.now()}`
    const testUser  = `test_user_${Date.now()}`

    after(async () => {
        await pool.query(
            "DELETE FROM agent_memories WHERE agent_name = ? OR username = ?",
            [testAgent, testUser]
        )
    })

    it('returns empty string when memory does not exist', async () => {
        const content = await readMemory('project', `nonexistent_${Date.now()}`)
        assert.equal(content, '')
    })

    it('writes and reads project-scoped memory', async () => {
        await writeMemorySnapshot('project', testAgent, 'system', '# Test Agent Memory\nRules here.')
        const readBack = await readMemory('project', testAgent, 'system')
        assert.ok(readBack.includes('# Test Agent Memory'))
    })

    it('writes and reads user-scoped memory for specific username', async () => {
        await writeMemorySnapshot('user', testAgent, testUser, 'User specific notes')
        const userMem = await readMemory('user', testAgent, testUser)
        assert.equal(userMem, 'User specific notes')

        // Other user cannot read it
        const otherMem = await readMemory('user', testAgent, 'different_user')
        assert.equal(otherMem, '')
    })

    it('appends timestamped entry to existing memory', async () => {
        await writeMemorySnapshot('project', testAgent, 'system', 'Base line')
        await appendMemory('project', testAgent, 'system', 'New insight learned')

        const combined = await readMemory('project', testAgent, 'system')
        assert.ok(combined.startsWith('Base line'))
        assert.ok(combined.includes('<!-- appended'))
        assert.ok(combined.includes('New insight learned'))
    })

    it('lists memory files with metadata', async () => {
        const files = await listMemoryFiles('user', testUser)
        assert.ok(Array.isArray(files))
        assert.ok(files.some(f => f.agentName === testAgent))
        const found = files.find(f => f.agentName === testAgent)
        assert.equal(found.scope, 'user')
        assert.ok(found.sizeBytes > 0)
    })
})
