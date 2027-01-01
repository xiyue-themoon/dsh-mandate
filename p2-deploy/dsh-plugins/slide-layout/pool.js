// ppa-pool — R3 备选池：候选生成 + 状态机 + 采纳通道（阶段 4 实现，2026-12-17）
//
// 规则（v3 表 A · R3 + M2 备选池协议）：
//   · 候选只能进池（提议 + 依据 + 影响面），未裁不生效；池文件 = <DSH_HOME>/ppa/pool/pool.jsonl
//   · 状态机：提议 → 采纳 | 驳回 | 过期（已裁决条目不再改）
//   · **采纳只能由人做**：pp_pool_decide 走官方 tools/pre-execute 的 `ask`（user-approval
//     seam → UI 授权卡），人点授权 = 人裁的实据；拒绝/取消 = 不改状态
//   · 采纳落地：text 追加进 target 核心槽（persona|user|prefs → <DSH_HOME>/core/*.md；
//     memory → <ws>/.dsh/core/memory.md；agents → <ws>/AGENTS.md）+ 该文件所在 git 仓
//     commit 一版 + commit 写回条目（appliedCommit）。commit 失败则回滚文件、状态不变
//     （授权类动作 fail-closed）
//   · 骨架内没有「读到经验就自动改行为」的路径：只有 propose（写池）与 decide（人裁）
//
// 三个工具：ppa_pool_propose / ppa_pool_list / ppa_pool_decide
// 池文件路径可用 PPA_POOL_FILE 覆盖（测试用）。

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const name = 'ppa-pool'
export const inject = ['tools']

export const STATUSES = ['提议', '采纳', '驳回', '过期']
export const DECIDED = new Set(['采纳', '驳回', '过期'])
export const SLOT_FILES = { persona: 'persona.md', user: 'user.md', prefs: 'prefs.md' }
export const SLOT_ENUM = ['persona', 'user', 'prefs', 'memory', 'agents']

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function poolFile() {
  return process.env.PPA_POOL_FILE || join(dshHome(), 'ppa', 'pool', 'pool.jsonl')
}

