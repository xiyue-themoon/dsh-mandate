// Unit harness for ppa-core-guard (R4 write permission: core-file writes require
// user approval; every core-write attempt leaves an audit line).
//   positive side: write/edit to each of the five slots → pre-execute returns {kind:'ask'}
//   negative side: non-core path / other tools pass through; audit writes fail-open

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  GUARDED_TOOLS,
  appendAudit,
  apply,
  auditRecord,
  coreSlotOf,
  coreSlotPaths,
  inject,
  name as pluginName,
} from '../core-guard.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'ppa-core-guard-'))
const home = join(root, 'dsh-home')
const ws = join(root, 'ws')
const auditFile = join(root, 'audit', 'core-write-audit.jsonl')

check('plugin name', pluginName === 'ppa-core-guard', pluginName)
check('inject is empty array', Array.isArray(inject) && inject.length === 0)
check('guarded tools = write + edit', [...GUARDED_TOOLS].sort().join(',') === 'edit,write', [...GUARDED_TOOLS].join(','))

// --- path matching ------------------------------------------------------------
const slots = coreSlotPaths({ dshHome: home, cwd: ws })
check('five slot paths', slots.length === 5, String(slots.length))

check('absolute user-level slot matches', coreSlotOf(join(home, 'core', 'persona.md'), { dshHome: home, cwd: ws }) !== undefined)
check('absolute workspace slot matches', coreSlotOf(join(ws, '.dsh', 'core', 'memory.md'), { dshHome: home, cwd: ws }) !== undefined)
check('relative AGENTS.md resolves against cwd', coreSlotOf('AGENTS.md', { dshHome: home, cwd: ws }) !== undefined)
check('relative .dsh/core/memory.md resolves against cwd', coreSlotOf('./.dsh/core/memory.md', { dshHome: home, cwd: ws }) !== undefined)
check('mixed separators still match', coreSlotOf(`${ws.replace(/\\/g, '/')}/AGENTS.md`, { dshHome: home, cwd: ws }) !== undefined)
check('non-core file does not match', coreSlotOf(join(ws, 'field.csv'), { dshHome: home, cwd: ws }) === undefined)
check('prefix lookalike does not match', coreSlotOf(join(ws, 'AGENTS.md.bak'), { dshHome: home, cwd: ws }) === undefined)
check('another workspace AGENTS.md does not match', coreSlotOf(join(root, 'other', 'AGENTS.md'), { dshHome: home, cwd: ws }) === undefined)
check('empty path does not match', coreSlotOf('', { dshHome: home, cwd: ws }) === undefined)

// --- apply(): two listeners + ask decision ------------------------------------
const handlers = {}
const session = { header: { id: 'sess-1', cwd: ws } }
const ctx = {
  get: () => undefined,
  on: (event, fn, opts) => { (handlers[event] ??= []).push({ fn, opts }) },
  workingDirectory: { get: (s) => (s === session ? ws : '/elsewhere') },
}
process.env.PPA_AUDIT_FILE = auditFile
process.env.DSH_HOME = home // the listeners resolve user-level slots from DSH_HOME
apply(ctx)
check('registers tools/pre-execute listener with prepend',
  (handlers['tools/pre-execute'] ?? []).length === 1 && handlers['tools/pre-execute'][0].opts?.prepend === true)
check('registers tools/post-execute listener', (handlers['tools/post-execute'] ?? []).length === 1)
check('listens to no other event', Object.keys(handlers).sort().join(',') === 'tools/post-execute,tools/pre-execute', Object.keys(handlers).join(','))

const pre = handlers['tools/pre-execute'][0].fn
const post = handlers['tools/post-execute'][0].fn
const nextAllow = async () => ({ kind: 'allow' })
const exec = (name, filePath) => ({ name, callId: 'c1', arguments: { file_path: filePath }, agent: { session } })

const askMemory = await pre(exec('write', join(ws, '.dsh', 'core', 'memory.md')), nextAllow)
check('write to memory.md → ask', askMemory?.kind === 'ask', JSON.stringify(askMemory))
check('ask reason names the slot', String(askMemory?.reason).includes('memory.md'), String(askMemory?.reason))
const askAgentsEdit = await pre(exec('edit', 'AGENTS.md'), nextAllow)
check('edit to relative AGENTS.md → ask', askAgentsEdit?.kind === 'ask', JSON.stringify(askAgentsEdit))
const askPersona = await pre(exec('write', join(home, 'core', 'persona.md')), nextAllow)
check('write to user-level persona.md → ask', askPersona?.kind === 'ask', JSON.stringify(askPersona))
const passNonCore = await pre(exec('write', join(ws, 'field.csv')), nextAllow)
check('write to non-core file → next() (allow)', passNonCore?.kind === 'allow', JSON.stringify(passNonCore))
const passPwsh = await pre({ name: 'pwsh', callId: 'c2', arguments: { command: 'echo hi' }, agent: { session } }, nextAllow)
check('pwsh not guarded (documented boundary)', passPwsh?.kind === 'allow', JSON.stringify(passPwsh))
const passRead = await pre(exec('read', join(ws, 'AGENTS.md')), nextAllow)
check('read of a core file is not guarded', passRead?.kind === 'allow', JSON.stringify(passRead))

// --- post-execute audit lines ------------------------------------------------
const nextPost = async () => ({ kind: 'accept' })
const denied = { isError: true, error: { message: 'the user rejected tool "write"', info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } }, content: [] }
const allowed = { isError: false, value: {}, content: [] }

await post(exec('write', join(ws, 'AGENTS.md')), denied, nextPost)
await post(exec('write', join(ws, 'AGENTS.md')), allowed, nextPost)
await post(exec('write', join(ws, 'field.csv')), allowed, nextPost) // non-core → no line
const lines = readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
check('three observations, two audit lines (non-core skipped)', lines.length === 2, String(lines.length))
check('denied line: outcome=denied + code', lines[0].outcome === 'denied' && lines[0].code === 'APPROVAL_REJECTED', JSON.stringify(lines[0]))
check('allowed line: outcome=allowed', lines[1].outcome === 'allowed', JSON.stringify(lines[1]))
check('audit line carries path/tool/session/callId',
  lines[0].path.endsWith('AGENTS.md') && lines[0].tool === 'write' && lines[0].session === 'sess-1' && lines[0].callId === 'c1', JSON.stringify(lines[0]))
check('audit line has ts', /^\d{4}-\d{2}-\d{2}T/.test(lines[0].ts), lines[0].ts)

const genericErr = auditRecord({ name: 'write', callId: 'c9', agent: { session } }, { isError: true, error: { message: 'disk full' } }, '/x/AGENTS.md')
check('generic write error → outcome=error (not denied)', genericErr.outcome === 'error', genericErr.outcome)

// --- audit fail-open ---------------------------------------------------------
const blocker = join(root, 'blocker')
writeFileSync(blocker, 'not a directory')
const r = appendAudit({ ts: 'x' }, { auditFile: join(blocker, 'audit.jsonl') })
check('unwritable audit path returns false, does not throw', r === false, String(r))
const okAfter = await post(exec('write', join(ws, 'AGENTS.md')), allowed, nextPost)
check('post-execute still passes through when audit fails', okAfter?.kind === 'accept', JSON.stringify(okAfter))

rmSync(root, { recursive: true, force: true })
console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILURES: ${failures.length} :: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
