// Unit harness for ppa-core-prompt (core files live in a dynamic system-prompt section).
// Fake cordis ctx + temp fixture dir — no dsh process needed.
//   positive side: five slots read, ordered, literal {{x}} preserved, per-assembly re-read
//   negative side: missing/empty/unreadable slots never throw; no cwd → user-level slots only

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MAX_SLOT_CHARS,
  SECTION_NAME,
  SECTION_ORDER_OFFSET,
  apply,
  inject,
  name as pluginName,
  readSlot,
  renderCorePrompt,
  resolveSlots,
} from '../core-prompt.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'ppa-core-prompt-'))
const home = join(root, 'home')
const ws = join(root, 'ws')
mkdirSync(join(home, 'core'), { recursive: true })
mkdirSync(join(ws, '.dsh', 'core'), { recursive: true })
const files = {
  persona: join(home, 'core', 'persona.md'),
  user: join(home, 'core', 'user.md'),
  prefs: join(home, 'core', 'prefs.md'),
  memory: join(ws, '.dsh', 'core', 'memory.md'),
  agents: join(ws, 'AGENTS.md'),
}
writeFileSync(files.persona, 'PERSONA-LINE {{not_a_variable}}\r\nsecond line')
writeFileSync(files.user, 'USER-LINE')
writeFileSync(files.prefs, 'PREFS-LINE')
writeFileSync(files.memory, 'MEMORY-LINE')
writeFileSync(files.agents, 'AGENTS-LINE')

// --- plugin metadata ---------------------------------------------------------
check('plugin name', pluginName === 'ppa-core-prompt', pluginName)
check('inject declares systemPrompt + workingDirectory',
  Array.isArray(inject) && inject.join(',') === 'systemPrompt,workingDirectory', JSON.stringify(inject))

// --- slot resolution ---------------------------------------------------------
const all = resolveSlots({ dshHome: home, cwd: ws })
check('five slots with cwd', all.length === 5, String(all.length))
check('slot order = persona,user,prefs,memory,agents',
  all.map((s) => s.key).join(',') === 'persona,user,prefs,memory,agents', all.map((s) => s.key).join(','))
check('workspace memory path is <cwd>/.dsh/core/memory.md', all[3].path === join(ws, '.dsh', 'core', 'memory.md'), all[3].path)
check('workspace AGENTS path is <cwd>/AGENTS.md', all[4].path === join(ws, 'AGENTS.md'), all[4].path)
check('no cwd → three user-level slots only',
  resolveSlots({ dshHome: home }).map((s) => s.key).join(',') === 'persona,user,prefs')

// --- render: all five present ------------------------------------------------
const full = renderCorePrompt({ dshHome: home, cwd: ws })
check('renders all five labels', ['persona', 'user', 'prefs', 'memory', 'AGENTS'].every((l) => full.includes(l)))
check('renders every slot body', ['PERSONA-LINE', 'USER-LINE', 'PREFS-LINE', 'MEMORY-LINE', 'AGENTS-LINE'].every((t) => full.includes(t)))
check('slot bodies keep order (persona before agents)',
  full.indexOf('PERSONA-LINE') < full.indexOf('AGENTS-LINE'))
check('CRLF normalized to LF', !full.includes('\r'), 'found CR')
check('literal {{not_a_variable}} preserved verbatim', full.includes('{{not_a_variable}}'))

// --- render: missing + empty slots are skipped, never throw ------------------
rmSync(files.prefs)
writeFileSync(files.memory, '   \n  ')
const partial = renderCorePrompt({ dshHome: home, cwd: ws })
check('missing prefs skipped', !partial.includes('prefs —'))
check('whitespace-only memory skipped', !partial.includes('MEMORY-LINE') && !partial.includes('memory —'))
check('remaining slots still render', partial.includes('PERSONA-LINE') && partial.includes('AGENTS-LINE'))

// --- render: nothing readable → empty string (registry drops empty sections) --
const none = renderCorePrompt({ dshHome: join(root, 'nope'), cwd: join(root, 'nope-ws') })
check('all slots missing → empty string', none === '', JSON.stringify(none))

