// Unit harness for ppa-pool (R3 candidate pool: propose / list / decide + adoption channel).
//   positive side: propose → list → 采纳 lands in the core slot + git commit; 驳回/过期 state moves
//   negative side: validation errors, double-decide rejected, git failure rolls back and fails closed

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DECIDED,
  SLOT_ENUM,
  STATUSES,
  apply,
  inject,
  localIso,
  name as pluginName,
  nextId,
  parsePool,
  poolFile,
  targetPath,
} from '../pool.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

async function mustThrow(label, fn, pattern) {
  try {
    await fn()
    check(label, false, 'did not throw')
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    check(label, pattern === undefined || pattern.test(msg), msg)
  }
}

const root = mkdtempSync(join(tmpdir(), 'ppa-pool-'))
const home = join(root, 'dsh-home')
const ws = join(root, 'ws')
const wsNoGit = join(root, 'ws-nogit')
mkdirSync(join(home, 'core'), { recursive: true })
mkdirSync(join(ws, '.dsh', 'core'), { recursive: true })
mkdirSync(join(wsNoGit, '.dsh', 'core'), { recursive: true })
writeFileSync(join(home, 'core', 'persona.md'), '# persona\n\n- 旧条目\n')
writeFileSync(join(ws, '.dsh', 'core', 'memory.md'), '# Memory（当前工作区）\n\n- 已有数据：\n')
writeFileSync(join(ws, 'AGENTS.md'), '# 执行权限与工具边界\n')
writeFileSync(join(wsNoGit, '.dsh', 'core', 'memory.md'), '# Memory\n\n- 原始\n')
process.env.DSH_HOME = home
process.env.PPA_POOL_FILE = join(root, 'pool', 'pool.jsonl')

for (const dir of [ws]) {
  execFileSync('git', ['-C', dir, 'init', '-q'])
  execFileSync('git', ['-C', dir, 'add', '-A'])
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'seed'])
}

check('plugin name', pluginName === 'ppa-pool', pluginName)
check('inject declares tools', Array.isArray(inject) && inject.join(',') === 'tools', JSON.stringify(inject))
check('four statuses', STATUSES.join(',') === '提议,采纳,驳回,过期', STATUSES.join(','))
check('decided set has three', DECIDED.size === 3 && DECIDED.has('采纳') && DECIDED.has('驳回') && DECIDED.has('过期'))
check('slot enum is five', SLOT_ENUM.join(',') === 'persona,user,prefs,memory,agents', SLOT_ENUM.join(','))

// --- pure helpers ------------------------------------------------------------
check('localIso carries numeric offset', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(localIso()), localIso())
check('nextId starts at 001', nextId([], new Date(2026, 11, 17)) === 'PP-20261217-001', nextId([], new Date(2026, 11, 17)))
check('nextId continues the day max', nextId([{ id: 'PP-20261217-001' }, { id: 'PP-20261217-007' }], new Date(2026, 11, 17)) === 'PP-20261217-008')
check('nextId ignores other days', nextId([{ id: 'PP-20261216-009' }], new Date(2026, 11, 17)) === 'PP-20261217-001')
check('parsePool skips malformed lines', parsePool('{"id":"a"}\nnot json\n{"id":"b"}\n').length === 2)
check('targetPath: persona → dsh home core', targetPath({ target: 'persona' }) === join(home, 'core', 'persona.md'), String(targetPath({ target: 'persona' })))
check('targetPath: memory needs workspace', targetPath({ target: 'memory' }) === undefined && targetPath({ target: 'memory', workspace: ws }) === join(ws, '.dsh', 'core', 'memory.md'))
check('targetPath: unknown target → undefined', targetPath({ target: 'nope' }) === undefined)