/** Local ISO-8601 timestamp with numeric offset (matches the existing pool entries). */
export function localIso(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    + `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
}

/** Parse pool.jsonl (skip malformed lines; keep raw order). */
export function parsePool(text) {
  const entries = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const v = JSON.parse(trimmed)
      if (v && typeof v === 'object' && typeof v.id === 'string') entries.push(v)
    } catch {
      /* malformed line — skip, never fail the whole pool on one bad row */
    }
  }
  return entries
}

/** Next id for one day: PP-YYYYMMDD-NNN (max existing suffix + 1). */
export function nextId(entries, d = new Date()) {
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  let max = 0
  for (const e of entries) {
    const m = /^PP-(\d{8})-(\d+)$/.exec(e.id)
    if (m && m[1] === day) max = Math.max(max, Number(m[2]))
  }
  return `PP-${day}-${String(max + 1).padStart(3, '0')}`
}

export function loadPool() {
  const file = poolFile()
  if (!existsSync(file)) return { file, entries: [] }
  return { file, entries: parsePool(readFileSync(file, 'utf8')) }
}

export function savePool(entries) {
  const file = poolFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''), 'utf8')
  return file
}

/** Resolve the core slot file an adopted entry lands in. */
export function targetPath(entry) {
  const target = String(entry.target || '')
  if (SLOT_FILES[target]) return join(dshHome(), 'core', SLOT_FILES[target])
  if (target === 'memory' || target === 'agents') {
    const ws = String(entry.workspace || '').trim()
    if (!ws) return undefined
    return target === 'memory' ? join(ws, '.dsh', 'core', 'memory.md') : join(ws, 'AGENTS.md')
  }
  return undefined
}

/** Run git in the repo that owns `file`; returns the short head after a successful commit. */
export function gitCommitFile(file, message) {
  const repo = execFileSync('git', ['-C', dirname(file), 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  execFileSync('git', ['-C', repo, 'add', '--', file], { encoding: 'utf8' })
  execFileSync('git', ['-C', repo, 'commit', '-m', message, '--', file], { encoding: 'utf8' })
  return { repo, commit: execFileSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() }
}

const PROPOSE_TOOL = {
  name: 'ppa_pool_propose',
  description:
    'R3 备选池：把一条值得沉淀的经验写成「提议」条目（status=提议，未裁不生效）。'
    + 'Use when you notice a reusable lesson/preference worth proposing for the core files; '
    + 'the entry stays pending until a human decides (adoption writes the core file + commits).',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', description: '候选类别，如「上下文成本」「交互偏好」' },
      text: { type: 'string', description: '候选正文（采纳时原样追加进目标核心槽）' },
      evidence: { type: 'string', description: '依据：来源会话 / 读数 / 行号' },
      impact: { type: 'string', description: '影响面：采纳后哪些行为会变' },
      target: { type: 'string', enum: SLOT_ENUM, description: '采纳后落哪个核心槽' },
      workspace: { type: 'string', description: 'target 为 memory/agents 时的绝对工作区路径' },
    },
    required: ['kind', 'text', 'evidence', 'impact', 'target'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: { id: { type: 'string' }, status: { type: 'string' }, pool: { type: 'string' } },
      required: ['id', 'status', 'pool'],
    },
    render(_args, v) {
      return [{ type: 'text', text: `候选已入池：${v.id}（${v.status}）→ ${v.pool}` }]
    },
  },
  async execute(args) {
    for (const key of ['kind', 'text', 'evidence', 'impact', 'target']) {
      if (typeof args[key] !== 'string' || args[key].trim() === '') throw new Error(`${key} is required`)
    }
    if (!SLOT_ENUM.includes(args.target)) throw new Error(`target must be one of ${SLOT_ENUM.join('|')}`)
    if ((args.target === 'memory' || args.target === 'agents')
      && (!args.workspace || !String(args.workspace).trim())) {
      throw new Error('workspace is required when target is memory or agents')
    }
    const { entries } = loadPool()
    const now = new Date()
    const entry = {
      id: nextId(entries, now),
      createdAt: localIso(now),
      status: '提议',
      kind: args.kind.trim(),
      text: args.text.trim(),
      evidence: args.evidence.trim(),
      impact: args.impact.trim(),
      target: args.target,
      ...(args.workspace ? { workspace: resolve(String(args.workspace).trim()) } : {}),
    }
    entries.push(entry)
    const pool = savePool(entries)
    return { id: entry.id, status: entry.status, pool }
  },
}

const LIST_TOOL = {
  name: 'ppa_pool_list',
  description: 'R3 备选池：列出池内条目（可按状态过滤：提议 / 采纳 / 驳回 / 过期）。',
  parameters: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: STATUSES, description: '只列该状态的条目' },
    },
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        pool: { type: 'string' },
        total: { type: 'integer' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' }, status: { type: 'string' }, kind: { type: 'string' },
              text: { type: 'string' }, target: { type: 'string' },
            },
            required: ['id', 'status', 'kind', 'text'],
          },
        },
      },
      required: ['pool', 'total', 'items'],
    },
    render(_args, v) {
      const lines = [`pool: ${v.pool}`, `total: ${v.total}`]
      for (const it of v.items) lines.push(`- ${it.id} [${it.status}] (${it.kind}) → ${it.target || '-'} :: ${it.text.slice(0, 120)}`)
      return [{ type: 'text', text: lines.join('\n') }]
    },
  },
  async execute(args) {
    const { file, entries } = loadPool()
    const items = entries
      .filter((e) => !args.status || e.status === args.status)
      .map((e) => ({ id: e.id, status: e.status, kind: String(e.kind || ''), text: String(e.text || ''), target: String(e.target || '') }))
    return { pool: file, total: items.length, items }
  },
}

const DECIDE_TOOL = {
  name: 'ppa_pool_decide',
  description:
    'R3 备选池裁决（只能由人裁；调用会弹授权卡，人点授权才执行）。status=采纳 时把候选正文'
    + '追加进目标核心槽、在所属 git 仓 commit 一版并把 commit 写回条目；驳回/过期只改状态。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '池条目 id（PP-YYYYMMDD-NNN）' },
      status: { type: 'string', enum: ['采纳', '驳回', '过期'] },
      resolution: { type: 'string', description: '裁决理由 / 处置说明' },
    },
    required: ['id', 'status', 'resolution'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' }, status: { type: 'string' }, pool: { type: 'string' },
        appliedPath: { type: 'string' }, appliedCommit: { type: 'string' },
      },
      required: ['id', 'status', 'pool'],
    },
    render(_args, v) {
      const tail = v.appliedCommit ? ` · 落 ${v.appliedPath} @ ${v.appliedCommit}` : ''
      return [{ type: 'text', text: `${v.id} → ${v.status}${tail}` }]
    },
  },
  async execute(args) {
    if (!DECIDED.has(args.status)) throw new Error('status must be 采纳 / 驳回 / 过期')
    if (typeof args.resolution !== 'string' || args.resolution.trim() === '') throw new Error('resolution is required')
    const { entries } = loadPool()
    const idx = entries.findIndex((e) => e.id === args.id)
    if (idx < 0) throw new Error(`pool entry not found: ${args.id}`)
    const entry = entries[idx]
    if (entry.status !== '提议') throw new Error(`entry ${entry.id} is already ${entry.status} (not 提议)`)
    const decidedAt = localIso()
    const base = { decidedAt, resolution: args.resolution.trim(), decidedBy: 'user' }

    if (args.status !== '采纳') {
      entries[idx] = { ...entry, status: args.status, ...base }
      const pool = savePool(entries)
      return { id: entry.id, status: args.status, pool }
    }

    const file = targetPath(entry)
    if (!file) throw new Error(`entry ${entry.id} has no resolvable target (target=${entry.target || '-'}, workspace=${entry.workspace || '-'})`)
    const previous = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const addition = `- ${entry.text}（来源 ${entry.id}）\n`
    const next = `${previous.replace(/\s*$/, '')}\n\n${addition}`
    writeFileSync(file, next, 'utf8')
    let committed
    try {
      committed = gitCommitFile(file, `ppa(pool): 采纳 ${entry.id} · ${entry.kind}\n\n${entry.text}`)
    } catch (error) {
      writeFileSync(file, previous, 'utf8') // rollback: adoption fails closed
      throw new Error(`adopt failed (git commit): ${error instanceof Error ? error.message : String(error)}`)
    }
    entries[idx] = {
      ...entry,
      status: '采纳',
      ...base,
      appliedPath: file,
      appliedCommit: committed.commit,
    }
    const pool = savePool(entries)
    return { id: entry.id, status: '采纳', pool, appliedPath: file, appliedCommit: committed.commit }
  },
}

// ---- R3 候选生成（U2 乙，2026-12-18）· 只读扫描器 ----------------------------
//
// 设计表 表 B · R3 部件「候选生成」：从 R1 日志组（manifest.jsonl 索引 + 外发账本）
// 提炼候选草稿。**只读**：不写池、不改任何文件 —— 草稿要经人/agent 调
// ppa_pool_propose 才变成「提议」。规则全部确定性（同一输入 → 同一输出），每条带
// 阈值常量与读数依据；不到阈值不出草稿。

export const SCAN_RULES = {
  toolFaceShareMin: 0.25, // 平均 tools_bytes / request_total_bytes ≥ 此值 → 出草稿
  cacheHitMin: 0.5,       // 加权缓存命中率 < 此值 → 出草稿
}

/** Aggregate outbound-ledger records (pure; malformed members are skipped). */
export function summarizeLedger(records) {
  const sessions = new Set()
  let turns = 0
  let noUsageTurns = 0
  let input = 0
  let cacheRead = 0
  let cacheWrite = 0
  let output = 0
  let cost = 0
  let costRows = 0
  let toolShareSum = 0
  let toolShareN = 0
  for (const rec of records) {
    if (rec === null || typeof rec !== 'object') continue
    turns += 1
    if (typeof rec.session_id === 'string') sessions.add(rec.session_id)
    const u = rec.usage
    if (u === null || typeof u !== 'object' || !(u.steps > 0)) noUsageTurns += 1
    else {
      input += Number(u.input) || 0
      cacheRead += Number(u.cache_read) || 0
      cacheWrite += Number(u.cache_write) || 0
      output += Number(u.output) || 0
    }
    if (typeof rec.cost_cny === 'number' && Number.isFinite(rec.cost_cny)) {
      cost += rec.cost_cny
      costRows += 1
    }
    const req = Number(rec.request_total_bytes) || 0
    if (req > 0) {
      toolShareSum += (Number(rec.tools_bytes) || 0) / req
      toolShareN += 1
    }
  }
  const base = input + cacheRead + cacheWrite + output
  return {
    turns,
    sessions: sessions.size,
    noUsageTurns,
    input,
    cacheRead,
    cacheWrite,
    output,
    cacheHitRate: base > 0 ? Math.round((cacheRead / base) * 1e4) / 1e4 : null,
    costCny: costRows > 0 ? Math.round(cost * 1e6) / 1e6 : null,
    costRows,
    toolFaceShare: toolShareN > 0 ? Math.round((toolShareSum / toolShareN) * 1e4) / 1e4 : null,
  }
}

/** Turn a ledger summary into candidate drafts (pure). */
export function buildCandidateDrafts(summary) {
  const drafts = []
  if (summary.toolFaceShare !== null && summary.toolFaceShare >= SCAN_RULES.toolFaceShareMin) {
    drafts.push({
      rule: 'tool-face-share',
      kind: '上下文成本',
      text: `工具面占请求字节 ${(summary.toolFaceShare * 100).toFixed(1)}%（阈值 ${(SCAN_RULES.toolFaceShareMin * 100).toFixed(0)}%）：工具 schema 每轮重发，可考虑收窄工具面或按需加载`,
      evidence: `outbound-ledger 聚合 ${summary.turns} 回合 / ${summary.sessions} 会话：avg(tools_bytes/request_total_bytes)=${summary.toolFaceShare}`,
      impact: '每轮请求体积（tool schema 每轮重发）',
      target: 'prefs',
    })
  }
  if (summary.cacheHitRate !== null && summary.cacheHitRate < SCAN_RULES.cacheHitMin) {
    drafts.push({
      rule: 'cache-hit-low',
      kind: '上下文成本',
      text: `加权缓存命中率 ${(summary.cacheHitRate * 100).toFixed(1)}%（低于 ${(SCAN_RULES.cacheHitMin * 100).toFixed(0)}%）：可查前缀稳定（system prompt / 工具面是否每轮变）`,
      evidence: `outbound-ledger 聚合 ${summary.turns} 回合：cache_read=${summary.cacheRead} / (input ${summary.input} + cache_read + cache_write ${summary.cacheWrite} + output ${summary.output}) = ${summary.cacheHitRate}`,
      impact: '每轮输入单价（缓存命中率）',
      target: 'prefs',
    })
  }
  if (summary.noUsageTurns > 0) {
    drafts.push({
      rule: 'usage-missing',
      kind: '读数缺口',
      text: `${summary.noUsageTurns}/${summary.turns} 回合无 usage 读数：账本不完整，核对 ledger 插件版本与加载`,
      evidence: `outbound-ledger 聚合：noUsageTurns=${summary.noUsageTurns} / turns=${summary.turns}`,
      impact: '计量读数完整性',
      target: 'prefs',
    })
  }
  return drafts
}

function readJsonl(path) {
  const out = []
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return out
  }
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      out.push(JSON.parse(line))
    } catch {
      /* skip malformed line */
    }
  }
  return out
}

const CANDIDATES_TOOL = {
  name: 'ppa_pool_candidates',
  description:
    'R3 候选生成（只读）：扫描 <workspace>/.dsh/manifest.jsonl 与外发账本，返回候选草稿'
    + '（rule/kind/text/evidence/impact/target）。不写池：要进池须调 ppa_pool_propose。'
    + 'Use when the user asks what lessons are worth sinking from this workspace logs.',
  parameters: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: '绝对路径 of the workspace root (e.g. C:/tmp/ppa-ws-5).' },
      ledger: { type: 'string', description: 'Ledger path override. Default: manifest outbound-ledger entry, else <workspace>/.ppa/receipts/outbound-ledger.jsonl.' },
    },
    required: ['workspace'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        scanned: { type: 'object' },
        summary: { type: 'object' },
        drafts: { type: 'array', items: { type: 'object' } },
        notes: { type: 'array', items: { type: 'string' } },
      },
      required: ['workspace', 'scanned', 'summary', 'drafts', 'notes'],
    },
    render(_args, v) {
      const lines = [
        `R3 candidate drafts (read-only): ${v.drafts.length} from ${v.scanned.ledger_rows} ledger rows / ${v.scanned.manifest_entries} manifest entries`,
        ...v.drafts.map((d) => `- [${d.rule}] ${d.kind}: ${d.text} :: ${d.evidence}`),
        ...(v.notes || []).map((n) => `note: ${n}`),
      ]
      return [{ type: 'text', text: lines.join('\n') }]
    },
  },
  async execute(args) {
    const workspace = resolve(String(args.workspace || '').trim())
    if (String(args.workspace || '').trim() === '') throw new Error('workspace is required (absolute path)')
    const notes = []

    const manifestPath = join(workspace, '.dsh', 'manifest.jsonl')
    let manifestEntries = []
    if (existsSync(manifestPath)) manifestEntries = readJsonl(manifestPath)
    else notes.push(`manifest not found: ${manifestPath} (run ppa_manifest_build first)`)

    let ledgerPath = args.ledger && String(args.ledger).trim() !== '' ? String(args.ledger).trim() : null
    if (ledgerPath === null) {
      const ledgerEntries = manifestEntries
        .filter((e) => e && e.source === 'outbound-ledger' && typeof e.path === 'string')
        .sort((a, b) => String(b.mtime || '').localeCompare(String(a.mtime || '')))
      ledgerPath = ledgerEntries.length > 0
        ? ledgerEntries[0].path
        : join(workspace, '.ppa', 'receipts', 'outbound-ledger.jsonl')
    }
    let records = []
    if (existsSync(ledgerPath)) records = readJsonl(ledgerPath)
    else notes.push(`ledger not found: ${ledgerPath}`)

    const summary = summarizeLedger(records)
    const drafts = buildCandidateDrafts(summary)
    return {
      workspace,
      scanned: { manifest_entries: manifestEntries.length, ledger_rows: records.length, ledger: ledgerPath },
      summary,
      drafts,
      notes,
    }
  },
}

export function apply(ctx) {
  try {
    console.log('[PPA-POOL] loaded | tools=', typeof ctx.tools)
  } catch {
    /* the load marker must never break plugin loading */
  }
  try {
    ctx.tools.register(PROPOSE_TOOL)
    ctx.tools.register(LIST_TOOL)
    ctx.tools.register(DECIDE_TOOL)
    ctx.tools.register(CANDIDATES_TOOL)
    console.log('[PPA-POOL] tools registered (propose/list/decide/candidates)')
  } catch (error) {
    console.log('[PPA-POOL] tool FAIL:', error?.message)
  }

  // Adoption/decision is human-reserved: ask through the official approval seam.
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec && exec.name === 'ppa_pool_decide') {
      const a = exec.arguments || {}
      return {
        kind: 'ask',
        reason: `R3 备选池裁决（只能由人裁）：${a.id || '?'} → ${a.status || '?'} ｜ ${String(a.resolution || '').slice(0, 120)}`,
      }
    }
    return next()
  }, { prepend: true })
}
