// Unit harness for ppa-summary-abort (abort_on_summary_failure, 2026-12-17 立项).
// Fake cordis ctx — no dsh process needed.
//   positive side: compaction/summary-error → next agent/pre-step returns { kind: 'reject' }
//   negative side: no summary error → pre-step passes the inner decision through untouched
//   scope: another session is not affected; the flag is single-shot (consumed once)

import { apply, name as pluginName, inject } from '../summary-abort.js'

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`PASS ${label}`)
  else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

check('plugin name', pluginName === 'ppa-summary-abort', pluginName)
check('inject is empty array', Array.isArray(inject) && inject.length === 0)

const handlers = {}
const logs = []
const agentStatus = new Map()
const ctx = {
  logger: { warn: (m) => logs.push(String(m)) },
  on: (event, fn, opts) => {
    ;(handlers[event] ??= []).push({ fn, opts })
  },
  // P4 ①：summary-error 时用 ctx.get('agents').get(id).status 判 manual(running?)；默认无该服务
  get: (name) => (name === 'agents' ? { get: (id) => (agentStatus.has(id) ? { status: agentStatus.get(id) } : undefined) } : undefined),
}
apply(ctx)

check('registers compaction/summary-error listener', (handlers['compaction/summary-error'] ?? []).length === 1)
check('registers agent/pre-step listener with prepend',
  (handlers['agent/pre-step'] ?? []).length === 1 && handlers['agent/pre-step'][0].opts?.prepend === true)
check('listens to no other event', Object.keys(handlers).sort().join(',') === 'agent/pre-step,compaction/summary-error',
  Object.keys(handlers).join(','))

/** Minimal cordis-waterfall: prepend handlers first, then registration order, then `final`. */
function run(event, payload, final) {
  const list = handlers[event] ?? []
  const ordered = [...list.filter((h) => h.opts?.prepend), ...list.filter((h) => !h.opts?.prepend)]
  let i = 0
  const next = () => {
    if (i >= ordered.length) return Promise.resolve(final(payload))
    const h = ordered[i++]
    return Promise.resolve(h.fn(payload, next))
  }
  return next()
}

/** Same as run(), but captures a thrown abort instead of rejecting. */
async function runErr(event, payload, final) {
  try {
    return { threw: false, value: await run(event, payload, final) }
  } catch (error) {
    return { threw: true, error }
  }
}

const s1 = { header: { id: 'session-1' } }
const s2 = { header: { id: 'session-2' } }
const enterDecision = { kind: 'enter', messages: [] }

// --- negative side: no summary error → untouched pass-through -----------------
const normal = await run('agent/pre-step', { agent: { session: s1 } }, () => enterDecision)
check('no summary error → enter decision passed through', normal?.kind === 'enter', JSON.stringify(normal))
check('no summary error → no log line', logs.length === 0, logs.join(' | '))

// --- positive side: summary-error → next pre-step rejected -------------------
const recover = await run('compaction/summary-error', { session: s1, error: new Error('boom') }, () => false)
check('summary-error handler does not claim recovery (returns false)', recover === false, String(recover))
check('summary-error handler logs once', logs.length === 1 && logs[0].includes('summary failed'), logs.join(' | '))

const blockedR = await runErr('agent/pre-step', { agent: { session: s1 } }, () => enterDecision)
check('after summary error → next pre-step THROWS (turn ends error)', blockedR.threw && blockedR.error instanceof Error, JSON.stringify(blockedR.threw))
check('thrown error message carries the abort copy + cause', /中止/.test(blockedR.error?.message || '') && /boom/.test(blockedR.error?.message || ''), String(blockedR.error?.message).slice(0, 80))
check('abort also logs', logs.length === 2 && logs[1].includes('step rejected'), logs.join(' | '))

// --- single-shot: flag consumed; the following step passes again ------------
const after = await run('agent/pre-step', { agent: { session: s1 } }, () => enterDecision)
check('flag is single-shot → next pre-step passes through', after?.kind === 'enter', JSON.stringify(after))

