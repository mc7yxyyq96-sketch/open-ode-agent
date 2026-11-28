import type { ChatItem, ToolItem } from '@ode/client'
import type { HelperInfo } from '@ode/server'
import { t, tn } from '../i18n'
import { fmtElapsed, fmtTokens, type AgentState } from './agents'

/** Pure helpers for the background-helpers chip, popover and cards (BL-115c slice 2). */

export type HelperLike = Pick<HelperInfo, 'id' | 'agentId' | 'toolCallId' | 'role' | 'description' | 'status' | 'startedAt'> &
  Partial<Pick<HelperInfo, 'endedAt' | 'steps' | 'toolCalls' | 'inputTokens' | 'outputTokens' | 'activity' | 'steers' | 'report' | 'error' | 'model' | 'interrupted' | 'restored' | 'unread' | 'followUp'>>

const num = (id: string) => Number(/(\d+)$/.exec(id)?.[1] ?? 0)

/** The live Task card's child calls of a helper that wait on the user (answered from the popover too). */
export function helperApprovals(items: ChatItem[], h: Pick<HelperLike, 'toolCallId'>): ToolItem[] {
  for (const it of items) if (it.kind === 'tool' && it.id === h.toolCallId) return it.agent?.items.filter((c) => c.status === 'awaiting') ?? []
  return []
}

/** The state a helper shows: its own status, or "needs approval" while a child call waits on the user. */
export function helperState(h: Pick<HelperLike, 'status' | 'activity'>, awaiting = 0): AgentState {
  if (h.status === 'running') return awaiting > 0 || h.activity === 'waiting for approval' ? 'awaiting' : 'running'
  return h.status === 'stopped' ? 'interrupted' : h.status
}

/** Waiting on the user first, then running (oldest first), then the ended ones (latest end first). */
export function sortHelpers<T extends HelperLike>(list: T[], awaiting: (h: T) => number = () => 0): T[] {
  const rank = (h: T) => (helperState(h, awaiting(h)) === 'awaiting' ? 0 : h.status === 'running' ? 1 : 2)
  return [...list].sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? (Date.parse(b.endedAt ?? '') || 0) - (Date.parse(a.endedAt ?? '') || 0) : 0) || num(a.id) - num(b.id))
}

/** Core's activity words ("thinking", a tool name…) in the UI language. */
export function helperActivity(a: string | undefined): string | undefined {
  if (!a) return undefined
  switch (a) {
    case 'starting':
      return t('Starting…')
    case 'thinking':
      return t('Thinking…')
    case 'writing':
      return t('Writing the report…')
    case 'waiting for approval':
      return t('Waiting for your approval')
    case 'waiting for a writer slot':
      return t('Waiting for a free writer slot')
    case 'waiting for a sub-agent slot':
      return t('Waiting until fewer sub-agents run')
    default:
      return /^[A-Za-z_][\w.-]*$/.test(a) ? t('Running {tool}', { tool: a.replace(/^mcp__([^_]+)__/, '$1 · ') }) : a
  }
}

/**
 * BL-136: the line on a helper card that says why it stopped when Ode Agent closed, and/or that it is from an earlier
 * run (helpers do not run again after a restart). Undefined for a helper of this run that ended normally.
 */
export function helperEndNote(h: Pick<HelperLike, 'status' | 'interrupted' | 'restored'>): { text: string; tone: 'warn' | 'muted' } | undefined {
  if (h.status === 'running') return undefined
  const earlier = h.restored ? t('From an earlier run') : ''
  if (h.interrupted === 'quit') return { tone: 'warn', text: [t('Stopped when Ode Agent was closed — it won’t pick up again on its own'), earlier].filter(Boolean).join(' · ') }
  if (h.interrupted === 'crash') return { tone: 'warn', text: [t('Cut off when Ode Agent ended unexpectedly — it won’t pick up again on its own'), earlier].filter(Boolean).join(' · ') }
  return earlier ? { tone: 'muted', text: earlier } : undefined
}

