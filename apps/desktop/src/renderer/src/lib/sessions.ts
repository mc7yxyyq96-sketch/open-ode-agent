import { groupByDate } from './dates'
import { t } from '../i18n'
import { chatLessonsAction } from './experience'

/** What the sidebar needs from a session row. */
export interface ListSession {
  id: string
  title?: string
  createdAt: string
  updatedAt?: string
  pinnedAt?: string
  archivedAt?: string
  busy?: boolean
  forkedFrom?: unknown
  /** BL-082: memory off for this chat (it already stays out of past chats) */
  memory?: boolean
  /** BL-184: when the user kept this chat out of past chats */
  keepOutOfPastChats?: string
  /** BL-191: this chat's own lessons switch (unset = follows the setting) */
  experience?: boolean
}

export interface SessionSection<T> {
  key: string
  label: string
  items: T[]
  /** the Archived section folds; others always show */
  collapsible?: boolean
}

const when = (s: ListSession) => s.updatedAt ?? s.createdAt

/**
 * Sidebar sections: "Pinned" (most recently pinned first), then date groups for the rest, then a
 * foldable "Archived" (newest activity first). Search hits keep the server's ranking in date groups;
 * archived hits stay there with an archived badge instead of moving to a section.
 */
export function sessionSections<T extends ListSession>(list: T[], o: { searching?: boolean; now?: number } = {}): SessionSection<T>[] {
  if (o.searching) return groupByDate(list, when, o.now).map((g) => ({ key: g.label, label: t('{day} · matches', { day: t(g.label) }), items: g.items }))
  const pinned = list.filter((s) => s.pinnedAt && !s.archivedAt).sort((a, b) => b.pinnedAt!.localeCompare(a.pinnedAt!))
  const archived = list.filter((s) => s.archivedAt).sort((a, b) => when(b).localeCompare(when(a)))
  const rest = list.filter((s) => !s.pinnedAt && !s.archivedAt)
  return [
    ...(pinned.length ? [{ key: 'pinned', label: t('Pinned'), items: pinned }] : []),
    ...groupByDate(rest, when, o.now).map((g) => ({ key: g.label, label: t(g.label), items: g.items })),
    ...(archived.length ? [{ key: 'archived', label: t('Archived'), items: archived, collapsible: true }] : []),
  ]
}

export type SessionAction = 'open' | 'rename' | 'pin' | 'unpin' | 'fork' | 'export-md' | 'export-json' | 'copy-md' | 'archive' | 'unarchive' | 'delete' | 'keep-out' | 'let-in' | 'lessons-off' | 'lessons-on'

export interface SessionActionItem {
  id: SessionAction
  label: string
  hint?: string
  section: 'session' | 'share' | 'manage'
  danger?: boolean
  disabled?: boolean
  /** why it is disabled */
  reason?: string
}

/**
 * The context menu for one session row, in display order. Deleting needs the turn to be stopped.
 */
export function sessionActions(s: ListSession, o: { active?: boolean; mod?: string; pastChats?: boolean; learning?: { memory: boolean; lessons: boolean } } = {}): SessionActionItem[] {
  const items: SessionActionItem[] = []
  if (!o.active) items.push({ id: 'open', label: 'Open', section: 'session' })
  items.push({ id: 'rename', label: 'Rename', hint: 'F2', section: 'session' })
  if (!s.archivedAt) items.push(s.pinnedAt ? { id: 'unpin', label: 'Unpin', section: 'session' } : { id: 'pin', label: 'Pin to top', section: 'session' })
  items.push({ id: 'fork', label: 'Fork into a new session', section: 'session' })
  items.push({ id: 'export-md', label: 'Export as Markdown…', section: 'share' })
  items.push({ id: 'export-json', label: 'Export as JSON…', section: 'share' })
  items.push({ id: 'copy-md', label: 'Copy as Markdown', section: 'share' })
  // BL-185: keep this chat out of what other chats can look back at (only while looking back is on)
  if (o.pastChats) {
    if (s.keepOutOfPastChats) items.push({ id: 'let-in', label: 'Let back into past chats', section: 'manage' })
    else if (s.memory === false) items.push({ id: 'keep-out', label: 'Keep out of past chats', section: 'manage', disabled: true, reason: 'Memory is off for this chat, so it already stays private' })
    else items.push({ id: 'keep-out', label: 'Keep out of past chats', section: 'manage' })
  }
  // BL-191: lessons (learned experience) for this chat only
  if (o.learning) items.push({ ...chatLessonsAction(s, o.learning), section: 'manage' })
  items.push(s.archivedAt ? { id: 'unarchive', label: 'Restore from archive', section: 'manage' } : { id: 'archive', label: 'Archive', section: 'manage' })
  items.push({ id: 'delete', label: 'Delete…', section: 'manage', danger: true, ...(s.busy ? { disabled: true, reason: 'Stop the running turn first' } : {}) })
  return items
}

/** BL-185: the lock mark on a kept-out chat in the list ("Kept out of past chats since Oct 30"); undefined when not kept out */
export function keptOutMark(s: ListSession, o: { pastChats?: boolean } = {}): string | undefined {
  if (!s.keepOutOfPastChats || s.memory === false) return
  return o.pastChats === false ? t('Kept out of past chats (looking back is off)') : t('Kept out of past chats: other chats can’t look back at it')
}

/** A rename draft cleaned up the way the server stores it; undefined when it should not be saved. */
export function cleanTitle(draft: string, current?: string): string | undefined {
  const t = draft.replace(/\s+/g, ' ').trim()
  if (!t || t.length > 200 || t === (current ?? '').trim()) return undefined
  return t
}

/** Keep a menu opened at the pointer inside the window. */
export function clampMenu(x: number, y: number, w: number, h: number, vw: number, vh: number, pad = 8): { left: number; top: number } {
  return { left: Math.max(pad, Math.min(x, vw - w - pad)), top: Math.max(pad, y + h > vh - pad ? y - h : y) }
}
