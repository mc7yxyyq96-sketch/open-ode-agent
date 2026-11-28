import { t, tmap, tn } from '../i18n'
import { historyToItems, TASK_TOOL, type ChatItem, type ToolItem } from '@ode/client'
import type { SubagentSummary } from '@ode/server'

export type AgentState = 'running' | 'awaiting' | 'done' | 'failed' | 'interrupted'

/** One sub-agent as the Agents panel lists it: live Task card data merged over what the server stored. */
export type AgentRow = {
  id: string
  toolCallId?: string
  role: string
  description: string
  /** provider/model ("mock/…" for the scripted provider) */
  model?: string
  state: AgentState
  /** epoch ms the child started (live clock, else the stored session's creation time) */
  startedAt?: number
  durationMs?: number
  tokens?: number
  costUSD?: number
  toolCalls?: number
  /** tool calls finished so far (live) */
  steps: number
  /** NS-c: times the user woke it up with a follow-up; where it runs now (a woken-up child runs as helper h-N) */
  followUps?: number
  live?: 'foreground' | 'helper'
  helper?: string
  /** NS-d: a sub-agent of a sub-agent: its level (2, 3) and the one that started it */
  depth?: number
  parentAgentId?: string
}

const taskItems = (items: ChatItem[]) => items.filter((it): it is ToolItem & { agent: NonNullable<ToolItem['agent']> } => it.kind === 'tool' && it.name === TASK_TOOL && !!it.agent)

/**
 * Every sub-agent of the open session, in the order they started: the transcript's Task cards
 * (live state, approvals) merged with the server's stored list (model, cost, children from turns
 * no longer in view). Live data wins while a child runs; stored stats fill the gaps.
 */
export function agentRows(items: ChatItem[], stored: SubagentSummary[] = []): AgentRow[] {
  const byId = new Map(stored.map((s) => [s.id, s] as const))
  const rows: AgentRow[] = []
  const seen = new Set<string>()
  for (const s of stored) {
    rows.push({
      id: s.id,
      toolCallId: s.toolCallId,
      role: s.role,
      description: s.description,
      model: s.model,
      state: s.status,
      startedAt: Date.parse(s.createdAt) || undefined,
      durationMs: s.durationMs,
      tokens: s.tokens,
      costUSD: s.costUSD,
      toolCalls: s.toolCalls,
      steps: s.toolCalls ?? 0,
      ...(s.followUps ? { followUps: s.followUps } : {}),
      ...(s.live ? { live: s.live, ...(s.helper ? { helper: s.helper } : {}) } : {}),
      ...(s.depth && s.parentAgentId ? { depth: s.depth, parentAgentId: s.parentAgentId } : {}),
    })
    seen.add(s.id)
  }
  for (const t of taskItems(items)) {
    const a = t.agent
    const s = byId.get(a.id)
    // BL-094c: an external Task asks for its own approval (the ExternalAgent run), not a child's
    const awaiting = t.status === 'awaiting' || a.items.some((c) => c.status === 'awaiting')
    const running = a.status === 'running'
    const live: AgentRow = {
      id: a.id,
      toolCallId: t.id,
      role: a.role || s?.role || String(t.input?.subagent_type ?? 'sub'),
      description: a.description || s?.description || String(t.input?.description ?? ''),
      model: a.model ?? s?.model,
      state: awaiting ? 'awaiting' : running ? 'running' : a.status,
      startedAt: a.startedAt ?? (s ? Date.parse(s.createdAt) || undefined : undefined),
      durationMs: a.durationMs ?? s?.durationMs,
      tokens: a.tokens ?? s?.tokens,
      costUSD: a.costUSD ?? s?.costUSD,
      toolCalls: a.toolCalls ?? s?.toolCalls,
      ...(s?.followUps ? { followUps: s.followUps } : {}),
      ...(s?.live ? { live: s.live, ...(s.helper ? { helper: s.helper } : {}) } : {}),
      steps: running ? a.items.filter((c) => c.status !== 'running' && c.status !== 'awaiting').length : (a.toolCalls ?? s?.toolCalls ?? a.items.length),
    }
    // NS-c: the Task card shows the first run; a woken-up child runs again as a helper (the server knows)
    if (s?.live === 'helper' && !running && !awaiting) live.state = 'running'
    if (seen.has(a.id)) rows[rows.findIndex((r) => r.id === a.id)] = live
    else rows.push(live), seen.add(a.id)
  }
  // Match the order of the Task cards in the transcript (parallel children are
  // often created in the same millisecond, so createdAt alone is ambiguous).
  const order = new Map(taskItems(items).map((t, i) => [t.agent.id, i] as const))
  // NS-d: a sub-agent's own sub-agents stay right under it (the server lists them in tree order)
  const parentOf = new Map(rows.map((r) => [r.id, r.parentAgentId] as const))
  const keyOf = (id: string): number => {
    let at: string | undefined = id
    for (let n = 0; at && n < 4; n++, at = parentOf.get(at)) if (order.has(at)) return order.get(at)!
    return -1
  }
  return rows
    .map((r, i) => ({ r, i, k: keyOf(r.id) }))
    .sort((x, y) => x.k - y.k || x.i - y.i)
    .map((x) => x.r)
}

export const isActive = (r: Pick<AgentRow, 'state'>) => r.state === 'running' || r.state === 'awaiting'

