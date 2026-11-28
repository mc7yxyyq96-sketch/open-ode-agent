// BL-352b: Settings → Memory "Your profile" (one editable document about you) and the review of facts chats
// saved on their own. Pure, unit-tested.
import type { LearnedFactEntry } from '@ode/server'
import { t } from '../i18n'

/** the editor's state: unsaved changes, too long, characters used */
export function profileState(saved: string, draft: string, max: number): { dirty: boolean; over: boolean; count: number } {
  const count = draft.trim().length
  return { dirty: draft.trim() !== saved.trim(), over: count > max, count }
}

/** "Learned in “Fix login”" / "Learned in a chat" */
export function learnedOrigin(f: Pick<LearnedFactEntry, 'chat'>): string {
  if (f.chat) return t('Learned in “{title}”', { title: f.chat.length > 40 ? `${f.chat.slice(0, 39)}…` : f.chat })
  return t('Learned in a chat')
}

/** heading count: "3 to review · 5 learned" / "All 5 reviewed" / "" */
export function reviewSummary(pending: number, total: number): string {
  if (!total) return ''
  if (!pending) return t('All {n} reviewed', { n: total })
  return t('{p} to review · {n} learned', { p: pending, n: total })
}

/** pending ones first, then newest (the server already sends newest first) */
export function reviewOrder(items: LearnedFactEntry[]): LearnedFactEntry[] {
  return [...items.filter((f) => f.pending), ...items.filter((f) => !f.pending)]
}
