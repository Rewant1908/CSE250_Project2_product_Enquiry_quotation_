// backend/agents/runner/toolRunner.js
// Universal function-calling loop — works with Groq, Qwen, OpenAI, OpenRouter.
// Set AGENT_PROVIDER=openai + OPENAI_BASE_URL in .env to switch providers.
//
// Groq example:
//   AGENT_PROVIDER=openai
//   OPENAI_API_KEY=gsk_...
//   OPENAI_BASE_URL=https://api.groq.com/openai/v1
//   AGENT_MODEL=llama-3.3-70b-versatile
//
// Gemini (default, unchanged):
//   AGENT_PROVIDER=gemini
//   GEMINI_API_KEY=...
//   AGENT_MODEL=gemini-2.0-flash

import logger from '../../logger.js'
import { createToolSet } from './toolSelection.js'

const MAX_TOOL_TURNS = 10
const MAX_RETRIES    = 3
const MAX_WAIT_SECONDS = 65
const MAX_RESULT_CHARS = 10_000

// ── Retry helper ─────────────────────────────────────────────────────

/** Seconds the provider asks us to wait, from its header or its message. */
function retryAfterSeconds(err) {
  const header = Number(err?.headers?.get?.('retry-after') ?? err?.headers?.['retry-after'])
  if (Number.isFinite(header) && header > 0) return header
  const m = /(?:retry|try again) in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?/i.exec(err?.message || '')
  const parsed = m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : 0
  return parsed || 20
}

async function withRetry(fn, label = 'api call', emit = () => {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const msg = err?.message || ''
      if (err?.status === 401 || err?.status === 403) {
        throw new Error('The AI provider rejected the API key. Check the key in backend/.env.')
      }
      if (err?.status === 413) {
        throw new Error('This chat has grown too long for the AI plan. Start a new chat and ask again.')
      }
      const limited = err?.status === 429 || /\b429\b|Too Many Requests|quota|rate_limit/i.test(msg)
      const passing = err?.status >= 500 || err?.name === 'APIConnectionError'
      if (!limited && !passing) throw err

      const seconds = limited ? Math.ceil(retryAfterSeconds(err)) + 1 : 2
      if (attempt >= MAX_RETRIES || seconds > MAX_WAIT_SECONDS) {
        throw new Error(limited
          ? `The AI usage limit is reached. Try again in about ${Math.max(1, Math.ceil(seconds / 60))} minute(s).`
          : 'The AI service is not responding. Try again in a minute.')
      }
      logger.warn({ label, attempt, seconds, error: msg }, 'AI provider busy, retrying')
      emit('step', { type: 'thinking', message: `AI service is busy. Continuing in ${seconds} seconds...` })
      await new Promise(r => setTimeout(r, seconds * 1000))
    }
  }
}

/** Large results would fill the plan's per-minute allowance on their own. */
function resultForModel(result) {
  const json = JSON.stringify(result) ?? 'null'
  return json.length <= MAX_RESULT_CHARS
    ? json
    : `${json.slice(0, MAX_RESULT_CHARS)}\n[Cut short: ${json.length} characters in total. Say the list is partial, or use a narrower filter.]`
}

// ── Gemini function-calling loop ────────────────────────────────────────

async function runWithToolsGemini({ systemPrompt, tools, userMessage, history, db, emit }) {
  const { GoogleGenerativeAI } = await import('@google/generative-ai')
  const client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY)

  const model = client.getGenerativeModel({
    model:             process.env.AGENT_MODEL || 'gemini-2.0-flash',
    systemInstruction: systemPrompt,
    tools: [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })) }]
  })

  const geminiHistory = history.map(h => ({
    role:  h.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: h.content }]
  }))

  const chat    = model.startChat({ history: geminiHistory })
  let   message = userMessage
  let   turn    = 0

  while (turn < MAX_TOOL_TURNS) {
    emit('step', { type: 'thinking', turn, message: turn === 0 ? 'Analysing request...' : 'Processing tool results...' })

    const result    = await withRetry(() => chat.sendMessage(message), `gemini-turn-${turn}`, emit)
    const parts     = result.response.candidates?.[0]?.content?.parts ?? []
    const toolCalls = parts.filter(p => p.functionCall)

    if (!toolCalls.length) return parts.find(p => p.text)?.text || ''

    const responses = []
    for (const part of toolCalls) {
      const { name, args } = part.functionCall
      const tool = tools.find(t => t.name === name)
      emit('step', { type: 'tool_call', tool: name, args })
      logger.info({ tool: name, args }, 'Agent tool call')
      let toolResult
      try {
        if (!tool) throw new Error(`Unknown tool: ${name}`)
        toolResult = await tool.execute(args, db)
        emit('step', { type: 'tool_result', tool: name, result: toolResult })
      } catch (err) {
        toolResult = { error: err.message }
        emit('step', { type: 'tool_error', tool: name, error: err.message })
        logger.error({ tool: name, error: err.message }, 'Tool execution failed')
      }
      responses.push({ functionResponse: { name, response: toolResult } })
    }

    message = responses
    turn++
  }

  return 'Maximum reasoning steps reached.'
}

