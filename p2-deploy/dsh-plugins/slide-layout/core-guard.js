// ppa-core-guard — R4 写权限 + 审计行（阶段 4 实现，2026-12-17）
//
// 规则（v3 表 A · R4 六格）：核心文件五槽可由人 + agent 写，但 **agent 写须授权**；
// 写请求 → 允许 / 拒 + 审计行；失败态 fail-closed（判不清按核心处理）。
//
// 实现（不改官方包，走官方扩展点）：
//   · 监听 `tools/pre-execute` waterfall（packages/core/tools/src/pipeline.ts:200，契约
//     PreToolDecision = allow | deny | cancel | ask）。命中五槽路径的 `write` / `edit`
//     → 返回 `{ kind: 'ask', reason }`；`ask` 交给官方 user-approval seam
//     （pipeline.ts:455 serviceAsk → approval.request → UI 授权卡；用户拒绝 = 拒）。
//   · 监听 `tools/post-execute`（pipeline.ts:507）落审计行：pre-execute 的拒绝路径走
//     'post-result'，complete() 仍会跑 post-execute（pipeline.ts:356-374），所以被拒/
//     取消/放行三种结果都能记到。
//   · 审计文件：<DSH_HOME>/ppa/core-write-audit.jsonl（每行一条 JSON；PPA_AUDIT_FILE 可覆盖）。
//
// 五槽路径（与 core-prompt.js / SessionStart 首次引导同一套）：
//   <DSH_HOME>/core/persona.md · user.md · prefs.md
//   <session cwd>/.dsh/core/memory.md · <session cwd>/AGENTS.md
//
// 覆盖边界（如实记）：只拦 fs 类工具 `write` / `edit`（`apply_patch` 在 mandate preset 里
// 已禁；`pwsh` 的写不解析命令行，拦不住 —— 出工作区的写靠沙箱 ACL，工作区内的 pwsh 写
// 不在本卫兵射程内）。`ppa_pool_decide` 的采纳走它自己的 ask（见 pool.js）。

import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const name = 'ppa-core-guard'
export const inject = []

/** Tools whose `file_path` argument can write a core slot. */
export const GUARDED_TOOLS = new Set(['write', 'edit'])

/** Case folding is Windows-only; other platforms compare exact paths. */
const norm = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))

/** The five core slot paths for one deployment / workspace. */
export function coreSlotPaths({ dshHome, cwd }) {
  const home = dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const out = [
    join(home, 'core', 'persona.md'),
    join(home, 'core', 'user.md'),
    join(home, 'core', 'prefs.md'),
  ]
  if (cwd) out.push(join(cwd, '.dsh', 'core', 'memory.md'), join(cwd, 'AGENTS.md'))
  return out
}

/**
 * Resolve a tool's `file_path` against the session cwd and return the canonical core
 * slot path it addresses, or undefined when the path is not a core slot.
 */
export function coreSlotOf(filePath, { dshHome, cwd } = {}) {
  if (typeof filePath !== 'string' || filePath.trim() === '') return undefined
  const absolute = isAbsolute(filePath) ? resolve(filePath) : resolve(cwd || process.cwd(), filePath)
  const wanted = norm(absolute)
  for (const slot of coreSlotPaths({ dshHome, cwd })) {
    if (norm(slot) === wanted) return slot
  }
  return undefined
}

/** The session working directory for one tool execution (no filesystem I/O). */
function cwdOf(ctx, exec) {
  const agent = exec && exec.agent
  if (!agent) return undefined
  const session = agent.session
  let dir
  try {
    if (session && ctx.workingDirectory) dir = ctx.workingDirectory.get(session)
  } catch {
    dir = undefined
  }
  if (typeof dir === 'string' && dir.length > 0) return dir
  const headerCwd = session && session.header && session.header.cwd
  return typeof headerCwd === 'string' && headerCwd.length > 0 ? headerCwd : undefined
}

/** Session id for the audit line. */
function sessionOf(exec) {
  const session = exec && exec.agent && exec.agent.session
  return (session && session.header && session.header.id) || ''
}

/** Append one JSON line to the audit file. Never throws. */
export function appendAudit(record, { auditFile } = {}) {
  const file = auditFile || process.env.PPA_AUDIT_FILE
    || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'ppa', 'core-write-audit.jsonl')
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/** Build the audit record for one post-execute observation. */
export function auditRecord(exec, result, slot) {
  const failed = result && result.isError === true
  const code = (failed && result.error && result.error.info && result.error.info.code) || ''
  const message = failed && result.error && result.error.message ? String(result.error.message).slice(0, 300) : ''
  return {
    ts: new Date().toISOString(),
    event: 'core-write',
    tool: exec && exec.name,
    path: slot,
    session: sessionOf(exec),
    callId: exec && exec.callId,
    outcome: failed ? (code.startsWith('APPROVAL') ? 'denied' : 'error') : 'allowed',
    code,
    ...(message ? { message } : {}),
  }
}

export function apply(ctx) {
  try {
    console.log('[PPA-CORE-GUARD] loaded | approval=', typeof ctx.get?.('approval'))
  } catch {
    /* the load marker must never break plugin loading */
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    // Authorization checks fail closed: a throw here surfaces as an error result.
    if (exec && GUARDED_TOOLS.has(exec.name)) {
      const args = exec.arguments || {}
      const slot = coreSlotOf(args.file_path, { cwd: cwdOf(ctx, exec) })
      if (slot) {
        console.log(`[PPA-CORE-GUARD] core write requires approval: ${exec.name} -> ${slot}`)
        return {
          kind: 'ask',
          reason: `R4 写权限：${exec.name} 要写核心文件 ${slot}，需要用户授权`,
        }
      }
    }
    return next()
  }, { prepend: true })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    try {
      if (exec && GUARDED_TOOLS.has(exec.name)) {
        const args = exec.arguments || {}
        const slot = coreSlotOf(args.file_path, { cwd: cwdOf(ctx, exec) })
        if (slot) appendAudit(auditRecord(exec, result, slot))
      }
    } catch {
      /* audit is fail-open: a logging failure must not change the tool outcome */
    }
    return next()
  })
}
