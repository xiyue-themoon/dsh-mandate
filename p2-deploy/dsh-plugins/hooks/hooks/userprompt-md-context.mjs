// PPA UserPromptSubmit hook: re-read the core md files on every prompt and hand
// their CURRENT content to the model as additionalContext.
//
// ⚠ DEPRECATED / 已停用（2026-12-17 裁）：每轮重注入 = 压缩后残余 + 新注入产生不可逆偏移。
//   本脚本不再注册在 hooks.json 里（该条已摘掉）；核心文件改为走 system-prompt 层
//   （「核心文件进 dsh system-prompt 层（动态文件）」已立项，按 Hermes 透传做法）。
//   文件保留作历史/改造起点。
// This is the reload path for agent-instructions, which only reads once per session.
//
// Files read (2026-12-17 core-file relocation, five slots / three layers):
//   <DSH_HOME>/core/persona.md          (user-level; Soul: behavior + red lines)
//   <DSH_HOME>/core/user.md             (user-level; user profile)
//   <DSH_HOME>/core/prefs.md            (user-level; prefs)
//   <session cwd>/.dsh/core/memory.md   (workspace-level)
//   (<session cwd>/AGENTS.md is NOT read here — agent-instructions loads it at first request)
//
// DSH_HOME defaults to ~/.dsh. cwd comes from the hook stdin payload (`cwd` field;
// the bridge sets it to the session workdir).
// Behaviour: silent exit 0 when every file is missing (never blocks a prompt).

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function readMaybe(p) {
  try {
    return readFileSync(p, 'utf8').trim()
  } catch {
    return ''
  }
}

let payload = {}
try {
  payload = JSON.parse(readFileSync(0, 'utf8') || '{}')
} catch {
  payload = {}
}
const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd()
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')

const sources = [
  { label: 'persona', path: join(dshHome, 'core', 'persona.md') },
  { label: 'user', path: join(dshHome, 'core', 'user.md') },
  { label: 'prefs', path: join(dshHome, 'core', 'prefs.md') },
  { label: 'memory', path: join(cwd, '.dsh', 'core', 'memory.md') },
]

const parts = []
for (const s of sources) {
  const text = readMaybe(s.path)
  if (text) parts.push(`## ${s.label} (${s.path})\n${text}`)
}
if (parts.length === 0) process.exit(0)

process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'UserPromptSubmit',
    additionalContext: `[ppa-hook-md-reload] 当前核心文件内容:\n${parts.join('\n\n')}`,
  },
}))
