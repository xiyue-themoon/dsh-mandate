// ppa-summary-abort — abort_on_summary_failure（PPA 侧实现，2026-12-17 立项 · 2026-12-17 P4 补边界）
//
// 目标：上下文压缩的总结（summary）失败时**硬停本轮**，不静默继续。
//
// dsh 侧事实（侦察读数，均为源包行号）：
//   · compaction-basic 没有失败策略开关（src/config.ts:71-137 只有 auto/maxTokens/thresholdRatio/
//     retain*/compactionRetries/maxOverflowRetries/summarization*/modelPolicies）
//   · 默认 fail-open：agent/pre-step 的 step 压缩失败 → `logger.warn('step compaction failed: …;
//     continuing the turn')` 后照常 next()（src/index.ts:186）；overflow 恢复失败同样 `return next()`
//     （index.ts:260-262）
//   · 唯一硬失败分支只有「模型切换时压缩失败 → MODEL_SWITCH_COMPACTION_FAILED」（index.ts:205-214）
//   · 扩展点：waterfall `compaction/summary-error`（调用点 compaction-basic/src/index.ts:484-490；
//     类型 compaction/src/index.ts:106，签名 (error, agent, sourceEventSeqs, signal) => boolean）
//     返回 true 的语义是「已恢复，重试 summarize」（compaction-basic/src/region.ts:406
//     `if (!dependencies.recover(...)) throw error`，然后 loop 重新 prepare）——不是要用的语义
//   · 硬停的可用口：`agent/pre-step` 返回 `{ kind: 'reject' }`
//     （core/agent/src/runtime-types.ts:139-142；消费点 core/agent-loop/src/agent.ts:314 → turnEnds blocked）
//
// 实现（两步，不改官方包）：
//   1) 监听 `compaction/summary-error`：只标记该 session，**不**认领恢复（放行 next()）
//   2) 该 session 的下一次 `agent/pre-step`：wrap（prepend）在整条链之后检查标记 →
//      已标记则清标记并返回 `{ kind: 'reject' }`（本轮 blocked）
//
// P4 边界补全（2026-12-17）：
//   ① manual `/compact` 路径：`compactNow()` 走同一 `regionDependencies()`（index.ts:436-478），
//      所以 summary-error 也会到我们这里。但 /compact 是宿主 command，失败时 command-compact
//      已把 ManualCompactionError 转成 UI 可见的 error text（command-compact/src/index.ts:25-58）
//      —— **不需要也不应该**再让下一步被 reject（用户会莫名其妙被拦）。判定办法：summary-error
//      时 agent.status !== 'running'（manual compaction 在 runMaintenance 里跑，status 回 'idle'；
//      agent.ts:157-159）⇒ 记为 manual，不设标记。
//   ② reject 后用户文案：`turn/end` reason.kind='blocked' 在 UI 里不渲染任何失败行
//      （client ui-chat conversation-nodes/turn-error.ts:48 注释原话「blocked … have no failure row」）
//      ⇒ 在返回 reject 之前往 session 里 append 一条 user/message 通知（source.kind='ppa-summary-abort'，
//      v4 格式校验只要求 source.kind 为非空字符串且不是 'plugin'：session-format-v3-to-v4/src/message-sources.ts:10-19）。
//      该通知进 surface，UI 以用户消息显示；下一轮模型也能读到原因。

import { randomUUID } from 'node:crypto'

export const name = 'ppa-summary-abort'
export const inject = []

/** session id -> 最近一次 summary 失败信息 */
const flagged = new Map()

/** User-facing notice appended when the step is rejected. */
export function noticeText(detail) {
  const reason = String(detail || '').trim().slice(0, 200)
  return [
    '⚠️ 本轮已中止：上下文压缩的总结失败（abort_on_summary_failure）。',
    '为避免在未更新的上下文上继续，助手没有回答上一条消息。',
    '可以直接重发上一条消息重试；会话历史仍可用。',
    ...(reason ? [`失败原因：${reason}`] : []),
  ].join('\n')
}

/** One-line account shown on the collapsed context row (form:'notice' → source.summary). */
export function noticeSummary() {
  return '本轮已中止：上下文压缩总结失败 —— 重发上一条消息即可重试'
}

export function apply(ctx) {
  const log = (msg) => {
    try {
      console.log(msg)
      ctx.logger?.warn?.(msg)
    } catch {
      /* logging must never break the hook path */
    }
  }

  const agentOf = (session) => {
    try {
      const id = session?.header?.id
      if (!id) return undefined
      const agents = ctx.get?.('agents')
      return agents?.get?.(id) ?? undefined
    } catch {
      return undefined
    }
  }

  ctx.on('compaction/summary-error', (payload, next) => {
    const session = payload?.session
    const id = session?.header?.id ?? payload?.sessionId ?? ''
    const detail = payload?.error instanceof Error ? payload.error.message : String(payload?.error ?? '')
    if (id) {
      const agent = agentOf(session)
      if (agent !== undefined && agent.status !== 'running') {
        // manual /compact failure: the command already shows its own error text (see header note ①)
        log(`[PPA-SUMMARY-ABORT] manual compaction summary failed (session=${id}): ${detail} — not flagged`)
        return next()
      }
      flagged.set(id, detail)
      log(`[PPA-SUMMARY-ABORT] compaction summary failed (session=${id}): ${detail}`)
    }
    // 不认领恢复：返回 next()（默认 false）→ 错误照常抛给 compaction-basic 的 catch
    return next()
  })

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    const id = agent?.session?.header?.id ?? ''
    if (id && flagged.has(id)) {
      const detail = flagged.get(id)
      flagged.delete(id)
      log(`[PPA-SUMMARY-ABORT] step rejected after summary failure (session=${id}): ${detail}`)
      // ② user-visible notice: turn/end blocked renders no failure row by itself.
      // form:'notice' + summary makes the collapsed row carry a one-line account
      // (ui-chat ContextBody.tsx: noticeSummary → collapsed disclosure summary).
      try {
        agent.session?.append?.('user/message', {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: noticeText(detail) }],
          source: { kind: 'ppa-summary-abort', form: 'notice', summary: noticeSummary() },
        }, { surfaceOp: 'append' })
      } catch (error) {
        log(`[PPA-SUMMARY-ABORT] notice append failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      // Throw instead of returning {kind:'reject'}: a blocked turn renders NO row in the
      // UI (ui-chat turn-error.ts:48) so the user would see a normal "已完成" with no answer.
      // Throwing ends the turn with reason.kind='error' → turn-error row shows our text.
      throw new Error(noticeText(detail))
    }
    return decision
  }, { prepend: true })
}
