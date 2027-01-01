// ppa-manifest-build — R1 日志文件组索引生成器（dsh 微调 / 阶段 D，2026-12-16）
//
// R1 索引 = 逻辑归并：四类物理文件原地不动，一份 manifest.jsonl 列出条目。
// 索引源（本工作区）：
//   1. session-log     ~/.dsh/sessions/<encoded-cwd>/session-*/session.v4.jsonl.zstd
//   2. outbound-ledger 外发账本 outbound-ledger.jsonl（PPA_RECEIPTS_DIR / <ws>/.ppa/receipts / profile/.ppa/receipts）
//   3. receipt         <workspace>/**/*.receipt.json
//   4. runtime-log     ~/AppData/Roaming/@deepseek-ai/dsh-desktop/logs（盘上无文件时写一行 status 记录）
// 输出：<workspace>/.dsh/manifest.jsonl（每行一条 JSON：source / path / mtime / bytes / sha256）

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'ppa-core-manifest'
export const inject = ['tools']

const MAX_WALK_DEPTH = 4

/** dsh 的 session 目录名编码：删 `:`，`\\` `/` `-` -> `-`，其余非 [A-Za-z0-9._] 字符 -> ~XXXX，两侧各加 `--`。 */
export function encodeCwd(cwd) {
  let out = ''
  for (const ch of cwd) {
    if (ch === ':') continue
    if (ch === '\\' || ch === '/' || ch === '-') out += '-'
    else if (/[A-Za-z0-9._]/.test(ch)) out += ch
    else out += '~' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')
  }
  return `--${out}--`
}

function sha256File(p) {
  const h = createHash('sha256')
  h.update(readFileSync(p))
  return h.digest('hex')
}

function fileEntry(source, p) {
  const st = statSync(p)
  return {
    source,
    path: p,
    mtime: st.mtime.toISOString(),
    bytes: st.size,
    sha256: sha256File(p),
  }
}

function walkReceipts(dir, depth, out) {
  if (depth > MAX_WALK_DEPTH) return
  let names
  try {
    names = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const d of names) {
    if (d.name === '.git' || d.name === 'node_modules') continue
    const p = join(dir, d.name)
    if (d.isDirectory()) walkReceipts(p, depth + 1, out)
    else if (d.name.toLowerCase().endsWith('.receipt.json')) out.push(p)
  }
}

function collect(workspace) {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const entries = []
  const notes = []
  const seen = new Set()
  const add = (source, p) => {
    if (seen.has(p)) return
    seen.add(p)
    entries.push(fileEntry(source, p))
  }

  // 1. session logs for this workspace
  const sessDir = join(dshHome, 'sessions', encodeCwd(workspace))
  if (existsSync(sessDir)) {
    for (const d of readdirSync(sessDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue
      const sub = join(sessDir, d.name)
      let files = []
      try {
        files = readdirSync(sub)
      } catch {
        continue
      }
      for (const f of files) {
        if (f.endsWith('.jsonl.zstd')) add('session-log', join(sub, f))
      }
    }
  } else {
    notes.push(`no session dir for this workspace (expected ${sessDir})`)
  }

  // 2. outbound ledger (candidate locations, first existing wins per location)
  const ledgerCandidates = [
    process.env.PPA_RECEIPTS_DIR ? join(process.env.PPA_RECEIPTS_DIR, 'outbound-ledger.jsonl') : null,
    join(workspace, '.ppa', 'receipts', 'outbound-ledger.jsonl'),
    join(dshHome, 'profiles', 'desktop', '.ppa', 'receipts', 'outbound-ledger.jsonl'),
  ].filter(Boolean)
  let ledgerFound = false
  for (const c of ledgerCandidates) {
    if (existsSync(c)) {
      add('outbound-ledger', c)
      ledgerFound = true
    }
  }
  if (!ledgerFound) notes.push('no outbound-ledger.jsonl found in candidate locations')

  // 3. receipts under the workspace
  const receipts = []
  walkReceipts(workspace, 0, receipts)
  for (const r of receipts) add('receipt', r)

  // 4. runtime log dir (desktop host writes stdout only today -> empty dir)
  const rlogDir = join(homedir(), 'AppData', 'Roaming', '@deepseek-ai', 'dsh-desktop', 'logs')
  let rlogFiles = []
  try {
    rlogFiles = readdirSync(rlogDir).filter((f) => statSync(join(rlogDir, f)).isFile())
  } catch {
    rlogFiles = []
  }
  if (rlogFiles.length === 0) {
    entries.push({
      source: 'runtime-log',
      status: 'not-generated',
      note: `no files under ${rlogDir} (desktop host logs go to stdout)`,
    })
    notes.push('runtime-log not generated on disk -> recorded as a status row')
  } else {
    for (const f of rlogFiles) add('runtime-log', join(rlogDir, f))
  }

  const by_source = {}
  for (const e of entries) by_source[e.source] = (by_source[e.source] || 0) + 1
  return { entries, notes, by_source }
}

const MANIFEST_TOOL = {
  name: 'ppa_manifest_build',
  description:
    'Build the R1 manifest.jsonl index for a workspace: one JSON line per physical log/ledger/receipt '
    + 'file (source, path, mtime, bytes, sha256). Physical files stay in place (logical merge only). '
    + 'Use when the user asks to index this workspace logs or to list what evidence files exist.',
  parameters: {
    type: 'object',
    properties: {
      workspace: {
        type: 'string',
        description: 'Absolute path of the workspace root to index (e.g. C:/tmp/ppa-ws-5).',
      },
      out: {
        type: 'string',
        description: 'Manifest output path. Defaults to <workspace>/.dsh/manifest.jsonl.',
      },
    },
    required: ['workspace'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        manifest: { type: 'string' },
        entries: { type: 'integer' },
        by_source: { type: 'object' },
        notes: { type: 'array', items: { type: 'string' } },
      },
      required: ['manifest', 'entries', 'by_source', 'notes'],
    },
    render(_args, value) {
      const lines = [
        `R1 manifest written: ${value.manifest}`,
        `entries: ${value.entries}`,
        `by_source: ${JSON.stringify(value.by_source)}`,
        ...(value.notes || []).map((n) => `note: ${n}`),
      ]
      return [{ type: 'text', text: lines.join('\n') }]
    },
  },
  async execute(args) {
    const workspace = String(args.workspace || '').trim()
    if (!workspace) throw new Error('workspace is required (absolute path)')
    const out = args.out && String(args.out).trim()
      ? String(args.out)
      : join(workspace, '.dsh', 'manifest.jsonl')

    const { entries, notes, by_source } = collect(workspace)
    mkdirSync(join(out, '..'), { recursive: true })
    const body = entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '')
    writeFileSync(out, body, 'utf8')
    return { manifest: out, entries: entries.length, by_source, notes }
  },
}

export function apply(ctx) {
  console.log('[PPA-CORE-MANIFEST] loaded', '| tools=', typeof ctx.tools)
  try {
    ctx.tools.register(MANIFEST_TOOL)
    console.log('[PPA-CORE-MANIFEST] tool registered')
  } catch (error) {
    console.log('[PPA-CORE-MANIFEST] tool FAIL:', error?.message)
  }
}
