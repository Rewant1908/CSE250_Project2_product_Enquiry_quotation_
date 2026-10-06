// backend/agents/runner/coordinatorRunner.js
// Real coordinator: routes to specialists OR executes action tools directly.
// Streams every step via SSE.

import { readFile }         from 'fs/promises'
import { resolve, dirname } from 'path'
import { fileURLToPath }    from 'url'
import { runWithTools }     from './toolRunner.js'
import { ALL_ACTION_TOOLS, AGENT_TOOL_REGISTRY } from './agentRegistry.js'
import { readMemory }       from './agentMemory.js'
import logger               from '../../logger.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname  = dirname(__filename)

function buildInvokeSpecialistTool(db, emit) {
  return {
    name: 'invoke_specialist_agent',
    description: 'Delegate a domain sub-task to a specialist agent. Specialists: inventory, sales, quotation, product, retailer, warehouse, supplier, customer.',
    parameters: {
      type: 'object',
      properties: {
        specialist: { type: 'string', enum: ['inventory','sales','quotation','product','retailer','warehouse','supplier','customer'] },
        task:       { type: 'string', description: 'Exact task for the specialist.' }
      },
      required: ['specialist', 'task']
    },
    execute: async ({ specialist, task }) => {
      const tools = AGENT_TOOL_REGISTRY[specialist]
      if (!tools) return { error: `Unknown specialist: ${specialist}` }
      emit('step', { type: 'spawn', agent: specialist, task, message: `Spawning ${specialist} specialist...` })
      const agentMdPath = resolve(__dirname, `../${specialist}.agent.md`)
      let agentPrompt = `You are the ${specialist} specialist for KT Impex. Use only your tools to perform the requested actions or answer the query.`
      try {
        const raw = await readFile(agentMdPath, 'utf-8')
        const m = raw.match(/^---[\s\S]*?---\n([\s\S]*)$/)
        if (m) agentPrompt = m[1].trim()
      } catch (_) {}
      const result = await runWithTools({
        systemPrompt: agentPrompt, tools,
        userMessage: task, history: [], db,
        emit: (event, data) => emit(event, { ...data, agent: specialist })
      })
      emit('step', { type: 'spawn_complete', agent: specialist, message: `${specialist} agent finished.` })
      return { specialist, result }
    }
  }
}

export async function runCoordinator({ query, history = [], db, sessionId = 'system', emit = () => {} }) {
  const start = Date.now()

  let systemPrompt = `You are the KT Impex AI Coordinator for a premium textile wholesale business. You are the orchestrator and boss of all specialist agents.

You have tools to READ data and PERFORM ACTIONS:
- PRODUCTS: add_product, update_product, delete_product, list_products.
- QUOTATIONS: accept_quotation, decline_quotation, create_quotation, list_quotations, get_quotation_detail.
- INVENTORY & THANS: update_stock_quantity, search_product_stock, get_low_stock_items, get_dead_stock_items.
- WAREHOUSE & BALES: intake_bale, breakdown_bale_into_thans, get_warehouse_summary.
- CUSTOMERS & RETAILERS: create_customer, update_customer, list_customers, list_retailers, get_retailer_detail.
- SUPPLIERS: list_suppliers, create_supplier, update_supplier, delete_supplier.
- SALES: record_payment, get_sales_summary, get_recent_transactions, get_margin_analysis.

Rules:
1. Always call tools for real actions — never pretend you performed an action without calling the tool.
2. If asked to accept a quotation, call accept_quotation with quotation_id.
3. If asked to decline/reject a quotation, call decline_quotation with quotation_id and reason.
4. If asked to add, update, or delete a product, call add_product, update_product, or delete_product.
5. If asked to create a quotation, call create_quotation.
6. For multi-domain or deep analytical workflows, you may invoke specialists using invoke_specialist_agent.
7. Always provide a clear, concise confirmation with IDs, names, and result details.`

  try {
    const agentMdPath = resolve(__dirname, '../coordinator.agent.md')
    const raw = await readFile(agentMdPath, 'utf-8')
    const m = raw.match(/^---[\s\S]*?---\n([\s\S]*)$/)
    if (m) systemPrompt = m[1].trim()
  } catch (_) {}

  const memory = await readMemory('project', 'coordinator', sessionId).catch(() => '')
  if (memory) systemPrompt += `\n\n## Business Memory\n${memory}`

  const coordinatorTools = [...ALL_ACTION_TOOLS, buildInvokeSpecialistTool(db, emit)]

  emit('step', { type: 'coordinator_start', message: 'Coordinator agent started' })

  const response = await runWithTools({
    systemPrompt,
    tools:       coordinatorTools,
    userMessage: query,
    history,
    db,
    emit
  })

  logger.info({ sessionId, durationMs: Date.now() - start, query: query.slice(0,80) }, 'Coordinator run complete')
  return response
}
