import type { ProviderInfo, SessionDetail, WireEvent } from '@ode/server'
import { settingsFromEvent } from './settings'
import { emptyState, historyToItems, type ChatItem, type ChatState } from './state'

export interface CompactionNoticeInfo {
  status: 'done' | 'skipped' | 'busy' | 'failed'
  reason: 'auto' | 'manual'
  code?: 'nothing_to_compact' | 'turn_busy' | 'error'
  message?: string
}

/** Classify a pre-start compaction notice (when `context.compacted` / `context.compact_failed` arrives without a running divider). */
export function classifyCompactionNotice(
  e: Extract<WireEvent, { type: 'context.compacted' | 'context.compact_failed' }>,
): CompactionNoticeInfo {
  if (e.type === 'context.compacted') return { status: 'done', reason: e.reason }
  const msg = e.message ?? ''
  if (/nothing to compact/i.test(msg)) return { status: 'skipped', reason: e.reason, code: 'nothing_to_compact', message: msg }
  if (/running turn|wait for .* turn|already compacting|busy/i.test(msg)) return { status: 'busy', reason: e.reason, code: 'turn_busy', message: msg }
  return { status: 'failed', reason: e.reason, code: 'error', message: msg }
}

/** Fold `context.compacted` / `context.compact_failed` into `ChatState` (updates running divider or emits/dedupes pre-start notice). */
export function foldCompactionResult(
  st: ChatState,
  e: Extract<WireEvent, { type: 'context.compacted' | 'context.compact_failed' }>,
  makeNoticeId: () => string,
): ChatState {
  const i = st.items.map((it) => it.kind === 'compaction' && it.status === 'running').lastIndexOf(true)
  const nextContext = e.type === 'context.compacted' && st.context ? { ...st.context, tokens: e.afterTokens } : st.context
  if (i >= 0) {
    const patch: Partial<Extract<ChatItem, { kind: 'compaction' }>> =
      e.type === 'context.compacted'
        ? { status: 'done', beforeTokens: e.beforeTokens, afterTokens: e.afterTokens, messagesCompacted: e.messagesCompacted, summary: e.summary }
        : { status: 'failed', error: e.message }
    return {
      ...st,
      ...(nextContext ? { context: nextContext } : {}),
      busy: e.reason === 'manual' ? false : st.busy,
      items: st.items.map((it, j) => (j === i ? ({ ...it, ...patch } as ChatItem) : it)),
    }
  }
  const compaction = classifyCompactionNotice(e)
  const text = e.type === 'context.compact_failed' ? (e.message || 'Compaction could not start.') : 'Context compacted.'
  const tail = st.items[st.items.length - 1]
  const sameNotice =
    tail?.kind === 'notice' &&
    tail.compaction?.status === compaction.status &&
    tail.compaction?.code === compaction.code &&
    tail.text === text
  const notice: ChatItem = { kind: 'notice', id: sameNotice ? tail.id : makeNoticeId(), text, compaction }
  const items = sameNotice ? [...st.items.slice(0, -1), notice] : [...st.items, notice]
  return {
    ...st,
    ...(nextContext ? { context: nextContext } : {}),
    busy: e.reason === 'manual' ? false : st.busy,
    items,
  }
}

/** Sync `detail.context` and historical `detail.usage` onto an existing `ChatState` without disturbing other fields. */
export function syncDetailContext(state: ChatState, detail?: Pick<SessionDetail, 'context' | 'usage'> | null): ChatState {
  const ctx = detail?.context
  const nextCtx =
    ctx && (!state.context || state.context.tokens !== ctx.tokens || state.context.window !== ctx.window || state.context.threshold !== ctx.threshold)
      ? { tokens: ctx.tokens, window: ctx.window, threshold: ctx.threshold }
      : undefined
  const u = detail?.usage
  const emptyUsage = state.usage.inputTokens === 0 && state.usage.outputTokens === 0 && state.usage.cacheReadTokens === 0 && state.usage.costUSD === 0
  const nextUsage =
    u && emptyUsage && (u.inputTokens > 0 || u.outputTokens > 0 || u.cacheReadTokens > 0 || u.costUSD > 0)
      ? { inputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens, costUSD: u.costUSD }
      : undefined
  if (!nextCtx && !nextUsage) return state
  return { ...state, ...(nextCtx ? { context: nextCtx } : {}), ...(nextUsage ? { usage: nextUsage } : {}) }
}

/** Hydrate a full `ChatState` (including cold/live `detail.context`, historical `detail.usage`, and `settings`) from `SessionDetail`. */
export function hydrateStateFromDetail(detail: SessionDetail, providers?: readonly ProviderInfo[]): ChatState {
  const { items, todos } = historyToItems(
    detail.messages as Array<{ role: string; content: unknown }>,
    detail.meta.compactions ?? [],
    detail.meta.goal,
    detail.meta.pastGoals ?? [],
    detail.meta.lessonsRecorded ?? [],
    detail.meta.lessonNotices ?? [],
    detail.meta.notRemembered ?? [],
  )
  const providerId = detail.meta.model.slice(0, detail.meta.model.indexOf('/'))
  const label = providers?.find((p) => p.id === providerId)?.label
  const settings = settingsFromEvent({
    mode: detail.mode,
    model: detail.meta.model,
    ...(label ? { providerLabel: label } : {}),
    ...(detail.meta.thinking ? { thinking: detail.meta.thinking } : {}),
    memory: detail.memory,
    experience: detail.experience,
  })
  return {
    ...emptyState({
      ...(detail.context ? { context: detail.context } : {}),
      ...(detail.usage ? { usage: detail.usage } : {}),
    }),
    items,
    todos,
    busy: detail.busy,
    queue: [...detail.queue],
    jobs: [...detail.jobs],
    helpers: [...(detail.helpers ?? [])],
    settings,
    ...(detail.meta.plan ? { plan: detail.meta.plan } : {}),
    ...(detail.meta.goal ? { goal: detail.meta.goal } : {}),
    ...(detail.meta.pastGoals?.length ? { pastGoals: [...detail.meta.pastGoals] } : {}),
  }
}
