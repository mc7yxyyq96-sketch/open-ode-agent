// Pure helpers for the rewind dialog (BL-024). Kept DOM-free so they are unit-tested in apps/desktop/test.
import type { RewindFile, RewindOptions, RewindPlan } from '@ode/core'
import { historyToItems, type AgentClient, type ChatItem } from '@ode/client'
import { t, tn } from '../i18n'
import { pathWithin } from './paths'

export type RewindMode = 'both' | 'conversation' | 'code'

export const REWIND_MODES: { id: RewindMode; label: string; hint: string }[] = [
  { id: 'both', label: 'Code + conversation', hint: 'Restore files and remove this message and everything after it' },
  { id: 'conversation', label: 'Conversation only', hint: 'Remove the messages but keep the files as they are now' },
  { id: 'code', label: 'Code only', hint: 'Restore the files but keep the conversation; the agent is told what changed' },
]

/** INV-2b/2c: a step rewind always restores code; with the conversation it also cuts the chat before the call's reply */
export const STEP_MODES: typeof REWIND_MODES = [
  { id: 'code', label: 'Code only', hint: 'Files go back to how they were just before this edit; the edits after it (also in later messages) are undone. The conversation stays and the agent is told.' },
  { id: 'both', label: 'Code + conversation', hint: 'Also cut the conversation just before the reply that made this call. The cut messages are kept, so undo brings them back.' },
]

/** INV-2c: the chat's items read again from the server (after an undo / redo or a mid-turn cut changed its messages) */
export async function reloadChatItems(client: AgentClient, id: string): Promise<ChatItem[]> {
  const d = await client.getSession(id)
  const n = d.messages.length
  const m = d.meta
  return historyToItems(d.messages as any, (m.compactions ?? []).filter((c) => c.index <= n), m.goal, m.pastGoals, (m.lessonsRecorded ?? []).filter((l) => l.index <= n), (m.lessonNotices ?? []).filter((l) => l.index <= n), (m.notRemembered ?? []).filter((l) => l.index < n)).items
}

export function modeOptions(m: RewindMode): RewindOptions {
  return { code: m !== 'conversation', conversation: m !== 'code' }
}

/** default mode: nothing to restore → conversation only; otherwise both */
export function defaultMode(p: Pick<RewindPlan, 'files'>): RewindMode {
  return p.files.some((f) => f.action !== 'unavailable' && f.action !== 'unchanged') ? 'both' : 'conversation'
}

export const FILE_BADGE: Record<RewindFile['action'], { label: string; tone: 'info' | 'danger' | 'success' | 'muted' | 'warn' }> = {
  restore: { label: 'Restore', tone: 'info' },
  delete: { label: 'Delete', tone: 'danger' },
  recreate: { label: 'Recreate', tone: 'success' },
  unchanged: { label: 'Unchanged', tone: 'muted' },
  unavailable: { label: 'Too large', tone: 'warn' },
}

/** path relative to the session folder when inside it */
export function relPath(p: string, cwd?: string): string {
  if (!cwd) return p
  const inner = pathWithin(p, cwd)
  return inner ? inner : p
}

/** INV-2a (mirrors the core): a file changed after the agent's last edit is kept unless overwriting is chosen; a deleted one is recreated */
export function willKeep(f: RewindFile, overwrite = false): boolean {
  return !!f.changedOutside && f.action !== 'recreate' && f.action !== 'unchanged' && f.action !== 'unavailable' && !overwrite
}
const restorable = (p: Pick<RewindPlan, 'files'>, overwrite: boolean) => p.files.filter((f) => f.action !== 'unavailable' && f.action !== 'unchanged' && !willKeep(f, overwrite))

/** one-line description of what confirming will do */
export function rewindSummary(p: Pick<RewindPlan, 'files' | 'messagesRemoved' | 'irreversible'>, m: RewindMode, overwrite = false): string {
  const o = modeOptions(m)
  const n = restorable(p, overwrite).length
  const kept = p.files.filter((f) => willKeep(f, overwrite)).length
  const parts: string[] = []
  if (o.code) parts.push(n ? tn(n, 'restore {n} file', 'restore {n} files') : t('no files to restore'))
  if (o.code && kept) parts.push(tn(kept, 'keep {n} file you changed', 'keep {n} files you changed'))
  if (o.conversation) parts.push(tn(p.messagesRemoved, 'remove {n} message', 'remove {n} messages'))
  else parts.push(t('keep the conversation'))
  const s = parts.join(t(', '))
  return s.charAt(0).toUpperCase() + s.slice(1) + t('.')
}

/** whether confirming would do nothing at all (e.g. code-only with no file changes) */
export function isNoop(p: Pick<RewindPlan, 'files' | 'messagesRemoved'>, m: RewindMode, overwrite = false): boolean {
  const o = modeOptions(m)
  const files = restorable(p, overwrite).length > 0
  return !(o.code && files) && !(o.conversation && p.messagesRemoved > 0)
}