/** core's report for a helper Ode Agent stopped before it wrote anything (kept in step by a test) */
export const INTERRUPTED_REPORTS = ['Stopped when Ode Agent was closed, before it finished.', 'Cut off when Ode Agent ended unexpectedly, before it finished.']

/** BL-136: the report to show — none when it only repeats why the helper stopped (the end note says that) */
export function helperShownReport(h: Pick<HelperLike, 'report' | 'interrupted'>): string {
  const r = h.report ?? ''
  return h.interrupted && INTERRUPTED_REPORTS.includes(r.trim()) ? '' : r
}

/** Run time: live while running, else start → end. */
export function helperElapsed(h: Pick<HelperLike, 'status' | 'startedAt' | 'endedAt'>, now: number): string {
  const start = Date.parse(h.startedAt)
  if (!Number.isFinite(start)) return fmtElapsed(undefined)
  const end = h.status === 'running' || !h.endedAt ? now : Date.parse(h.endedAt) || now
  return fmtElapsed(Math.max(0, end - start))
}

/** "3 calls · 4.2k tok · steered 1×" */
export function helperFacts(h: HelperLike): string[] {
  const out: string[] = []
  const calls = h.toolCalls ?? 0
  out.push(tn(calls, '{n} call', '{n} calls'))
  const tok = (h.inputTokens ?? 0) + (h.outputTokens ?? 0)
  if (tok) out.push(t('{tok} tok', { tok: fmtTokens(tok)! }))
  if (h.steers) out.push(tn(h.steers, 'steered once', 'steered {n}×'))
  return out
}

/** What the dock chip says; null when the session has no helpers. */
export function helpersChip(list: HelperLike[], awaiting: (h: HelperLike) => number = () => 0): { label: string; title: string; tone: 'live' | 'wait' | 'idle'; running: number; waiting: number } | null {
  if (!list.length) return null
  const waiting = list.filter((h) => helperState(h, awaiting(h)) === 'awaiting').length
  const running = list.filter((h) => h.status === 'running').length
  const ended = list.length - running
  const label = waiting ? tn(waiting, '{n} helper needs you', '{n} helpers need you') : running ? tn(running, '{n} helper running', '{n} helpers running') : tn(ended, '{n} helper finished', '{n} helpers finished')
  const parts = [tn(list.length, '{n} background helper', '{n} background helpers')]
  if (running) parts.push(t('{n} running', { n: running }))
  if (waiting) parts.push(t('{n} waiting on you', { n: waiting }))
  if (ended) parts.push(t('{n} finished', { n: ended }))
  return { label, title: parts.join(' · '), tone: waiting ? 'wait' : running ? 'live' : 'idle', running, waiting }
}

/**
 * Popover subtitle: "2 running · they keep going while you chat"; once all ended, whether the agent has their
 * reports yet (BL-137: restored or just-ended reports wait for the next message / step).
 */
export function helpersSub(list: HelperLike[]): string {
  const running = list.filter((h) => h.status === 'running').length
  if (running) return t('{n} running · they keep working while you chat', { n: running })
  const unread = list.filter((h) => h.unread).length
  if (!unread) return t('all finished · reports went back to the agent')
  // one report: no number (also in Chinese, where tn() would say "这 1 份报告")
  if (unread === list.length) return unread === 1 ? t('all finished · the agent hasn’t seen the report yet') : t('all finished · the agent hasn’t seen the {n} reports yet', { n: unread })
  return tn(unread, 'all finished · {n} report the agent hasn’t seen yet', 'all finished · {n} reports the agent hasn’t seen yet')
}

/** BL-137: a small "Not seen yet" tag on an ended card whose report hasn't reached the agent ('' otherwise) */
export function helperUnreadTag(h: Pick<HelperLike, 'status' | 'unread' | 'restored'>): { text: string; title: string } | undefined {
  if (h.status === 'running' || !h.unread) return undefined
  return {
    text: t('Not seen yet'),
    title: h.restored ? t('The agent gets this report with your next message') : t('The agent gets this report at its next step or with your next message'),
  }
}

