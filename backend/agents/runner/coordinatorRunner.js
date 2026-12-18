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
    description: 'Delegate a domain sub-task to a specialist agent. Specialists: inventory, sales, quotation, product, retailer, warehouse, supplier, procurement, pricing, transaction, customer, weaving.',
    parameters: {
      type: 'object',
      properties: {
        specialist: { type: 'string', enum: ['inventory','sales','quotation','product','retailer','warehouse','supplier','procurement','pricing','transaction','customer','weaving'] },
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

You have tools to READ data and PERFORM ACTIONS across the full Textile-Native ERP:
- PRODUCTS & PRICING: add_product (with HSN, MOQ, Bale Rate, Cut-Piece Rate), update_product, delete_product, list_products.
- QUOTATIONS, ORDERS & DISPATCH (O2C): list_quotations, get_quotation_detail, create_quotation, accept_quotation (auto-confirms Order), decline_quotation, list_orders, get_order_detail, update_order_status, dispatch_order (Transporter, Bilty/LR, Vehicle, Bales).
- INVOICES & LEDGER: generate_tax_invoice, list_invoices, get_invoice_detail, collect_invoice_payment, record_retailer_lumpsum_payment (Auto-FIFO), get_retailer_ledger.
- INVENTORY & ROLL MECHANICS: search_product_stock, search_thans_by_shade_or_width, transfer_than_location, adjust_than_stock (shrinkage/damage/remnant), apply_clearance_markdown, get_low_stock_items, get_dead_stock_items.
- PROCUREMENT & MILL RETURNS: list_suppliers, create_supplier, list_purchase_orders, create_purchase_order, create_bale (with PO link), breakdown_bale_into_thans (shade_lot, width, shrinkage, finish, remnant, short_meters), process_mill_bale_return (Debit Note), list_bale_returns, get_warehouse_summary.
- GREY-FABRIC WEAVING (INTERNAL): get_weaving_production_status, get_weaving_yarn_shortages, get_weaving_loom_schedule, get_weaving_wip_and_quality_summary, create_weaving_production_draft, release_weaving_production_order (requires user confirmation), issue_yarn_to_weaving_order (requires user confirmation). Always distinguish [ACTUAL] vs [ESTIMATE] and cite lot/order/roll/loom codes.
- CUSTOMERS, RETAILERS & USERS: create_customer, update_customer, list_customers, list_retailers, get_retailer_detail, list_users, update_user_role.
- TAX & FESTIVAL ANALYTICS: get_sales_summary, get_margin_analysis, get_tax_register_summary (GST/VAT + HSN), get_festival_demand_forecast.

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