// ── OpenAI-compatible function-calling loop (Groq / Qwen / OpenRouter) ──────

async function runWithToolsOpenAI({ systemPrompt, tools, userMessage, history, db, emit }) {
  const OpenAI = (await import('openai')).default
  const client = new OpenAI({
    apiKey:  process.env.OPENAI_API_KEY,
    baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    maxRetries: 0, // withRetry handles it, and tells the person waiting
    timeout: 60_000,
  })

  // Earlier questions count too, so "accept it" after "show quotation 5" still finds its tools.
  const recent = history.slice(-4).filter(h => h.role === 'user').map(h => h.content)
  const toolSet = createToolSet(tools, [userMessage, ...recent].join(' '))
  const schemas = () => toolSet.active.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }))

  // Build messages array: system + history + current message
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.map(h => ({
      role:    h.role === 'assistant' ? 'assistant' : 'user',
      content: h.content
    })),
    { role: 'user', content: userMessage }
  ]

  let turn = 0

  while (turn < MAX_TOOL_TURNS) {
    emit('step', { type: 'thinking', turn, message: turn === 0 ? 'Analysing request...' : 'Processing tool results...' })

    let response
    try {
      response = await withRetry(() =>
        client.chat.completions.create({
          model:      process.env.AGENT_MODEL || 'llama-3.3-70b-versatile',
          messages,
          tools:      schemas(),
          tool_choice: 'auto',
        }),
        `openai-turn-${turn}`,
        emit
      )
    } catch (err) {
      // Some providers refuse the whole reply when the model names a tool it was not sent. Send it and go again.
      const missing = err?.status === 400 && /call tool ['"`]?([a-z_]+)/i.exec(err.message)?.[1]
      const known = toolSet.active.some(t => t.name === missing)
      if (!missing || known || !toolSet.load(missing)) throw err
      turn++
      continue
    }

    const choice    = response.choices[0]
    const msg       = choice.message
    const toolCalls = msg.tool_calls ?? []

    // No tool calls — final answer
    if (!toolCalls.length) {
      return msg.content || ''
    }

    // Append the assistant's tool-call message to history
    messages.push(msg)

    // Execute each tool and append results
    for (const tc of toolCalls) {
      const name = tc.function.name
      let   args
      try { args = JSON.parse(tc.function.arguments) } catch (_) { args = {} }

      const tool = toolSet.active.find(t => t.name === name)
      emit('step', { type: 'tool_call', tool: name, args })
      logger.info({ tool: name, args }, 'Agent tool call')

      let toolResult
      try {
        if (!tool) throw new Error(`Unknown tool: ${name}`)
        toolResult = await tool.execute(args, db)
        emit('step', { type: 'tool_result', tool: name, result: toolResult })
      } catch (err) {
        toolResult = { error: err.message }
        emit('step', { type: 'tool_error', tool: name, error: err.message })
        logger.error({ tool: name, error: err.message }, 'Tool execution failed')
      }

      messages.push({
        role:         'tool',
        tool_call_id: tc.id,
        content:      resultForModel(toolResult),
      })
    }

    turn++
  }

  return 'Maximum reasoning steps reached.'
}

// ── Unified entry point ──────────────────────────────────────────────────────

export async function runWithTools(opts) {
  const provider = (process.env.AGENT_PROVIDER || 'gemini').toLowerCase()

  if (provider === 'openai') {
    if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set')
    return runWithToolsOpenAI({ ...opts, history: opts.history ?? [] })
  }

  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set')
  return runWithToolsGemini({ ...opts, history: opts.history ?? [] })
}
