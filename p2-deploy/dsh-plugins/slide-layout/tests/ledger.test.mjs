// Unit harness for the outbound ledger (P3, 2026-12-18: token usage + cost).
//   positive side: usage from assistant/message {usage} is summed per turn and
//                  written on turn/end, cost_cny computed from the pricing file
//   negative side: missing/unusable pricing -> cost_cny omitted, record still written;
//                  a second turn starts from zero (per-turn, not per-session)

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../ledger.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

function makeHarness(receiptsDir) {
  const handlers = new Map()
  const ctx = {
    on: (event, fn) => {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    logger: { warn: () => {} },
  }
  const emit = (event, data, sessionId = 'session-test') => {
    handlers.get('session/event')?.({ id: sessionId }, { type: event, data })
  }
  return { ctx, emit }
}

const root = mkdtempSync(join(tmpdir(), 'ppa-ledger-'))
const receiptsDir = join(root, '.ppa', 'receipts')
const pricingFile = join(root, '.ppa', 'pricing.json')
mkdirSync(join(root, '.ppa'), { recursive: true })
writeFileSync(pricingFile, JSON.stringify({
  currency: 'CNY',
  models: { 'deepseek-flash': { cache_hit: 0.04, cache_miss: 2.0, output: 8.0 } },
}))

const { ctx, emit } = makeHarness(receiptsDir)
apply(ctx, { receiptsDir, pricingFile })

const readLines = () => readFileSync(join(receiptsDir, 'outbound-ledger.jsonl'), 'utf8')
  .trim().split('\n').map((l) => JSON.parse(l))

// --- turn 1: one step with usage -------------------------------------------
emit('request/header', { header: { tools: [{ name: 'a' }, { name: 'b' }], config: { provider: 'deepseek', model: 'deepseek-flash' } } })
emit('assistant/message', {
  turn: 1, step: 1, message: { content: [] },
  usage: { inputTokens: 741, outputTokens: 1, totalTokens: 7526, cacheReadTokens: 6784 },
})
emit('turn/end', { turn: 1 })

let lines = readLines()
check('turn1: one record written', lines.length === 1, lines.length)
const r1 = lines[0]
check('turn1: usage present', typeof r1.usage === 'object' && r1.usage !== null)
check('turn1: input recorded', r1.usage?.input === 741, JSON.stringify(r1.usage))
check('turn1: cache_read recorded', r1.usage?.cache_read === 6784, JSON.stringify(r1.usage))
check('turn1: cache_write defaults 0', r1.usage?.cache_write === 0, JSON.stringify(r1.usage))
check('turn1: output recorded', r1.usage?.output === 1, JSON.stringify(r1.usage))
check('turn1: total recorded', r1.usage?.total === 7526, JSON.stringify(r1.usage))
check('turn1: steps = 1', r1.usage?.steps === 1, JSON.stringify(r1.usage))
check('turn1: cache_hit_rate', r1.usage?.cache_hit_rate === 0.9014, JSON.stringify(r1.usage))
// (741*2 + 6784*0.04 + 1*8) / 1e6 = 0.00176136 -> 0.001761
check('turn1: cost_cny computed', r1.cost_cny === 0.001761, String(r1.cost_cny))
check('turn1: legacy fields kept', r1.tool_count === 2 && typeof r1.tools_bytes === 'number' && typeof r1.request_total_bytes === 'number')

// --- turn 2: per-turn reset, two-step accumulation -------------------------
emit('assistant/message', { turn: 2, step: 1, message: {}, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 5 } })
emit('assistant/message', { turn: 2, step: 2, message: {}, usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 7, totalTokens: 30 } })
emit('turn/end', { turn: 2 })

lines = readLines()
check('turn2: second record written', lines.length === 2, lines.length)
const r2 = lines[1]
check('turn2: input summed over steps', r2.usage?.input === 30, JSON.stringify(r2.usage))
check('turn2: cache_read summed over steps', r2.usage?.cache_read === 12, JSON.stringify(r2.usage))
check('turn2: output summed over steps', r2.usage?.output === 5, JSON.stringify(r2.usage))
check('turn2: steps = 2', r2.usage?.steps === 2, JSON.stringify(r2.usage))
check('turn2: total falls back to provided only', r2.usage?.total === 30, JSON.stringify(r2.usage))
check('turn2: not cumulative with turn1', r2.usage?.input === 30 && r1.usage?.input === 741)
// (30*2 + 12*0.04 + 5*8) / 1e6 = 0.00010048 -> 0.0001
check('turn2: cost_cny computed', r2.cost_cny === 0.0001, String(r2.cost_cny))

// --- negative: missing pricing file -> no cost_cny, record still written ----
const dirB = join(root, 'no-pricing', '.ppa', 'receipts')
const h2 = makeHarness(dirB)
apply(h2.ctx, { receiptsDir: dirB, pricingFile: join(root, 'no-such-pricing.json') })
h2.emit('request/header', { header: { tools: [], config: { provider: 'deepseek', model: 'deepseek-flash' } } })
h2.emit('assistant/message', { turn: 1, step: 1, message: {}, usage: { inputTokens: 100, outputTokens: 10 } })
h2.emit('turn/end', { turn: 1 })
const l2 = JSON.parse(readFileSync(join(dirB, 'outbound-ledger.jsonl'), 'utf8').trim())
check('no pricing: record still written', l2.session_id === 'session-test')
check('no pricing: cost_cny omitted', !('cost_cny' in l2), JSON.stringify(l2))
check('no pricing: usage still recorded', l2.usage?.input === 100 && l2.usage?.output === 10)

// --- negative: unknown model -> no cost_cny -------------------------------
const dirC = join(root, 'unknown-model', '.ppa', 'receipts')
const h3 = makeHarness(dirC)
apply(h3.ctx, { receiptsDir: dirC, pricingFile })
h3.emit('request/header', { header: { tools: [], config: { provider: 'deepseek', model: 'some-other-model' } } })
h3.emit('assistant/message', { turn: 1, step: 1, message: {}, usage: { inputTokens: 5, outputTokens: 1 } })
h3.emit('turn/end', { turn: 1 })
const l3 = JSON.parse(readFileSync(join(dirC, 'outbound-ledger.jsonl'), 'utf8').trim())
check('unknown model: cost_cny omitted', !('cost_cny' in l3), JSON.stringify(l3))
check('unknown model: usage recorded', l3.usage?.input === 5)

// --- negative: broken pricing JSON -> fail-open -----------------------------
const dirD = join(root, 'broken-pricing', '.ppa', 'receipts')
const h4 = makeHarness(dirD)
const brokenPricing = join(root, 'broken-pricing.json')
writeFileSync(brokenPricing, '{not json')
apply(h4.ctx, { receiptsDir: dirD, pricingFile: brokenPricing })
h4.emit('request/header', { header: { tools: [], config: { provider: 'deepseek', model: 'deepseek-flash' } } })
h4.emit('assistant/message', { turn: 1, step: 1, message: {}, usage: { inputTokens: 1, outputTokens: 1 } })
h4.emit('turn/end', { turn: 1 })
const l4 = JSON.parse(readFileSync(join(dirD, 'outbound-ledger.jsonl'), 'utf8').trim())
check('broken pricing: fail-open, no cost_cny', !('cost_cny' in l4) && l4.usage?.input === 1)

console.log(`\n${failures.length === 0 ? 'ALL PASS' : `FAILURES: ${failures.length}`}`)
if (failures.length > 0) process.exit(1)
