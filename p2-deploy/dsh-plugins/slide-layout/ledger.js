/**
 * PPA outbound ledger (stage B / S3-5, option "A": observation only).
 *
 * Writes ONE receipt line per model request, describing what that request was
 * composed of: the tool schema the host attaches, plus the cumulative size of
 * every message the session keeps visible to the model (user / system /
 * assistant / tool result / tool call). Messages are re-sent on each request,
 * so cumulative size -- not the per-turn delta -- is the honest number for
 * "how much left the machine".
 *
 * What it does NOT do: it never blocks, rewrites or delays a request. The
 * official llm README states that loop-built requests arrive deeply frozen and
 * neither extensions nor adapters may rewrite them, so a gate at the request
 * boundary is not available; this ledger is the accounting half only.
 *
 * Mounted as a second row of the `@ppa/slide-layout` bundle:
 *   name: '@ppa/slide-layout/ledger'
 *
 * Config (all optional), resolved in this order:
 *   settings.receiptsDir   directory for outbound-ledger.jsonl
 *   PPA_RECEIPTS_DIR       environment override (same purpose, for runs that
 *                          cannot pass config)
 *   <cwd>/.ppa/receipts    default when neither is set
 *   includeCallArgs  count tool call arguments too (default true)
 */

import { mkdirSync, appendFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const name = 'ppa-outbound-ledger'
export const inject = []

/**
 * P3 (2026-12-18): token 三分量 + 费用进账本（横切层「计量」缺口）。
 *
 * Source of the numbers: the session event `assistant/message` carries
 * `data.usage` = TokenUsage (packages/core/agent-loop/src/agent.ts:586;
 * mapped from the provider stream in packages/llm/llm-pi-ai/src/stream.ts:24-32).
 * `inputTokens` is the non-cached input; `cacheReadTokens` / `cacheWriteTokens`
 * are separate optional fields; a turn may have several steps, so usage is
 * accumulated per turn and reported once on `turn/end`.
 *
 * Pricing table (人维护, fail-open): a JSON file, resolved in this order:
 *   settings.pricingFile   config key
 *   PPA_PRICING_FILE       environment override
 *   <receiptsDir>/../pricing.json   default (i.e. <cwd>/.ppa/pricing.json)
 * Shape: { "currency": "CNY", "models": { "<model-id>": { "cache_hit": n,
 * "cache_miss": n, "output": n } } } — CNY per 1M tokens. A missing or broken
 * table never blocks the receipt: `cost_cny` is simply omitted.
 */

/**
 * Time this plugin instance loaded. Receipts carry it so the report can tell
 * where the counters restarted: the ledger only sees events from this moment
 * on, so a resumed session's earlier history is not in the running total.
 */
const EPOCH = new Date().toISOString()

const CATEGORIES = ['user', 'system', 'assistant', 'toolResult', 'toolCall']

function bytesOf(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8')
  } catch {
    return 0
  }
}

function freshState() {
  const cumulative = {}
  for (const key of CATEGORIES) cumulative[key] = 0
  return {
    turn: 0,
    step: 0,
    cumulative,
    toolCalls: 0,
    usage: { input: 0, cache_read: 0, cache_write: 0, output: 0, total: 0, steps: 0 },
  }
}

/** Read the human-maintained pricing table; null when absent or unreadable (fail-open). */
function readPricing(file) {
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    const models = doc?.models
    if (models === null || typeof models !== 'object') return null
    return { currency: typeof doc.currency === 'string' ? doc.currency : 'CNY', models }
  } catch {
    return null
  }
}

/** CNY cost of one turn's usage; null when the table has no usable row for the model. */
function costOf(pricing, model, usage) {
  if (pricing === null || typeof model !== 'string') return null
  const row = pricing.models[model]
  if (row === null || typeof row !== 'object') return null
  const rate = (key) => (typeof row[key] === 'number' && Number.isFinite(row[key]) ? row[key] : null)
  const hit = rate('cache_hit')
  const miss = rate('cache_miss')
  const out = rate('output')
  if (hit === null || miss === null || out === null) return null
  const write = rate('cache_write') ?? miss
  const cny = (usage.cache_read * hit + usage.input * miss + usage.cache_write * write + usage.output * out) / 1e6
  return Math.round(cny * 1e6) / 1e6
}

function sumCumulative(cumulative) {
  return CATEGORIES.reduce((sum, key) => sum + cumulative[key], 0)
}

