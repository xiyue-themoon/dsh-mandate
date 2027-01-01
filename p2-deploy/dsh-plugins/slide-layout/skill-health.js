// ppa-skill-health  (S5-4 follow-up: make a broken skill VISIBLE from the host side)
//
// Why this exists: `skill-filesystem` only warns when an entire skill ROOT cannot
// be opened. A single skill directory that lost its `SKILL.md` (renamed, half
// copied, interrupted install) is dropped silently -- it just disappears from the
// catalog, and the only "notice" the user gets is the model comparing this turn's
// catalog with the previous one. S5-4 measured exactly that: after the hot-unplug,
// the host log had zero warning lines. Relying on the model to notice is not a
// mechanism, a weaker model can happily answer from remembered content instead.
//
// So this module contributes two host-side surfaces, without touching the official
// source (zero-fork):
//   1. a runtime-context entry `ppa:skill-health` whose text is evaluated at every
//      prompt assembly and is EMPTY when everything is fine;
//   2. a `ppa_skill_health` tool for an on-demand, structured report.
//
// A skill directory counts as broken when it has no `SKILL.md`, the file cannot be
// read, or its frontmatter lacks `name` / `description`.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'ppa-skill-health'
export const inject = ['systemPrompt', 'tools']

/** Reuse one scan across the assemblies of the same turn. */
const CACHE_TTL_MS = 1500

/** Most recently seen session working directory, used to reach project skill roots. */
let lastCwd = null
let cache = { at: 0, report: null }

function skillRoots() {
  const home = homedir()
  const dshHome = process.env.DSH_HOME || join(home, '.dsh')
  const roots = [
    join(dshHome, 'skills'),
    join(home, '.agents', 'skills'),
  ]
  if (lastCwd) {
    roots.push(join(lastCwd, '.dsh', 'skills'))
    roots.push(join(lastCwd, '.agents', 'skills'))
  }
  return roots
}

function inspectSkillDir(dir) {
  const file = join(dir, 'SKILL.md')
  if (!existsSync(file)) return 'missing SKILL.md'
  let head
  try {
    head = readFileSync(file, 'utf8').slice(0, 4000)
  } catch (error) {
    return `SKILL.md unreadable (${error?.code ?? 'error'})`
  }
  const trimmed = head.replace(/^\uFEFF/, '').trimStart()
  if (!trimmed.startsWith('---')) return 'SKILL.md has no frontmatter'
  const end = trimmed.indexOf('---', 3)
  const frontmatter = end === -1 ? trimmed.slice(3) : trimmed.slice(3, end)
  if (!/^\s*name\s*:/m.test(frontmatter)) return 'frontmatter has no name'
  if (!/^\s*description\s*:/m.test(frontmatter)) return 'frontmatter has no description'
  return null
}

function scan() {
  const now = Date.now()
  if (cache.report && now - cache.at < CACHE_TTL_MS) return cache.report
  const healthy = []
  const broken = []
  const roots = skillRoots()
  for (const root of roots) {
    if (!existsSync(root)) continue
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === '.system') continue
      const dir = join(root, entry.name)
      const reason = inspectSkillDir(dir)
      if (reason) broken.push({ name: entry.name, path: dir, reason })
      else healthy.push(entry.name)
    }
  }
  const report = { roots: roots.filter((root) => existsSync(root)), healthy, broken }
  cache = { at: now, report }
  return report
}

function contextText() {
  const report = scan()
  if (report.broken.length === 0) return ''
  const lines = report.broken.map(
    (item) => `- ${item.name} at ${item.path}: ${item.reason}`,
  )
  return [
    'PPA skill health: the following skill director'
      + (report.broken.length === 1 ? 'y is' : 'ies are')
      + ' NOT loadable and absent from the skill catalog.',
    ...lines,
    'Do not answer from remembered content for these names. Tell the user the directory must be '
      + 'repaired (a readable SKILL.md whose frontmatter declares name and description), then remind '
      + 'them that the catalog refreshes on the next turn.',
  ].join('\n')
}

const HEALTH_TOOL = {
  name: 'ppa_skill_health',
  description:
    'Report the skill directories found on disk and which of them are unloadable (missing or malformed '
    + 'SKILL.md). Use this when the user asks why a skill is missing from the catalog, or before claiming '
    + 'a skill is unavailable.',
  parameters: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        roots: { type: 'array', items: { type: 'string' } },
        healthy: { type: 'array', items: { type: 'string' } },
        broken: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              path: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['name', 'path', 'reason'],
          },
        },
      },
      required: ['roots', 'healthy', 'broken'],
    },
    render(_args, value) {
      const healthy = value.healthy ?? []
      const broken = value.broken ?? []
      if (broken.length === 0) {
        return [{
          type: 'text',
          text: `技能健康检查：${healthy.length} 个可加载，无坏的。\n${healthy.join(', ')}`,
        }]
      }
      const lines = broken.map((item) => `✗ ${item.name} — ${item.reason}\n  ${item.path}`)
      return [{
        type: 'text',
        text: `技能健康检查：${broken.length} 个加载不了，${healthy.length} 个正常。\n`
          + `${lines.join('\n')}\n\n`
          + '这些名字不在技能目录里，不能按记忆内容作答。修复办法：给该目录放一个可读的 SKILL.md，'
          + 'frontmatter 里要有 name 和 description；改完下一回合目录会刷新。',
      }]
    },
  },
  async execute() {
    cache = { at: 0, report: null }
    return scan()
  },
}

export function apply(ctx, config) {
  const settings = config ?? {}
  const order = typeof settings.order === 'number' ? settings.order : 880
  console.log(
    '[PPA-SKILL-HEALTH] loaded',
    '| systemPrompt=', typeof ctx.systemPrompt,
    '| tools=', typeof ctx.tools,
  )

  // Track the newest session working directory so project-level skill roots can
  // be reached; the assembly context itself does not carry a cwd.
  ctx.on?.('session/event', (session) => {
    try {
      const cwd = session?.meta?.cwd ?? session?.cwd
      if (typeof cwd === 'string' && cwd !== lastCwd) lastCwd = cwd
    } catch {
      // A session object without usable metadata simply leaves lastCwd alone.
    }
  })

  try {
    ctx.systemPrompt.context({
      name: 'ppa:skill-health',
      order,
      text: () => contextText(),
    })
    console.log('[PPA-SKILL-HEALTH] context registered')
  } catch (error) {
    console.log('[PPA-SKILL-HEALTH] context FAIL:', error?.message)
  }

  try {
    ctx.tools.register(HEALTH_TOOL)
    console.log('[PPA-SKILL-HEALTH] tool registered')
  } catch (error) {
    console.log('[PPA-SKILL-HEALTH] tool FAIL:', error?.message)
  }
}