// --- apply(): registers three tools + the ask gate ---------------------------
const tools = {}
const handlers = {}
const ctx = {
  tools: { register: (def) => { tools[def.name] = def } },
  on: (event, fn, opts) => { (handlers[event] ??= []).push({ fn, opts }) },
}
apply(ctx)
check('registers propose/list/decide/candidates', Object.keys(tools).sort().join(',') === 'ppa_pool_candidates,ppa_pool_decide,ppa_pool_list,ppa_pool_propose', Object.keys(tools).join(','))
check('registers tools/pre-execute ask gate with prepend',
  (handlers['tools/pre-execute'] ?? []).length === 1 && handlers['tools/pre-execute'][0].opts?.prepend === true)

const pre = handlers['tools/pre-execute'][0].fn
const nextAllow = async () => ({ kind: 'allow' })
const askDecide = await pre({ name: 'ppa_pool_decide', arguments: { id: 'PP-20261217-001', status: '采纳', resolution: 'r' } }, nextAllow)
check('ppa_pool_decide → ask', askDecide?.kind === 'ask', JSON.stringify(askDecide))
check('ask reason carries id/status', String(askDecide?.reason).includes('PP-20261217-001') && String(askDecide?.reason).includes('采纳'), String(askDecide?.reason))
const passOthers = await pre({ name: 'ppa_pool_propose', arguments: {} }, nextAllow)
check('ppa_pool_propose is not gated', passOthers?.kind === 'allow')
const passOthers2 = await pre({ name: 'read', arguments: {} }, nextAllow)
check('other tools pass through', passOthers2?.kind === 'allow')

// --- propose ----------------------------------------------------------------
const propose = tools.ppa_pool_propose.execute
const base = { kind: '交互偏好', text: '回答先给结论再给依据', evidence: 'session-x 用户反馈', impact: '所有回复顺序', target: 'memory', workspace: ws }
await mustThrow('propose rejects missing evidence', () => propose({ ...base, evidence: ' ' }), /evidence is required/)
await mustThrow('propose rejects bad target', () => propose({ ...base, target: 'nope' }), /target must be one of/)
await mustThrow('propose rejects memory without workspace', () => propose({ ...base, workspace: undefined }), /workspace is required/)

const r1 = await propose(base)
check('propose returns 提议 id', /^PP-\d{8}-001$/.test(r1.id) && r1.status === '提议', JSON.stringify(r1))
const r2 = await propose({ ...base, kind: '上下文成本', text: '第二条候选', target: 'persona' })
check('second propose increments id', r2.id.endsWith('-002') && r2.status === '提议', r2.id)
check('pool file exists at PPA_POOL_FILE', existsSync(poolFile()) && poolFile().endsWith('pool.jsonl'))
const raw = readFileSync(poolFile(), 'utf8')
check('pool file has two lines', raw.trim().split('\n').length === 2)
const firstEntry = JSON.parse(raw.split('\n')[0])
check('entry schema: status/kind/text/evidence/impact/createdAt',
  firstEntry.status === '提议' && firstEntry.kind === '交互偏好' && firstEntry.impact === '所有回复顺序' && /^\d{4}-\d{2}-\d{2}T/.test(firstEntry.createdAt),
  JSON.stringify(firstEntry))

// --- list -------------------------------------------------------------------
const list = tools.ppa_pool_list.execute
const lAll = await list({})
check('list all → 2 items', lAll.total === 2 && lAll.items.length === 2, JSON.stringify(lAll.total))
const lPending = await list({ status: '提议' })
check('list by 提议 → 2', lPending.total === 2)
const lAdopted = await list({ status: '采纳' })
check('list by 采纳 → 0', lAdopted.total === 0)

