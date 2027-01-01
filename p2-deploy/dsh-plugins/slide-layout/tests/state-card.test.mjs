// Unit harness for ppa-state-card (U4 结构件 · 状态卡最小件, 2026-12-18).
//   positive: write → read → validate PASS; section text includes the card
//   negative: missing card → validate FAIL + section ''; bad content rejected; unknown action throws

import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MAX_CARD_CHARS,
  SECTION_NAME,
  apply,
  cardPath,
  renderStateSection,
  validateCardText,
} from '../state-card.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

const GOOD = `# STATE — 长任务状态卡

最后核对：2026-12-18 12:50

## 1 目标

把 3 件事做完。

## 2 验收尺

| 段 | 判据 |
|:--|:--|
| P1 | 文件存在 |

## 3 已完成

- P1 写卡（\`active/STATE.md\`） ✅

## 4 未做动作

- P2 未做

## 5 下一步

P2 开跑。
`

// --- pure validator ----------------------------------------------------------
const v = validateCardText(GOOD)
check('good card passes', v.pass === true, JSON.stringify(v.checks.filter((c) => !c.ok)))
check('checks count = 8 (non-empty + 5 sections + header + size)', v.checks.length === 8, v.checks.length)

const noUnfinished = GOOD.replace('## 4 未做动作', '## 4 其他')
const v2 = validateCardText(noUnfinished)
check('missing 未做动作 section fails', v2.pass === false && v2.checks.some((c) => c.name === 'section:未做动作' && !c.ok))

const noTs = GOOD.replace('最后核对：2026-12-18 12:50', '')
check('missing 最后核对 fails', validateCardText(noTs).pass === false)

const tooBig = `${GOOD}\n${'x'.repeat(MAX_CARD_CHARS)}`
check('oversize card fails', validateCardText(tooBig).checks.some((c) => c.name === 'size<=max' && !c.ok))

check('empty text fails', validateCardText('').pass === false)

// --- section render ----------------------------------------------------------
const ws = mkdtempSync(join(tmpdir(), 'ppa-state-card-'))
check('section empty when card missing', renderStateSection({ cwd: ws }) === '')
check('section empty without cwd', renderStateSection({}) === '')

// --- tool wiring -------------------------------------------------------------
const tools = {}
const sections = []
const ctx = {
  tools: { register: (d) => { tools[d.name] = d } },
  systemPrompt: { getSectionOrder: () => 0, section: (def) => { sections.push(def); return () => {} } },
  effect: (fn) => fn(),
  workingDirectory: { get: () => ws },
}
apply(ctx)
const tool = tools.ppa_state_card
check('ppa_state_card registered', Boolean(tool && typeof tool.execute === 'function'))
check('section registered', sections.length === 1 && sections[0].name === SECTION_NAME && sections[0].interpolate === false)
check('tool contract', tool.parameters.required.join(',') === 'workspace,action' && Boolean(tool.output?.schema))

// --- execute -----------------------------------------------------------------
const w = await tool.execute({ workspace: ws, action: 'write', content: GOOD })
check('write returns ok', w.state === 'ok' && w.chars === GOOD.length, JSON.stringify({ state: w.state, chars: w.chars }))
check('card file created at <ws>/.dsh/STATE.md', existsSync(cardPath(ws)))
const r = await tool.execute({ workspace: ws, action: 'read' })
check('read returns text', r.state === 'ok' && r.text === GOOD)
const val = await tool.execute({ workspace: ws, action: 'validate' })
check('validate PASS on good card', val.pass === true, JSON.stringify(val.checks?.filter((c) => !c.ok)))

const ws2 = mkdtempSync(join(tmpdir(), 'ppa-state-card-empty-'))
const val2 = await tool.execute({ workspace: ws2, action: 'validate' })
check('validate FAIL when card missing', val2.pass === false && val2.checks[0].name === 'exists')
const r2 = await tool.execute({ workspace: ws2, action: 'read' })
check('read missing → state=missing', r2.state === 'missing' && r2.chars === 0)

let threw = false
try { await tool.execute({ workspace: ws, action: 'write', content: '  ' }) } catch { threw = true }
check('write with blank content throws', threw)
threw = false
try { await tool.execute({ workspace: ws, action: 'bogus' }) } catch { threw = true }
check('unknown action throws', threw)

// section text contains the card once written
const def = sections[0]
const text = def.text({ agent: { session: { header: { cwd: ws } } } })
check('section text includes card header', text.includes('最后核对：2026-12-18 12:50') && text.includes('[PPA state card]'), text.slice(0, 120))

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILURES: ${failures.length} :: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
