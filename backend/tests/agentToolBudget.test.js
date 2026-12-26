// backend/tests/agentToolBudget.test.js
// The AI must stay inside small provider plans and must never wait in silence.

import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { ALL_ACTION_TOOLS } from '../agents/runner/agentRegistry.js'
import { pickTools } from '../agents/runner/toolSelection.js'
import { runWithTools } from '../agents/runner/toolRunner.js'

describe('AI tool budget', () => {
  const saved = {}
  const KEYS = ['AGENT_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'AGENT_MODEL']
  let server, script, seen
  const say = (content) => ({ body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] } })
  const call = (name, args) => ({ body: { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] } })
  const fail = (status, message, headers = {}) => ({ status, headers, body: { error: { message } } })
  const ran = []
  const tools = ALL_ACTION_TOOLS.map((t) => ({ ...t, execute: async () => { ran.push(t.name); return { ok: true } } }))
  const ask = (userMessage, emit = () => {}, history = []) => runWithTools({ systemPrompt: 'x', tools, userMessage, history, db: null, emit })
  const names = (i) => seen[i].tools.map((t) => t.function.name)

  before(async () => {
    for (const k of KEYS) saved[k] = process.env[k]
    server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c }).on('end', () => {
        seen.push(JSON.parse(raw))
        const next = script.shift()
        res.writeHead(next.status || 200, { 'content-type': 'application/json', ...next.headers })
        res.end(JSON.stringify(next.body))
      })
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    Object.assign(process.env, { AGENT_PROVIDER: 'openai', OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}`, AGENT_MODEL: 'm' })
  })
  after(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    server.close()
  })
  beforeEach(() => { seen = []; ran.length = 0 })

  it('picks the right tools for everyday questions', () => {
    for (const [q, tool] of [
      ['How many fabric rolls are in stock?', 'get_warehouse_summary'], ['accept quotation 5', 'accept_quotation'],
      ['who owes us money, show outstanding', 'get_outstanding_payments'], ['add a new product', 'add_product'],
      ['yarn shortages on looms', 'get_weaving_yarn_shortages'], ['create a purchase order for the mill', 'create_purchase_order'],
      ['show dead stock', 'get_dead_stock_items'], ['generate bill for order 3', 'generate_tax_invoice'],
    ]) assert.ok(pickTools(ALL_ACTION_TOOLS, q).some((t) => t.name === tool), `${q} → ${pickTools(ALL_ACTION_TOOLS, q).map((t) => t.name)}`)
  })

  it('sends a small request and lets the model load any other tool', async () => {
    script = [call('load_tools', { names: ['update_user_role', 'nope'] }), call('update_user_role', {}), say('done')]
    assert.equal(await ask('नमस्ते'), 'done')
    assert.deepEqual(names(0), ['load_tools'])
    assert.ok(names(1).includes('update_user_role'))
    assert.deepEqual(ran, ['update_user_role'])
    script = [say('ok')]
    await ask('show stock and quotations and invoices')
    assert.ok(JSON.stringify(seen.at(-1).tools).length < 12000)
  })

  it('recovers when the provider refuses a tool that was not sent', async () => {
    script = [fail(400, "attempted to call tool 'toggle_user_active' which was not in request.tools"), call('toggle_user_active', {}), say('done')]
    assert.equal(await ask('hello'), 'done')
    assert.deepEqual(ran, ['toggle_user_active'])
  })

  it('says when it is waiting, and gives up clearly on long limits, bad keys and long chats', async () => {
    const steps = []
    script = [fail(429, 'rate_limit', { 'retry-after': '1' }), say('ok')]
    assert.equal(await ask('hello', (_e, d) => steps.push(d.message)), 'ok')
    assert.ok(steps.some((m) => /Continuing in 2 seconds/.test(m)))
    script = [fail(429, 'Rate limit reached. Please try again in 43m12s.')]
    await assert.rejects(ask('hello'), /Try again in about 44 minute/)
    script = [fail(401, 'Invalid API Key')]
    await assert.rejects(ask('hello'), /rejected the API key/)
    script = [fail(413, 'Request too large rate_limit_exceeded')]
    await assert.rejects(ask('hello'), /Start a new chat/)
  })
})
