/**
 * BL-352b: Settings → Memory "Your profile" (one editable document about the user) and the review of facts that chats
 * saved on their own. Routes:
 *   GET  /api/memory/profile                 → MemoryProfileResponse
 *   PUT  /api/memory/profile {text}          → MemoryProfileResponse ('' removes it)
 *   GET  /api/memory/learned?pending=1       → MemoryLearnedResponse (newest first)
 *   POST /api/memory/learned/:id/review {action: 'keep' | 'profile'}
 * Editing / forgetting a learned fact reuses PATCH / DELETE /api/memory/:id (an edit counts as reviewed).
 */
import { learnedFacts, loadMemories, markMemoryReviewed, moveMemoryToProfile, MemoryError, PROFILE_MAX_CHARS, profileFile, readProfile, saveMemoryUndo, saveProfile, type SessionStore } from '@ode/core'
import type { Hono } from 'hono'
import type { MemoryEntry } from './protocol-memory'

export interface MemoryProfileResponse {
  text: string
  /** characters used / allowed */
  chars: number
  max: number
  path: string
  updatedAt?: string
}
/** a memory with its review time (BL-352b) */
export type ReviewedMemoryEntry = MemoryEntry & { reviewedAt?: string }
export interface LearnedFactEntry {
  memory: ReviewedMemoryEntry
  /** title of the chat it was saved in, when that chat still exists */
  chat?: string
  /** not reviewed yet */
  pending: boolean
}
export interface MemoryLearnedResponse {
  items: LearnedFactEntry[]
  /** waiting for review (over the whole list, before ?pending) */
  pending: number
  /** every fact an agent saved (same filter, before ?pending) */
  total: number
}
export interface MemoryReviewBody {
  action: 'keep' | 'profile'
}
export interface MemoryReviewResponse {
  memory?: ReviewedMemoryEntry
  /** action profile: the profile after the move */
  profile?: MemoryProfileResponse
  /** action profile: the profile already said it, so only the memory was forgotten */
  alreadyThere?: boolean
}


export function memoryProfileRoutes(app: Hono, d: { home: string; store: SessionStore; memoryChanged: () => void; via: () => 'app' }) {
  const { home, store } = d
  const view = (): MemoryProfileResponse => {
    const p = readProfile(home)
    return { text: p.text.replace(/\n$/, ''), chars: p.text.trim().length, max: PROFILE_MAX_CHARS, path: profileFile(home), ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}) }
  }
  const fail = (c: { json: (b: unknown, s: 400 | 404) => Response }, e: unknown) =>
    e instanceof MemoryError ? c.json({ error: e.message, code: e.code }, e.code === 'not-found' ? 404 : 400) : c.json({ error: (e as Error).message }, 400)
  app.get('/api/memory/profile', (c) => c.json(view()))
  app.put('/api/memory/profile', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { text?: unknown }
    if (typeof b.text !== 'string') return c.json({ error: 'text must be a string' }, 400)
    try {
      saveProfile(home, b.text)
    } catch (e) {
      return fail(c, e)
    }
    d.memoryChanged()
    return c.json(view())
  })
  app.get('/api/memory/learned', (c) => {
    const chats = new Map<string, { title?: string }>()
    for (const m of store.list()) chats.set(m.id, m.title ? { title: m.title } : {})
    const all = learnedFacts(loadMemories(home))
    const pendingOnly = c.req.query('pending') === '1'
    const items: LearnedFactEntry[] = all
      .filter((f) => !pendingOnly || f.pending)
      .map((f) => {
        const chat = f.memory.sessionId ? chats.get(f.memory.sessionId) : undefined
        return {
          memory: f.memory as ReviewedMemoryEntry,
          ...(chat?.title ? { chat: chat.title } : {}),
          pending: f.pending,
        }
      })
    return c.json({ items, pending: all.filter((f) => f.pending).length, total: all.length } satisfies MemoryLearnedResponse)
  })
  app.post('/api/memory/learned/:id/review', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<MemoryReviewBody>
    if (b.action !== 'keep' && b.action !== 'profile') return c.json({ error: 'action must be keep or profile' }, 400)
    try {
      if (b.action === 'keep') return c.json({ memory: markMemoryReviewed(home, c.req.param('id')) as ReviewedMemoryEntry } satisfies MemoryReviewResponse)
      const r = moveMemoryToProfile(home, c.req.param('id'))
      // the separate memory is gone: `agent memory undo` / Undo brings it back (the profile line stays; edit it there)
      saveMemoryUndo(home, { kind: 'forget', at: new Date().toISOString(), items: [r.forgotten], via: d.via() })
      d.memoryChanged()
      return c.json({ profile: view(), alreadyThere: r.alreadyThere } satisfies MemoryReviewResponse)
    } catch (e) {
      return fail(c, e)
    }
  })
}