// --- scope: another session unaffected --------------------------------------
await run('compaction/summary-error', { session: s2, error: new Error('boom-s2') }, () => false)
const other = await run('agent/pre-step', { agent: { session: s1 } }, () => enterDecision)
check('other session flag does not block session-1', other?.kind === 'enter', JSON.stringify(other))
const own = await runErr('agent/pre-step', { agent: { session: s2 } }, () => enterDecision)
check('owning session is blocked', own.threw === true, JSON.stringify(own.threw))

// --- payload without session id → must not throw -----------------------------
let survived = true
try {
  await run('compaction/summary-error', { error: new Error('no-session') }, () => false)
  await run('agent/pre-step', { agent: {} }, () => enterDecision)
} catch {
  survived = false
}
check('payload without session id does not throw', survived)

// --- P4 ②: reject appends a user-visible notice -----------------------------
const appended = []
const s3 = { header: { id: 'session-3' }, append: (type, data, opts) => appended.push({ type, data, opts }) }
await run('compaction/summary-error', { session: s3, error: new Error('boom3') }, () => false)
const rej3 = await runErr('agent/pre-step', { agent: { session: s3 } }, () => enterDecision)
check('P4: abort throws and appends one user/message notice', rej3.threw && appended.length === 1 && appended[0].type === 'user/message', JSON.stringify(appended.length))
check('P4: notice source kind = ppa-summary-abort', appended[0]?.data?.source?.kind === 'ppa-summary-abort', JSON.stringify(appended[0]?.data?.source))
check('P4: notice text tells the user the turn was aborted', /中止/.test(appended[0]?.data?.content?.[0]?.text || ''), String(appended[0]?.data?.content?.[0]?.text).slice(0, 60))
check('P4: notice enters the surface as append', appended[0]?.opts?.surfaceOp === 'append', JSON.stringify(appended[0]?.opts))
check('P4: notice carries role=user + id', appended[0]?.data?.role === 'user' && typeof appended[0]?.data?.id === 'string')
check('P4: notice source form=notice with non-empty summary', appended[0]?.data?.source?.form === 'notice' && typeof appended[0]?.data?.source?.summary === 'string' && appended[0].data.source.summary.length > 0, JSON.stringify(appended[0]?.data?.source))

// --- P4 ①: manual /compact failure (agent not running) is not flagged --------
agentStatus.set('session-4', 'idle') // runMaintenance → agent.status === 'idle'
const appended4 = []
const s4 = { header: { id: 'session-4' }, append: (...a) => appended4.push(a) }
await run('compaction/summary-error', { session: s4, error: new Error('manual boom') }, () => false)
const pass4 = await run('agent/pre-step', { agent: { session: s4 } }, () => enterDecision)
check('P4: manual compaction failure does not flag → next pre-step passes', pass4?.kind === 'enter', JSON.stringify(pass4))
check('P4: manual path appends no notice', appended4.length === 0)

// --- auto compaction failure (agent running) still flags --------------------
agentStatus.set('session-5', 'running')
const s5 = { header: { id: 'session-5' } }
await run('compaction/summary-error', { session: s5, error: new Error('auto boom') }, () => false)
const rej5 = await runErr('agent/pre-step', { agent: { session: s5 } }, () => enterDecision)
check('P4: auto compaction failure (agent running) still flags/aborts', rej5.threw === true, JSON.stringify(rej5.threw))

// --- notice append throwing must not break the reject -----------------------
agentStatus.set('session-6', 'running')
const s6 = { header: { id: 'session-6' }, append: () => { throw new Error('nope') } }
await run('compaction/summary-error', { session: s6, error: new Error('boom6') }, () => false)
const rej6 = await runErr('agent/pre-step', { agent: { session: s6 } }, () => enterDecision)
check('P4: append failure still aborts', rej6.threw === true, JSON.stringify(rej6.threw))

console.log(`\nassertions: ${failures.length === 0 ? 'all ok' : `failed ${failures.length}: ${failures.join(', ')}`}`)
if (failures.length > 0) process.exit(1)
