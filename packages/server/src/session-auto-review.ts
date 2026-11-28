// BL-270c: Auto-review on / off for a session (read from the user setting on every call) and the since-start counts.
import { loadSettings, type SessionOptions } from '@ode/core'

const byHome = new Map<string, { allowed: number; asked: number }>()

/** Count a finished Auto-review (per agent home, since this process started). */
export function noteChatReview(home: string, e: { allow: boolean }): void {
  const reviewed = byHome.get(home) ?? { allowed: 0, asked: 0 }
  if (e.allow) reviewed.allowed += 1
  else reviewed.asked += 1
  byHome.set(home, reviewed)
}

export function chatReviewed(home: string): { allowed: number; asked: number } | undefined {
  const reviewed = byHome.get(home)
  return reviewed && (reviewed.allowed || reviewed.asked) ? { ...reviewed } : undefined
}

/** Engine fields for Auto-review (every session). */
export function sessionReviewOpts(o: { home: string; resolveReviewModel?: (id: string) => { model: NonNullable<ReturnType<NonNullable<SessionOptions['reviewModel']>>> } }) {
  const { home } = o
  return {
    autoReview: () => loadSettings(home, home).autoReview === true,
    ...(o.resolveReviewModel ? { reviewModel: () => { const id = loadSettings(home, home).autoReviewModel; return id ? o.resolveReviewModel!(id).model : undefined } } : {}),
    onAutoReview: (e: { allow: boolean }) => noteChatReview(home, e),
  }
}