// --- render: unreadable slot → marker, not a throw ---------------------------
mkdirSync(files.prefs) // a directory where a file is expected → EISDIR / EPERM
const broken = renderCorePrompt({ dshHome: home, cwd: ws })
check('unreadable slot emits [unreadable: …] marker', broken.includes('[unreadable:'), broken.slice(0, 200))
check('other slots still render despite one failure', broken.includes('PERSONA-LINE'))
rmSync(files.prefs, { recursive: true })

// --- truncation --------------------------------------------------------------
const big = join(root, 'big.md')
writeFileSync(big, 'x'.repeat(MAX_SLOT_CHARS + 500))
const truncated = readSlot({ key: 'big', path: big })
check('oversized slot is truncated with marker',
  truncated.state === 'ok' && truncated.text.includes('[truncated: original ') && truncated.text.length < MAX_SLOT_CHARS + 100,
  String(truncated.text?.length))
const small = readSlot({ key: 'big', path: big }, 10)
check('custom cap honoured', small.text.startsWith('xxxxxxxxxx\n[truncated'), small.text.slice(0, 40))

// --- apply(): registers one dynamic section ----------------------------------
process.env.DSH_HOME = home // the provider resolves user-level slots from DSH_HOME
writeFileSync(files.memory, 'MEMORY-LINE')
writeFileSync(files.prefs, 'PREFS-LINE')
const sections = []
const logs = []
const session = { header: { id: 's-1', cwd: ws } }
const ctx = {
  logger: { warn: (m) => logs.push(String(m)) },
  effect: (fn, label) => { fn(); sections.push({ label }) },
  systemPrompt: {
    getSectionOrder: (n) => (n === 'DEPLOYMENT_PERSONA_PREFIX' ? 0 : 999),
    section: (spec) => { sections.push(spec); return () => {} },
  },
  workingDirectory: { get: (s) => (s === session ? ws : '/elsewhere') },
}
apply(ctx)
const spec = sections.find((s) => s && s.name === SECTION_NAME)
check('registers exactly one section named ppa:core-files', sections.filter((s) => s && s.name).length === 1, JSON.stringify(sections.map((s) => s?.name)))
check('section order = persona-prefix + offset', spec?.order === SECTION_ORDER_OFFSET, String(spec?.order))
check('section sets interpolate:false', spec?.interpolate === false, String(spec?.interpolate))
check('section text is a provider function', typeof spec?.text === 'function')

// provider: session cwd comes from workingDirectory.get(session)
writeFileSync(files.prefs, 'PREFS-BACK')
const t1 = spec.text({ agent: { session } })
check('provider renders workspace slots via workingDirectory', t1.includes('MEMORY-LINE') && t1.includes('AGENTS-LINE'))

// provider: re-read on every assembly (change file → call again → new content)
writeFileSync(files.memory, 'MEMORY-UPDATED')
const t2 = spec.text({ agent: { session } })
check('provider re-reads on each assembly', t2.includes('MEMORY-UPDATED') && !t2.includes('MEMORY-LINE'))

// provider: no agent → user-level slots only
const t3 = spec.text({})
check('provider without agent → user-level only', t3.includes('PERSONA-LINE') && !t3.includes('MEMORY-UPDATED') && !t3.includes('AGENTS-LINE'))

// provider: workingDirectory.get throwing must not break assembly
const ctxThrow = { ...ctx, workingDirectory: { get: () => { throw new Error('boom') } } }
const sectionsThrow = []
apply({ ...ctxThrow, systemPrompt: { getSectionOrder: () => 0, section: (s) => { sectionsThrow.push(s); return () => {} } } })
const specThrow = sectionsThrow[0]
const t4 = specThrow.text({ agent: { session } })
check('workingDirectory failure falls back to session.header.cwd', t4.includes('MEMORY-UPDATED'), t4.slice(0, 120))

rmSync(root, { recursive: true, force: true })
console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILURES: ${failures.length} :: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