/** A child call waiting on the user, in one line: "Write NOTES.md", "Bash npm test". */
export function approvalLine(c: Pick<ToolItem, 'name' | 'input'>): { tool: string; target: string } {
  const i = (c.input ?? {}) as Record<string, unknown>
  const pick = ['file_path', 'path', 'command', 'url', 'pattern'].map((k) => i[k]).find((v) => typeof v === 'string' && v.trim()) as string | undefined
  return { tool: c.name, target: pick ? pick.replace(/\s+/g, ' ').slice(0, 120) : '' }
}

/** The first lines of a report (markdown kept) and whether more is hidden. */
export function reportPreview(report: string, maxLines = 6): { text: string; more: boolean } {
  const lines = report.trim().split('\n')
  if (lines.length <= maxLines && report.length <= 600) return { text: report.trim(), more: false }
  let text = lines.slice(0, maxLines).join('\n')
  if (text.length > 600) text = text.slice(0, 600).replace(/\s+\S*$/, '') + '…'
  // don't leave a code fence open in the preview
  if ((text.match(/```/g)?.length ?? 0) % 2) text += '\n```'
  return { text, more: true }
}

/** helper id by Task call id ("h-2"), for the background tag on Task cards and Agents panel rows */
export const helperIds = <H extends Pick<HelperLike, 'id' | 'toolCallId' | 'agentId' | 'followUp'>>(list: H[]) => ({
  byCall: new Map(list.filter((h) => !h.followUp).map((h) => [h.toolCallId, h.id] as const)),
  byAgent: new Map(list.map((h) => [h.agentId, h.id] as const)),
  /** NS-c: helpers that are a sub-agent woken up with your follow-up, by the Task call that first started it */
  followUps: list.reduce((m, h) => (h.followUp ? m.set(h.toolCallId, [...(m.get(h.toolCallId) ?? []), h]) : m), new Map<string, H[]>()),
})

/**
 * BL-115c slice 3: the slim chat line for an automatic follow-up turn (or one that was skipped).
 * "Continued on its own after helper h-1 finished"
 */
export function autoContinueLine(it: { helpers: string[]; skipped?: 'limit' | 'spend' }): { text: string; tone: 'auto' | 'skip' } {
  const ids = it.helpers.join(', ')
  const n = it.helpers.length
  // SA-02: a background command (bg-N) that ended continued the chat
  if (/^bg-/.test(it.helpers[0] ?? '')) {
    if (it.skipped === 'limit') return { tone: 'skip', text: t('Background command {ids} finished — not continuing on its own after 3 automatic turns in a row. Send a message to carry on.', { ids }) }
    if (it.skipped === 'spend') return { tone: 'skip', text: t('Background command {ids} finished — not continuing on its own: today’s spending limit is reached.', { ids }) }
    return { tone: 'auto', text: t('Continued on its own after background command {ids} finished', { ids }) }
  }
  if (it.skipped === 'limit')
    return { tone: 'skip', text: tn(n, 'Helper {ids} finished — not continuing on its own after 3 automatic turns in a row. Send a message to use its report.', 'Helpers {ids} finished — not continuing on its own after 3 automatic turns in a row. Send a message to use their reports.', { ids }) }
  if (it.skipped === 'spend')
    return { tone: 'skip', text: tn(n, 'Helper {ids} finished — not continuing on its own: today’s spending limit is reached.', 'Helpers {ids} finished — not continuing on its own: today’s spending limit is reached.', { ids }) }
  return { tone: 'auto', text: tn(n, 'Continued on its own after helper {ids} finished', 'Continued on its own after helpers {ids} finished', { ids }) }
}

/** The note under the "Continue when helpers finish" switch. */
export function autoContinueNote(on: boolean): string {
  return on ? t('When the chat is idle, it reads their reports and carries on — at most 3 times in a row.') : t('Reports wait for your next message.')
}