/** Run time: live while working, the recorded duration once finished. */
export function elapsedMs(r: Pick<AgentRow, 'state' | 'startedAt' | 'durationMs'>, now: number): number | undefined {
  if (isActive(r)) return r.startedAt ? Math.max(0, now - r.startedAt) : undefined
  return r.durationMs
}

/** "0.4s", "12s", "3m 05s", "1h 02m" */
export function fmtElapsed(ms: number | undefined): string {
  if (ms === undefined) return '—'
  if (ms < 10_000) return t('{s}s', { s: (ms / 1000).toFixed(1) })
  const s = Math.round(ms / 1000)
  if (s < 60) return t('{s}s', { s })
  if (s < 3600) return t('{m}m {ss}s', { m: Math.floor(s / 60), ss: String(s % 60).padStart(2, '0') })
  return t('{h}h {mm}m', { h: Math.floor(s / 3600), mm: String(Math.floor((s % 3600) / 60)).padStart(2, '0') })
}

/** "$0.0123", "<$0.0001"; undefined for free/mock runs */
export function fmtCost(usd: number | undefined): string | undefined {
  if (usd === undefined) return undefined
  if (usd > 0 && usd < 0.0001) return '<$0.0001'
  return usd >= 1 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`
}

export const fmtTokens = (n: number | undefined) => (n === undefined ? undefined : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** model id without the provider (hidden for the mock provider) */
export const shortModel = (m: string | undefined) => (!m || m.startsWith('mock/') ? undefined : m.replace(/^[a-z]+\//, ''))

export const STATE_LABEL: Record<AgentState, string> = tmap({ running: 'Running', awaiting: 'Needs approval', done: 'Done', failed: 'Failed', interrupted: 'Stopped' })

/** Header counts: "3 agents · 1 running · 1 waiting on you". */
export function agentsSummary(rows: AgentRow[]): { text: string; counts: Record<AgentState, number> } {
  const counts: Record<AgentState, number> = { running: 0, awaiting: 0, done: 0, failed: 0, interrupted: 0 }
  for (const r of rows) counts[r.state]++
  const parts = [tn(rows.length, '{n} agent', '{n} agents')]
  if (counts.running) parts.push(t('{n} running', { n: counts.running }))
  if (counts.awaiting) parts.push(t('{n} waiting on you', { n: counts.awaiting }))
  if (counts.failed) parts.push(t('{n} failed', { n: counts.failed }))
  if (counts.interrupted) parts.push(t('{n} stopped', { n: counts.interrupted }))
  if (!counts.running && !counts.awaiting && counts.done === rows.length && rows.length) parts.push(t('all done'))
  return { text: parts.join(' · '), counts }
}

/** The tab badge: active children while any run, else the total (empty when there are none). */
export function agentsBadge(rows: AgentRow[]): { n: string; live: boolean } {
  const active = rows.filter(isActive).length
  return { n: active ? `${active}/${rows.length}` : rows.length ? String(rows.length) : '', live: active > 0 }
}

/**
 * A child's stored messages as read-only transcript items. The first user message is the brief the
 * parent wrote; it is returned separately. Rewind markers are dropped (a child can't be rewound).
 */
export function childTranscript(messages: unknown[]): { brief?: string; items: ChatItem[] } {
  const { items } = historyToItems(messages as any)
  let brief: string | undefined
  const out: ChatItem[] = []
  for (const it of items) {
    if (it.kind === 'user') {
      if (brief === undefined && !out.length) {
        brief = it.text
        continue
      }
      const { index: _i, ...rest } = it
      out.push({ ...rest, text: followUpText(rest.text) })
      continue
    }
    out.push(it)
  }
  return { brief, items: out }
}

/** NS-d: the open sub-agent's parents, outermost first (for the breadcrumb) */
export function agentChain(rows: Pick<AgentRow, 'id' | 'parentAgentId'>[], id: string): string[] {
  const byId = new Map(rows.map((r) => [r.id, r] as const))
  const out: string[] = []
  for (let at = byId.get(id)?.parentAgentId; at && out.length < 3; at = byId.get(at)?.parentAgentId) out.unshift(at)
  return out
}

/** NS-c: a follow-up you sent shows as what you wrote, not core's wrapper around it */
export const followUpText = (text: string) => /^\[Follow-up from the user, who read your transcript\]\n([\s\S]*?)\n\nDo what it asks \(more work if needed\)/.exec(text)?.[1] ?? text

/** Refetch key for an open transcript: changes whenever the live child makes progress. */
export function liveKey(items: ChatItem[], id: string | undefined): string {
  if (!id) return ''
  const t = taskItems(items).find((x) => x.agent.id === id)
  if (!t) return ''
  return `${t.agent.status}:${t.agent.items.length}:${t.agent.items.filter((c) => c.status === 'done' || c.status === 'error' || c.status === 'denied').length}`
}

/** The live Task card's child calls that wait on the user (shown under the transcript so they can be answered there). */
export function awaitingChildren(items: ChatItem[], id: string | undefined): ToolItem[] {
  if (!id) return []
  return taskItems(items).find((x) => x.agent.id === id)?.agent.items.filter((c) => c.status === 'awaiting') ?? []
}

/** BL-094c: a Task run by an external CLI has no child session to open; its card in the chat is the transcript. */
export const isExternalRow = (r: Pick<AgentRow, 'model'> | undefined) => !!r?.model?.startsWith('external/')