export function apply(ctx, config) {
  const settings = config ?? {}
  const envDir = process.env.PPA_RECEIPTS_DIR?.trim()
  const receiptsDir = resolve(
    settings.receiptsDir ?? (envDir !== undefined && envDir !== '' ? envDir : undefined) ?? join(process.cwd(), '.ppa', 'receipts'),
  )
  const envPricing = process.env.PPA_PRICING_FILE?.trim()
  const pricingFile = resolve(
    settings.pricingFile ?? (envPricing !== undefined && envPricing !== '' ? envPricing : undefined) ?? join(receiptsDir, '..', 'pricing.json'),
  )
  const includeCallArgs = settings.includeCallArgs !== false

  try {
    mkdirSync(receiptsDir, { recursive: true })
  } catch (error) {
    // Fail open: a ledger that cannot create its directory must not take the
    // host down. The error is loud in the host log instead.
    ctx.logger?.warn?.(`ppa-outbound-ledger: cannot create ${receiptsDir}: ${String(error)}`)
    return
  }

  const file = join(receiptsDir, 'outbound-ledger.jsonl')
  const perSession = new Map()

  const stateOf = (sessionId) => {
    let state = perSession.get(sessionId)
    if (state === undefined) {
      state = freshState()
      perSession.set(sessionId, state)
    }
    return state
  }

  ctx.on('session/disposed', (session) => {
    perSession.delete(session?.id)
  })

  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id ?? 'unknown'
    const state = stateOf(sessionId)
    const data = event?.data

    switch (event?.type) {
      case 'user/message':
        state.cumulative.user += bytesOf(data)
        break
      case 'system/message':
        state.cumulative.system += bytesOf(data)
        break
      case 'assistant/message':
        state.cumulative.assistant += bytesOf(data)
        if (typeof data?.turn === 'number') state.turn = data.turn
        if (typeof data?.step === 'number') state.step = data.step
        if (data?.usage !== undefined && data.usage !== null) {
          const u = data.usage
          state.usage.input += typeof u.inputTokens === 'number' ? u.inputTokens : 0
          state.usage.cache_read += typeof u.cacheReadTokens === 'number' ? u.cacheReadTokens : 0
          state.usage.cache_write += typeof u.cacheWriteTokens === 'number' ? u.cacheWriteTokens : 0
          state.usage.output += typeof u.outputTokens === 'number' ? u.outputTokens : 0
          state.usage.total += typeof u.totalTokens === 'number' ? u.totalTokens : 0
          state.usage.steps += 1
        }
        break
      case 'tool/result':
        state.cumulative.toolResult += bytesOf(data)
        break
      case 'tool/call':
        state.toolCalls += 1
        if (includeCallArgs) state.cumulative.toolCall += bytesOf(data)
        break
      case 'request/header': {
        // `data.header` carries the request configuration: provider/model plus
        // the whole tool schema the host attaches to every request. The header
        // is emitted once per turn (not once per step), so it is remembered and
        // reported together with the turn's final history size.
        const header = data?.header ?? {}
        const tools = Array.isArray(header.tools) ? header.tools : []
        state.tools = { count: tools.length, bytes: bytesOf(tools) }
        state.provider = header.config?.provider ?? state.provider ?? null
        state.model = header.config?.model ?? state.model ?? null
        break
      }
      case 'turn/end': {
        const history = sumCumulative(state.cumulative)
        const u = state.usage
        const cacheBase = u.input + u.cache_read + u.cache_write + u.output
        const usageRow = {
          input: u.input,
          cache_read: u.cache_read,
          cache_write: u.cache_write,
          output: u.output,
          total: u.total,
          steps: u.steps,
          cache_hit_rate: cacheBase > 0 ? Math.round((u.cache_read / cacheBase) * 1e4) / 1e4 : null,
        }
        const record = {
          ts: new Date().toISOString(),
          epoch: EPOCH,
          session_id: sessionId,
          turn: typeof data?.turn === 'number' ? data.turn : state.turn,
          provider: state.provider ?? null,
          model: state.model ?? null,
          tool_count: state.tools?.count ?? 0,
          tools_bytes: state.tools?.bytes ?? 0,
          history_bytes: { ...state.cumulative },
          history_total_bytes: history,
          request_total_bytes: (state.tools?.bytes ?? 0) + history,
          tool_calls: state.toolCalls,
          usage: usageRow,
        }
        const cny = costOf(readPricing(pricingFile), state.model, u)
        if (cny !== null) record.cost_cny = cny
        try {
          appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
        } catch (error) {
          ctx.logger?.warn?.(`ppa-outbound-ledger: append failed: ${String(error)}`)
        }
        state.usage = { input: 0, cache_read: 0, cache_write: 0, output: 0, total: 0, steps: 0 }
        break
      }
      default:
        break
    }
  })
}