// --- decide: 驳回 ------------------------------------------------------------
const decide = tools.ppa_pool_decide.execute
await mustThrow('decide rejects unknown id', () => decide({ id: 'PP-20990101-001', status: '驳回', resolution: 'x' }), /not found/)
await mustThrow('decide rejects 提议 as a decision', () => decide({ id: r2.id, status: '提议', resolution: 'x' }), /status must be/)
await mustThrow('decide requires resolution', () => decide({ id: r2.id, status: '驳回', resolution: '  ' }), /resolution is required/)
const dReject = await decide({ id: r2.id, status: '驳回', resolution: '与现有 prefs 重复' })
check('驳回 sets status', dReject.status === '驳回', JSON.stringify(dReject))
const e2 = parsePool(readFileSync(poolFile(), 'utf8')).find((e) => e.id === r2.id)
check('驳回 entry has decidedAt/resolution/decidedBy', !!e2.decidedAt && e2.resolution === '与现有 prefs 重复' && e2.decidedBy === 'user', JSON.stringify(e2))
await mustThrow('double decide is rejected', () => decide({ id: r2.id, status: '过期', resolution: 'x' }), /already 驳回/)

// --- decide: 过期 on a third entry -------------------------------------------
const r3 = await propose({ ...base, text: '第三条候选', target: 'prefs' })
const dExpire = await decide({ id: r3.id, status: '过期', resolution: '内容过时' })
check('过期 sets status', dExpire.status === '过期', JSON.stringify(dExpire))
check('three states now present in pool', new Set(parsePool(readFileSync(poolFile(), 'utf8')).map((e) => e.status)).size === 3)

// --- decide: 采纳 (memory) → append + git commit ----------------------------
const before = readFileSync(join(ws, '.dsh', 'core', 'memory.md'), 'utf8')
const dAdopt = await decide({ id: r1.id, status: '采纳', resolution: '用户 12-17 裁：采纳' })
check('采纳 returns appliedPath + appliedCommit', dAdopt.status === '采纳' && !!dAdopt.appliedCommit && dAdopt.appliedPath.endsWith('memory.md'), JSON.stringify(dAdopt))
const after = readFileSync(join(ws, '.dsh', 'core', 'memory.md'), 'utf8')
check('核心槽 appended the candidate text (+ source id)', after.includes('回答先给结论再给依据（来源 ' + r1.id + '）'), after.slice(-200))
check('现有内容未丢（只在尾部追加）', after.startsWith(before.replace(/\s*$/, '')))
const adopted = parsePool(readFileSync(poolFile(), 'utf8')).find((e) => e.id === r1.id)
check('adopted entry records appliedPath/appliedCommit', adopted.status === '采纳' && adopted.appliedCommit === dAdopt.appliedCommit && adopted.resolution === '用户 12-17 裁：采纳', JSON.stringify(adopted))
const logOut = execFileSync('git', ['-C', ws, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' }).trim()
check('git commit message names the pool id', logOut.includes(r1.id), logOut)
await mustThrow('adopted entry cannot be decided again', () => decide({ id: r1.id, status: '驳回', resolution: 'x' }), /already 采纳/)

// --- decide: 采纳 (agents slot) → writes AGENTS.md --------------------------
const r4 = await propose({ ...base, kind: '边界', text: '给用户看图片要注明来源', target: 'agents', workspace: ws })
const dAgents = await decide({ id: r4.id, status: '采纳', resolution: '采纳' })
check('agents adoption lands in AGENTS.md', readFileSync(join(ws, 'AGENTS.md'), 'utf8').includes('给用户看图片要注明来源（来源 ' + r4.id + '）') && !!dAgents.appliedCommit)

// --- fail-closed: git commit failure rolls the core file back ---------------
const r5 = await propose({ ...base, text: '无 git 工作区的候选', target: 'memory', workspace: wsNoGit })
const memNoGit = join(wsNoGit, '.dsh', 'core', 'memory.md')
const beforeNoGit = readFileSync(memNoGit, 'utf8')
await mustThrow('adopt in a non-git workspace fails closed', () => decide({ id: r5.id, status: '采纳', resolution: 'r' }), /adopt failed \(git commit\)/)
check('core file rolled back unchanged', readFileSync(memNoGit, 'utf8') === beforeNoGit)
check('entry stays 提议 after failed adoption', parsePool(readFileSync(poolFile(), 'utf8')).find((e) => e.id === r5.id).status === '提议')

rmSync(root, { recursive: true, force: true })
console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILURES: ${failures.length} :: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
