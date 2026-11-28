import type { ChatItem } from '@ode/client'
import type { SessionMeta } from '@ode/core'

/**
 * Where "Branch from here" sits on assistant answers: the last answer before each of the user's messages
 * forks at that message (everything up to the answer is kept); the final answer copies the whole
 * conversation (`null`), unless a turn is still running.
 */
export function forkPoints(items: ChatItem[], busy: boolean): Map<string, number | null> {
  const out = new Map<string, number | null>()
  let lastAnswer: string | undefined
  for (const it of items) {
    if (it.kind === 'assistant' && !it.streaming && it.text.trim()) lastAnswer = it.id
    else if (it.kind === 'user') {
      if (lastAnswer && it.index !== undefined && it.index > 0) out.set(lastAnswer, it.index)
      lastAnswer = undefined
    }
  }
  if (lastAnswer && !busy) out.set(lastAnswer, null)
  return out
}

export interface ForkOrigin {
  /** source session id (open it from the banner) */
  id: string
  title: string
  /** false when the source was deleted */
  exists: boolean
  /** "before “…”" or "after the last answer" */
  where: string
  at: string
  /** the clipped start of the message it forked before (unset: after the last answer); `first`: that was the first message */
  quote?: string
  first?: boolean
  /** INV-2e: forked from just before an edit step / into its own folder (a new attempt) */
  step?: string
  attempt?: NonNullable<SessionMeta['forkedFrom']>['attempt']
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** What the banner on a forked session says (undefined for sessions that aren't forks). */
export function forkOrigin(meta: Pick<SessionMeta, 'forkedFrom'>, sessions: Array<Pick<SessionMeta, 'id' | 'title'>>): ForkOrigin | undefined {
  const f = meta.forkedFrom
  if (!f) return undefined
  const src = sessions.find((s) => s.id === f.id)
  return {
    id: f.id,
    title: clip(src?.title || f.title || 'Untitled session', 60),
    exists: !!src,
    where: f.prompt !== undefined ? (f.index === 0 ? `before the first message “${clip(f.prompt, 48)}”` : `before “${clip(f.prompt, 48)}”`) : 'after the last answer',
    at: f.at,
    ...(f.prompt !== undefined ? { quote: clip(f.prompt, 48), ...(f.index === 0 ? { first: true } : {}) } : {}),
    ...(f.step ? { step: f.step } : {}),
    ...(f.attempt ? { attempt: f.attempt } : {}),
  }
}

/** Sidebar tooltip for a fork row. */
export const forkTooltip = (meta: Pick<SessionMeta, 'forkedFrom'>) => (meta.forkedFrom ? `Fork of “${clip(meta.forkedFrom.title || 'Untitled session', 60)}”` : undefined)
