// ppa-core-prompt — 核心文件五槽住 system-prompt 层（动态 section）
//
// 为什么要「住 system prompt」而不是每轮注入：
//   · 之前的 UserPromptSubmit md-reload（每轮 additionalContext 重注入）在压缩之后
//     会产生「旧残余 + 新注入」两份内容 → 不可逆偏移。
//   · dsh 的 system prompt 每次装配重算：`packages/core/system-prompt/src/index.ts:66`
//     `text: string | ((context: AssembleContext) => string)`，provider 函数在每次
//     `assemble()` 求值；`packages/core/agent-loop/src/agent.ts:300` 每 proposed step 一次。
//     ⇒ 一个 provider 函数 = 「压缩后不叠加 + 改文件下一步即生效」。
//
// 五槽 / 三层（2026-12-17 裁，与 SessionStart 首次引导同一套落点）：
//   <DSH_HOME>/core/persona.md          用户级 · Soul：行为原则与红线
//   <DSH_HOME>/core/user.md             用户级 · 用户画像
//   <DSH_HOME>/core/prefs.md            用户级 · 交互偏好
//   <cwd>/.dsh/core/memory.md           工作区级 · 工作区记忆
//   <cwd>/AGENTS.md                     工作区级 · 执行权限与工具边界
//   DSH_HOME 默认 ~/.dsh；cwd 取装配的 agent 会话的 working directory
//   （ctx.workingDirectory.get(agent.session)，与 working-directory 插件同一读数）。
//
// 设计取舍：
//   · interpolate: false —— 核心文件是用户写的散文，里面出现 {{x}} 必须原样保留，
//     不许被 dsh 的变量插值吞掉或按 strict 规则抛错（renderPrompt：false 时保留字面量）。
//   · 无 agent 的装配（全局装配）只给三份用户级槽；工作区两份无从确定，跳过。
//   · 缺文件静默跳过（首次引导由 SessionStart hook 负责提示）；读失败写一行 marker，
//     但**绝不抛** —— section provider 抛错会让整个装配失败。
//   · 单文件超过 MAX_SLOT_CHARS 截断并留 marker，防止一个巨大文件撑爆 prompt。
//   · 每次装配同步读盘（5 个 stat/read）。

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'ppa-core-prompt'
export const inject = ['systemPrompt', 'workingDirectory']

/** Section name in the dsh prompt registry (unique; global layer). */
export const SECTION_NAME = 'ppa:core-files'
/** Offset after DEPLOYMENT_PERSONA_PREFIX (order 0) — the identity block follows the persona. */
export const SECTION_ORDER_OFFSET = 10
/** Per-file cap, in characters, with a visible marker on truncation. */
export const MAX_SLOT_CHARS = 24000

const HEADER = [
  '[PPA core files] The five core files below are read from disk at EVERY assembly of this system prompt.',
  'They are authoritative: if a file changes, the newest content in this section wins.',
  'Do not restate them verbatim; follow them.',
].join(' ')

const SLOTS = [
  { key: 'persona', level: 'user', segments: ['core', 'persona.md'], title: 'persona — Soul: behavior principles and red lines' },
  { key: 'user', level: 'user', segments: ['core', 'user.md'], title: 'user — user profile' },
  { key: 'prefs', level: 'user', segments: ['core', 'prefs.md'], title: 'prefs — interaction preferences' },
  { key: 'memory', level: 'workspace', segments: ['.dsh', 'core', 'memory.md'], title: 'memory — workspace memory' },
  { key: 'agents', level: 'workspace', segments: ['AGENTS.md'], title: 'AGENTS — execution boundary and tool limits' },
]

/** Resolve the five slot paths. Workspace slots need a cwd; without one they are skipped. */
export function resolveSlots({ dshHome, cwd }) {
  const home = dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const out = []
  for (const slot of SLOTS) {
    const base = slot.level === 'user' ? home : cwd
    if (!base) continue
    out.push({ ...slot, path: join(base, ...slot.segments) })
  }
  return out
}

/**
 * Read one slot. Returns { state: 'ok', text } | { state: 'missing' } | { state: 'error', error }.
 * Never throws.
 */
export function readSlot(slot, maxChars = MAX_SLOT_CHARS) {
  try {
    if (!existsSync(slot.path)) return { state: 'missing' }
    let text = readFileSync(slot.path, 'utf8').replace(/\r\n/g, '\n').trim()
    if (text.length === 0) return { state: 'empty' }
    if (text.length > maxChars) {
      text = `${text.slice(0, maxChars)}\n[truncated: original ${text.length} chars, cap ${maxChars}]`
    }
    return { state: 'ok', text }
  } catch (error) {
    return { state: 'error', error: error instanceof Error ? error.message : String(error) }
  }
}

/** Build the section text. '' when nothing at all is readable (the registry drops empty sections). */
export function renderCorePrompt({ dshHome, cwd, maxChars = MAX_SLOT_CHARS } = {}) {
  const parts = []
  for (const slot of resolveSlots({ dshHome, cwd })) {
    const read = readSlot(slot, maxChars)
    if (read.state === 'missing' || read.state === 'empty') continue
    if (read.state === 'error') {
      parts.push(`## ${slot.title} (${slot.path})\n[unreadable: ${read.error}]`)
      continue
    }
    parts.push(`## ${slot.title} (${slot.path})\n${read.text}`)
  }
  if (parts.length === 0) return ''
  return `${HEADER}\n\n${parts.join('\n\n')}`
}

/** Resolve the session cwd for one assembly, without filesystem I/O. */
function cwdOf(ctx, context) {
  const agent = context && context.agent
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

export function apply(ctx) {
  try {
    console.log('[PPA-CORE-PROMPT] loaded | systemPrompt=', typeof ctx.systemPrompt, '| workingDirectory=', typeof ctx.workingDirectory)
  } catch {
    /* the load marker must never break plugin loading */
  }
  const text = (context) => {
    try {
      return renderCorePrompt({ dshHome: process.env.DSH_HOME || undefined, cwd: cwdOf(ctx, context) })
    } catch (error) {
      try {
        ctx.logger?.warn?.(`[PPA-CORE-PROMPT] section render failed: ${error instanceof Error ? error.message : String(error)}`)
      } catch {
        /* logging must never break the assembly path */
      }
      return ''
    }
  }

  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + SECTION_ORDER_OFFSET,
    interpolate: false,
    text,
  }), 'ppa-core-prompt.section()')
}
