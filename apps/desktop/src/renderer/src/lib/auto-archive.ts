// AR-a 自动归档 on the desktop: one small store (is the panel open, on which tab) so the panel can be opened from the
// palette and the sidebar's Archived header without App.tsx wiring, plus the pure helpers the panel and tests use.
import type { SessionSummary } from '@ode/server'
import type { ArchiveKeepReason, AutoArchivePreview, AutoArchiveResponse } from '@ode/server'
import { getLocale, t, tn } from '../i18n'
import { baseName } from './paths'

export type AutoArchiveTab = 'preview' | 'archived' | 'kept'
export interface AutoArchiveUi {
  open: boolean
  tab: AutoArchiveTab
}
let state: AutoArchiveUi = { open: false, tab: 'preview' }
const subs = new Set<() => void>()
const set = (patch: Partial<AutoArchiveUi>) => {
  state = { ...state, ...patch }
  for (const f of subs) f()
}
export const autoArchiveUi = {
  get: () => state,
  subscribe(f: () => void) {
    subs.add(f)
    return () => void subs.delete(f)
  },
}
export const openAutoArchive = (tab: AutoArchiveTab = 'preview') => set({ open: true, tab })
export const closeAutoArchive = () => set({ open: false })
export const setAutoArchiveTab = (tab: AutoArchiveTab) => set({ tab })

/** quick picks for the days field (any whole number in the limits can be typed) */
export const DAY_CHOICES = [7, 14, 30, 60, 90] as const

const REASON_LABEL: Record<ArchiveKeepReason, string> = {
  pinned: 'Pinned',
  running: 'Running',
  queued: 'Queued messages',
  waiting: 'Waiting on you',
  open: 'Open right now',
  interrupted: 'Cut off — can continue',
  kept: 'You said keep',
}
/** why an idle chat stays, in the UI language */
export const reasonLabel = (r: ArchiveKeepReason) => t(REASON_LABEL[r])
export const REASON_ORDER: readonly ArchiveKeepReason[] = ['pinned', 'running', 'queued', 'waiting', 'open', 'interrupted', 'kept']

/** "闲置 45 天" */
export const idleLabel = (days: number) => tn(days, '{n} day idle', '{n} days idle')

export const shortDate = (iso: string) => new Date(iso).toLocaleString(getLocale() === 'zh-CN' ? 'zh-CN' : undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** the line under the switch */
export function statusLine(r: AutoArchiveResponse | undefined): string {
  if (!r) return t('Loading…')
  if (!r.settings.enabled) return t('Off. Nothing is archived until you turn it on.')
  const next = r.nextSweepAt ? t('next check {when}', { when: shortDate(r.nextSweepAt) }) : ''
  return [t('On: chats idle for {days} days move to Archived, at startup and once a day.', { days: r.settings.days }), next].filter(Boolean).join(' · ')
}

/** the last sweep, in one line */
export function lastSweepLine(r: AutoArchiveResponse | undefined): string | undefined {
  const s = r?.lastSweep
  if (!s) return undefined
  return t('Last tidy-up {when}: {n} archived, {k} kept · {ms} ms', { when: shortDate(s.at), n: s.archived, k: s.kept, ms: s.ms })
}

/** the preview summary */
export function previewLine(p: AutoArchivePreview): string {
  return t('Idle {days}+ days: {a} would be archived, {k} stay · {n} chats checked in {ms} ms', { days: p.days, a: p.archiveCount, k: p.keptCount, n: p.scanned, ms: p.ms })
}

/** kept-reason chips, most common first (stable order on ties) */
export function reasonChips(p: AutoArchivePreview | undefined): Array<{ reason: ArchiveKeepReason; n: number }> {
  if (!p) return []
  return REASON_ORDER.filter((r) => p.reasons[r]).map((r) => ({ reason: r, n: p.reasons[r]! })).sort((a, b) => b.n - a.n || REASON_ORDER.indexOf(a.reason) - REASON_ORDER.indexOf(b.reason))
}

/** archived chats for the Archived tab: newest archive first; `auto` = 自动归档 moved it */
export function archivedRows(list: readonly SessionSummary[]): Array<{ id: string; title: string; folder: string; at: string; auto: boolean }> {
  return list
    .filter((s) => s.archivedAt && !s.parentId)
    .map((s) => ({ id: s.id, title: s.title || t('New chat'), folder: baseName(s.cwd) || s.cwd, at: s.archivedAt!, auto: s.archivedBy === 'auto' }))
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
}

export const folderOf = (cwd: string) => baseName(cwd) || cwd
