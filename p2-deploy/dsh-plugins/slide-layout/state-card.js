// ppa-state-card — U4 结构件「状态外置（状态卡 / 活载体）」最小件（2026-12-18）
//
// 做什么（最小三件）：
//   · system-prompt section `ppa:state-card` —— 每次装配重读 <cwd>/.dsh/STATE.md，
//     新会话起跑即见（与 core-prompt 同一套「每次装配重读」约定；只读、不抛错）
//   · 工具 `ppa_state_card`，action = read | write | validate
//       read     → 返回当前卡正文（missing 时交代）
//       write    → 整份写入（覆盖）<cwd>/.dsh/STATE.md
//       validate → 二值校验（必需节 + 最后核对时间戳 + 体积上限）
//
// 卡的文件落点：<workspace cwd>/.dsh/STATE.md（工作区级；不碰用户级核心槽）
// 校验规则（确定性的最小集合，常量见 STATE_CARD_RULES）：
//   必需节（## 级标题，允许带编号）：目标 / 验收尺 / 已完成 / 未做动作 / 下一步
//   头行必须含：最后核对：YYYY-MM-DD HH:MM
//   体积：≤ MAX_CARD_CHARS（16,000 字符 ≈ 4k token 量级）
//
// 读写失败一律 fail-open（section 返回 ''，工具报错而非崩）——不阻塞主流程。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'ppa-state-card'
export const inject = ['tools', 'systemPrompt', 'workingDirectory']

export const SECTION_NAME = 'ppa:state-card'
export const SECTION_ORDER_OFFSET = 20
export const MAX_CARD_CHARS = 16000
export const MAX_SECTION_CHARS = 8000

export const STATE_CARD_RULES = {
  requiredSections: ['目标', '验收尺', '已完成', '未做动作', '下一步'],
  headerPattern: /最后核对[:：]\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}/,
  maxChars: MAX_CARD_CHARS,
}

/** Card path for a workspace cwd. */
export function cardPath(cwd) {
  return join(cwd, '.dsh', 'STATE.md')
}

function headingPattern(word) {
  return new RegExp(`^#{1,6}\\s.*${word}\\s*$`, 'm')
}

/** Deterministic checks; returns { pass, checks: [{ name, ok, detail }] }. Never throws. */
export function validateCardText(text) {
  const checks = []
  const push = (name, ok, detail) => checks.push({ name, ok, detail })
  const body = typeof text === 'string' ? text : ''
  push('non-empty', body.trim().length > 0, `${body.trim().length} chars`)
  for (const word of STATE_CARD_RULES.requiredSections) {
    push(`section:${word}`, headingPattern(word).test(body), 'heading line required')
  }
  push('header:最后核对', STATE_CARD_RULES.headerPattern.test(body), 'last-check timestamp required')
  push('size<=max', body.length <= STATE_CARD_RULES.maxChars, `${body.length}/${STATE_CARD_RULES.maxChars} chars`)
  const pass = checks.every((c) => c.ok)
  return { pass, checks }
}

/** Section text for prompt assembly. '' when the card is missing/unreadable (never throws). */
export function renderStateSection({ cwd, maxChars = MAX_SECTION_CHARS } = {}) {
  if (!cwd) return ''
  try {
    const p = cardPath(cwd)
    if (!existsSync(p)) return ''
    let text = readFileSync(p, 'utf8').replace(/\r\n/g, '\n').trim()
    if (text.length === 0) return ''
    if (text.length > maxChars) {
      text = `${text.slice(0, maxChars)}\n[truncated: original ${text.length} chars, cap ${maxChars}]`
    }
    return `[PPA state card] ${p} — read from disk at every assembly; newest content wins.\n\n${text}`
  } catch {
    return ''
  }
}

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

const STATE_CARD_TOOL = {
  name: 'ppa_state_card',
  description:
    'U4 state card (状态卡/活载体) on <workspace>/.dsh/STATE.md: action=read | write (content) | validate.'
    + ' The card is re-read into the system prompt at every assembly. '
    + 'Use for long-running tasks: keep 目标/验收尺/已完成/未做动作/下一步 + a 最后核对 timestamp.',
  parameters: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: 'Absolute path of the workspace root (e.g. C:/tmp/ppa-ws-5).' },
      action: { type: 'string', enum: ['read', 'write', 'validate'], description: 'Operation.' },
      content: { type: 'string', description: 'Full card text (required for action=write).' },
    },
    required: ['workspace', 'action'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        path: { type: 'string' },
        state: { type: 'string' },
        chars: { type: 'integer' },
        text: { type: 'string' },
        pass: { type: 'boolean' },
        checks: { type: 'array', items: { type: 'object' } },
      },
      required: ['action', 'path'],
    },
    render(_args, v) {
      if (v.action === 'validate') {
        const bad = (v.checks || []).filter((c) => !c.ok).map((c) => c.name)
        return [{ type: 'text', text: `state card validate: ${v.pass ? 'PASS' : `FAIL (${bad.join(', ')})`} — ${v.path}` }]
      }
      if (v.action === 'write') return [{ type: 'text', text: `state card written: ${v.path} (${v.chars} chars)` }]
      return [{ type: 'text', text: v.state === 'missing' ? `state card missing: ${v.path}` : (v.text || '') }]
    },
  },
  async execute(args) {
    const workspace = String(args.workspace || '').trim()
    if (workspace === '') throw new Error('workspace is required (absolute path)')
    const action = String(args.action || '')
    const p = cardPath(workspace)

    if (action === 'read') {
      if (!existsSync(p)) return { action, path: p, state: 'missing', chars: 0 }
      const text = readFileSync(p, 'utf8')
      return { action, path: p, state: 'ok', chars: text.length, text }
    }

    if (action === 'write') {
      const content = typeof args.content === 'string' ? args.content : ''
      if (content.trim() === '') throw new Error('content is required for action=write')
      if (content.length > MAX_CARD_CHARS) throw new Error(`content too large: ${content.length} > ${MAX_CARD_CHARS}`)
      mkdirSync(join(workspace, '.dsh'), { recursive: true })
      writeFileSync(p, content, 'utf8')
      return { action, path: p, state: 'ok', chars: content.length }
    }

    if (action === 'validate') {
      if (!existsSync(p)) return { action, path: p, pass: false, checks: [{ name: 'exists', ok: false, detail: 'card file missing' }] }
      const text = readFileSync(p, 'utf8')
      const v = validateCardText(text)
      return { action, path: p, chars: text.length, pass: v.pass, checks: v.checks }
    }

    throw new Error(`unknown action: ${action} (read | write | validate)`)
  },
}

export function apply(ctx) {
  try {
    console.log('[PPA-STATE-CARD] loaded | tools=', typeof ctx.tools, '| systemPrompt=', typeof ctx.systemPrompt)
  } catch {
    /* load marker must never break plugin loading */
  }
  try {
    ctx.tools.register(STATE_CARD_TOOL)
  } catch (error) {
    try { console.log('[PPA-STATE-CARD] tool FAIL:', error?.message) } catch { /* ignore */ }
  }
  try {
    const text = (context) => {
      try {
        return renderStateSection({ cwd: cwdOf(ctx, context) })
      } catch {
        return ''
      }
    }
    ctx.effect(() => ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + SECTION_ORDER_OFFSET,
      interpolate: false,
      text,
    }), 'ppa-state-card.section()')
  } catch (error) {
    try { console.log('[PPA-STATE-CARD] section FAIL:', error?.message) } catch { /* ignore */ }
  }
}
