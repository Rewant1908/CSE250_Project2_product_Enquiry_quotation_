// backend/routes/agentChat.js
// Authenticated dealer/admin SSE chat endpoint.
// Mounted as: POST /api/agents/user-chat

import express from 'express'
import { checkPermission } from '../middleware/checkPermission.js'
import { runCoordinator } from '../agents/runner/coordinatorRunner.js'
import { runWithTools } from '../agents/runner/toolRunner.js'
import { buildDealerTools } from '../agents/tools/dealerTools.js'
import { getHistory, appendMessages } from '../agents/runner/sessionStore.js'
import { consumeAiQuota } from '../services/usageMeterService.js'
import { randomUUID } from 'crypto'
import db from '../db.js'
import logger from '../logger.js'

const router = express.Router()

router.post('/', checkPermission('USE_DEALER_AGENT'), async (req, res) => {
  const { session: sessionId, message, history = [] } = req.body
  const text = String(message || '').trim()
  if (!text) return res.status(400).json({ error: 'message is required' })

  const quota = await consumeAiQuota(req.orgId || req.user?.organization_id || 1, db).catch(() => ({ allowed: true }))
  if (!quota.allowed) {
    return res.status(quota.statusCode || 429).json({
      error: quota.reason || 'Monthly AI quota exceeded',
      code: 'AI_QUOTA_EXCEEDED',
      used: quota.used,
      limit: quota.limit,
    })
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()

  const emit = (event, data) => {
    try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }
    catch (err) { logger.warn({ err, event }, 'agentChat SSE emit failed') }
  }

  const sid = sessionId || randomUUID()

  try {
    const storedHistory = await getHistory(sid, req.user.user_id)
    const fullHistory = Array.isArray(history) && history.length
      ? history
      : (Array.isArray(storedHistory) ? storedHistory : [])
    const isAdmin = req.user?.role === 'admin' || req.user?.role === 'owner'
    let finalResponse = ''

    if (isAdmin) {
      finalResponse = await runCoordinator({
        query: text,
        history: fullHistory,
        db,
        sessionId: sid,
        emit,
      })
    } else {
      finalResponse = await runWithTools({
        systemPrompt: [
          'You are the Textile ERP Dealer Assistant.',
          'You can look up stock rolls (with shade lots, widths, bale/cut-piece pricing, and clearance offers),',
          'check KPIs & credit exposure, check receivables/invoices & Bilty/LR dispatches, and create draft quotations.',
          'Use only your tools. Never reveal another dealer\'s data or supplier/cost margins. Keep answers concise.',
        ].join(' '),
        tools: buildDealerTools(req.user.user_id, req.orgId || req.user.organization_id),
        userMessage: text,
        history: fullHistory,
        db,
        emit,
      })
    }

    await appendMessages(sid, req.user.user_id, [
      { role: 'user',      content: text },
      { role: 'assistant', content: finalResponse },
    ])
    emit('done', { response: finalResponse, sessionId: sid })
    res.end()
  } catch (err) {
    logger.error({ err }, 'agentChat route error')
    emit('error', { message: err.message })
    res.end()
  }
})

export default router
