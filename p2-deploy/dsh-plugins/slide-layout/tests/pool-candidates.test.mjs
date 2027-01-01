// Unit harness for ppa_pool_candidates (U2 乙, 2026-12-18: read-only candidate scanner).
//   positive side: scans manifest.jsonl + outbound-ledger.jsonl, emits drafts for rules over threshold
//   negative side: below-threshold data -> no drafts; missing manifest/ledger -> notes, no throw;
//                  never writes the pool file (read-only contract)

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  apply,
  buildCandidateDrafts,
  poolFile,
  summarizeLedger,
  SCAN_RULES,
} from '../pool.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'ppa-pool-cand-'))
process.env.PPA_POOL_FILE = join(root, 'pool', 'pool.jsonl')
process.env.DSH_HOME = join(root, 'dsh-home')

const tools = {}
const ctx = { tools: { register: (d) => { tools[d.name] = d } }, on: () => {} }
apply(ctx)
const tool = tools.ppa_pool_candidates
check('ppa_pool_candidates registered', Boolean(tool && tool.name === 'ppa_pool_candidates' && typeof tool.execute === 'function'))
check('contract: parameters required workspace', tool.parameters.required.join(',') === 'workspace')
check('contract: output schema + render', Boolean(tool.output?.schema) && typeof tool.output?.render === 'function')

// --- pure helpers ------------------------------------------------------------
check('SCAN_RULES exported', SCAN_RULES.toolFaceShareMin === 0.25 && SCAN_RULES.cacheHitMin === 0.5)
const sum = summarizeLedger([
  { session_id: 's1', tools_bytes: 40, request_total_bytes: 100, usage: { input: 10, cache_read: 10, output: 5, steps: 1 }, cost_cny: 0.01 },
  { session_id: 's2', tools_bytes: 40, request_total_bytes: 100, usage: { input: 10, cache_read: 0, output: 5, steps: 1 } },
  { session_id: 's2', tools_bytes: 40, request_total_bytes: 100 },
])
check('summarize: turns count', sum.turns === 3, JSON.stringify(sum))
check('summarize: sessions distinct', sum.sessions === 2)
check('summarize: noUsageTurns', sum.noUsageTurns === 1, JSON.stringify(sum))
check('summarize: cacheHitRate weighted', sum.cacheHitRate === 0.25, JSON.stringify(sum)) // 10 / (20+10+10)=0.25
check('summarize: cost sum + rows', sum.costCny === 0.01 && sum.costRows === 1)
check('summarize: toolFaceShare avg', sum.toolFaceShare === 0.4, JSON.stringify(sum))

const drafts = buildCandidateDrafts(sum)
check('drafts: tool-face rule fires', drafts.some((d) => d.rule === 'tool-face-share'))
check('drafts: cache-low rule fires', drafts.some((d) => d.rule === 'cache-hit-low'))
check('drafts: usage-missing rule fires', drafts.some((d) => d.rule === 'usage-missing'))
check('drafts: each has kind/text/evidence/impact/target',
  drafts.every((d) => ['kind', 'text', 'evidence', 'impact', 'target'].every((k) => typeof d[k] === 'string' && d[k].length > 0)))

const healthy = summarizeLedger([
  { session_id: 's1', tools_bytes: 5, request_total_bytes: 100, usage: { input: 10, cache_read: 900, output: 10, steps: 1 }, cost_cny: 0.01 },
])
check('healthy data → zero drafts', buildCandidateDrafts(healthy).length === 0, JSON.stringify(buildCandidateDrafts(healthy)))

// --- tool execute on a real temp workspace -----------------------------------
const ws = join(root, 'ws')
mkdirSync(join(ws, '.dsh'), { recursive: true })
writeFileSync(join(ws, '.dsh', 'manifest.jsonl'), [
  { source: 'session-log', path: join(ws, 's.jsonl.zstd'), mtime: '2026-12-18T00:00:00Z', bytes: 10, sha256: 'aa' },
  { source: 'outbound-ledger', path: join(ws, '.ppa', 'receipts', 'outbound-ledger.jsonl'), mtime: '2026-12-18T00:00:00Z', bytes: 20, sha256: 'bb' },
].map((e) => JSON.stringify(e)).join('\n') + '\n')
mkdirSync(join(ws, '.ppa', 'receipts'), { recursive: true })
writeFileSync(join(ws, '.ppa', 'receipts', 'outbound-ledger.jsonl'), [
  { ts: 't1', session_id: 's1', tool_count: 4, tools_bytes: 400, request_total_bytes: 1000, usage: { input: 100, cache_read: 700, cache_write: 0, output: 100, steps: 1 }, cost_cny: 0.002 },
  { ts: 't2', session_id: 's1', tool_count: 4, tools_bytes: 400, request_total_bytes: 1000, usage: { input: 100, cache_read: 700, cache_write: 0, output: 100, steps: 1 }, cost_cny: 0.002 },
].map((r) => JSON.stringify(r)).join('\n') + '\n')

const out = await tool.execute({ workspace: ws })
check('execute: scanned counts', out.scanned.manifest_entries === 2 && out.scanned.ledger_rows === 2, JSON.stringify(out.scanned))
check('execute: ledger resolved from manifest', out.scanned.ledger === join(ws, '.ppa', 'receipts', 'outbound-ledger.jsonl'), out.scanned.ledger)
check('execute: summary turns/sessions', out.summary.turns === 2 && out.summary.sessions === 1)
check('execute: tool-face draft fired (0.4 ≥ 0.25)', out.drafts.some((d) => d.rule === 'tool-face-share'), JSON.stringify(out.drafts.map((d) => d.rule)))
check('execute: no usage-missing draft', !out.drafts.some((d) => d.rule === 'usage-missing'))
check('execute: no notes', out.notes.length === 0, JSON.stringify(out.notes))
check('execute: render is text', tool.output.render({}, out)[0].type === 'text')

const empty = await tool.execute({ workspace: join(root, 'no-such-ws') })
check('empty ws: no drafts, notes explain', empty.drafts.length === 0 && empty.notes.length === 2, JSON.stringify(empty.notes))

// --- read-only contract: pool file untouched --------------------------------
check('pool file never created by scan', (() => {
  try { readFileSync(poolFile()); return false } catch { return true }
})())

// --- missing workspace arg throws -------------------------------------------
let threw = false
try { await tool.execute({}) } catch { threw = true }
check('execute without workspace throws', threw)

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILURES: ${failures.length} :: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
