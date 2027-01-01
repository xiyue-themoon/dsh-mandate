// PPA SessionStart hook: first-run guidance.
// Fires on agent/created (session start). Silent (exit 0, no stdout) when all
// five core slots exist. Otherwise injects an onboarding instruction block so the
// model walks the user through filling them (ask_user_question -> draft ->
// confirm -> write) instead of showing blank files.
//
// Slots checked (three layers, 2026-12-17):
//   <DSH_HOME>/core/persona.md        (Soul, user-level)
//   <DSH_HOME>/core/user.md           (user profile, user-level)
//   <DSH_HOME>/core/prefs.md          (prefs, user-level)
//   <session cwd>/.dsh/core/memory.md (Memory, workspace-level)
//   <session cwd>/AGENTS.md           (execution boundary, workspace-level)

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

let payload = {}
try {
  payload = JSON.parse(readFileSync(0, 'utf8') || '{}')
} catch {
  payload = {}
}
const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd()
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')

const slots = [
  { label: 'persona（Soul：行为原则与红线）', path: join(dshHome, 'core', 'persona.md') },
  { label: 'user（用户画像）', path: join(dshHome, 'core', 'user.md') },
  { label: 'prefs（交互偏好）', path: join(dshHome, 'core', 'prefs.md') },
  { label: 'memory（当前工作区）', path: join(cwd, '.dsh', 'core', 'memory.md') },
  { label: 'AGENTS（执行权限与工具边界）', path: join(cwd, 'AGENTS.md') },
]

const missing = slots.filter((s) => !existsSync(s.path))
if (missing.length === 0) process.exit(0)

const list = missing.map((s) => `- ${s.label}: ${s.path}`).join('\n')
const text = [
  `[ppa-first-run] 核心文件未初始化，缺 ${missing.length} 份：`,
  list,
  '',
  '请先做「首次引导」，完成后再开始其它任务：',
  '1) 用 ask_user_question 逐项问用户（一次问一组）：',
  '   a. 用户画像：身份 / 学科·领域 / 目标 / 常用材料 / 输出偏好 / 禁区',
  '   b. 行为原则与红线（Soul）：把骨架默认的条目念给用户，问要不要改或加',
  '   c. 交互偏好（Prefs）：语言 / 回答顺序 / 交付方式 / 出错处理',
  '   d. 本工作区：实际路径、已有数据文件是什么（请用户说，不要猜）',
  '   e. 执行边界（AGENTS）：分级规则要不要改',
  '2) 按回答生成五份初版全文，逐份给用户看，等确认或修改。',
  '3) 用户确认后才写文件到上面列出的路径；已经存在的那份不要覆盖，除非用户要求。',
  '4) 不得预填任何路径、数据文件名或用户信息；用户没回答的字段留空。',
].join('\n')

process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'SessionStart',
    additionalContext: text,
  },
}))
