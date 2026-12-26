// backend/agents/runner/toolSelection.js
// Describing every tool on every request costs more tokens than small provider plans allow per
// minute. Send the tools that match the question, plus `load_tools` so the model can ask for others.

const MAX_CHARS = 6000 // below this, sending everything is cheap enough
const MAX_PICKED = 8
const STOP = new Set('a an and all any are as at be by can do does for from get give has have how i in is it list many me much my of on or our please show tell that the then this to total up us was we what when which who with you your'.split(' '))
// Words people use → words the tools use
const ALIASES = {
  roll: ['than', 'warehouse'], fabric: ['than', 'stock'], metre: ['stock'], meter: ['stock'], godown: ['warehouse'],
  bill: ['invoice'], party: ['retailer'], shop: ['retailer'], customer: ['retailer'], owe: ['outstanding'], due: ['outstanding'], udhaar: ['outstanding'],
  loom: ['weaving'], yarn: ['weaving'], po: ['purchase'], profit: ['margin'], gst: ['tax'], vat: ['tax'], quote: ['quotation'], mill: ['supplier'],
}

const words = (text) =>
  String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))

const schemaSize = (t) => JSON.stringify([t.name, t.description, t.parameters]).length

export function pickTools(tools, text) {
  const wanted = new Set(words(text).filter((w) => !STOP.has(w)).flatMap((w) => [w, ...(ALIASES[w] || [])]))
  return tools
    .map((tool) => {
      const name = new Set(words(tool.name))
      const about = new Set(words(tool.description))
      let score = 0
      for (const w of wanted) score += name.has(w) ? 3 : about.has(w) ? 1 : 0
      return { tool, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_PICKED)
    .map((x) => x.tool)
}

/**
 * Returns the live tool list for one conversation. `active` grows when the model calls load_tools,
 * so read it again on every turn. `load(name)` adds one tool and says whether it exists.
 */
export function createToolSet(tools, text) {
  if (tools.reduce((sum, t) => sum + schemaSize(t), 0) <= MAX_CHARS) {
    return { active: tools, load: (name) => tools.some((t) => t.name === name) }
  }
  const active = pickTools(tools, text)
  const load = (name) => {
    const tool = tools.find((t) => t.name === name)
    if (tool && !active.includes(tool)) active.push(tool)
    return Boolean(tool)
  }
  const names = tools.map((t) => t.name)
  active.push({
    name: 'load_tools',
    description: `Make more tools available before calling them. Use when none of your current tools fits. All tools: ${names.join(', ')}`,
    parameters: {
      type: 'object',
      properties: { names: { type: 'array', items: { type: 'string' }, description: 'Exact tool names, at most 6.' } },
      required: ['names'],
    },
    execute: async ({ names: asked }) => {
      const list = (Array.isArray(asked) ? asked : []).slice(0, 6)
      return { ready: list.filter(load), unknown: list.filter((n) => !names.includes(n)) }
    },
  })
  return { active, load }
}
