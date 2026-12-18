import fs from 'node:fs'
import { Readable } from 'node:stream'
import { imageMediaType, readUsage, toolImagesOf, userImagesOf, type Session, type SessionStore } from '@ode/core'
import type { Context } from 'hono'
import { agentTree } from './child-agent-routes'
import type { LiveSession } from './live-session'
import type { QueueItem } from './protocol'

/** Default TTL (15 minutes) before idle, non-busy LiveSessions with 0 subscribers are evicted from memory. */
export const DEFAULT_IDLE_SESSION_TTL_MS = 15 * 60_000

const inFlightEnsure = new WeakMap<LiveSession, Promise<Session>>()
const rebuildChains = new WeakMap<LiveSession, Promise<unknown>>()
const rebuildingCount = new WeakMap<LiveSession, number>()

/** Deduplicate concurrent `ensureSession(l)` calls while `l.session` is being constructed. */
export function dedupeEnsureSession(l: LiveSession, build: () => Promise<Session>): Promise<Session> {
  const existing = inFlightEnsure.get(l)
  if (existing) return existing
  const p = build().finally(() => {
    if (inFlightEnsure.get(l) === p) inFlightEnsure.delete(l)
  })
  inFlightEnsure.set(l, p)
  return p
}

/** Serialize concurrent `PATCH /api/sessions/:id` mutations that rebuild `l.session`, and let `POST /messages` await them. */
export async function withSessionRebuild<T>(l: LiveSession, fn: () => Promise<T>): Promise<T> {
  const prev = rebuildChains.get(l) ?? Promise.resolve()
  rebuildingCount.set(l, (rebuildingCount.get(l) ?? 0) + 1)
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const next = prev.then(() => gate, () => gate)
  rebuildChains.set(l, next)
  await prev.catch(() => undefined)
  try {
    return await fn()
  } finally {
    const left = (rebuildingCount.get(l) ?? 1) - 1
    if (left <= 0) {
      rebuildingCount.delete(l)
      if (rebuildChains.get(l) === next) rebuildChains.delete(l)
    } else {
      rebuildingCount.set(l, left)
    }
    release()
  }
}

export function isSessionRebuilding(l: LiveSession): boolean {
  return (rebuildingCount.get(l) ?? 0) > 0
}

export async function waitForSessionRebuild(l: LiveSession): Promise<void> {
  const p = rebuildChains.get(l)
  if (p) await p.catch(() => undefined)
}

/** Track last activity on `LiveSession`s and evict idle non-busy entries with 0 listeners after `ttlMs`. */
export function createLiveSessionEvictor(
  live: Map<string, LiveSession>,
  o: { ttlMs?: number; now?: () => number } = {},
) {
  const ttlMs = o.ttlMs ?? DEFAULT_IDLE_SESSION_TTL_MS
  const now = o.now ?? Date.now
  const touchedAt = new WeakMap<LiveSession, number>()

  const touch = (l: LiveSession | undefined) => {
    if (l) touchedAt.set(l, now())
  }

  const canEvict = (l: LiveSession, cut: number): boolean => {
    if (ttlMs <= 0) return false
    if (l.busy || l.listeners.size > 0 || l.waiting.size > 0 || l.queue.length > 0) return false
    if (l.jobs.runningCount > 0 || l.helpers.runningCount > 0 || isSessionRebuilding(l)) return false
    const last = touchedAt.get(l) ?? now()
    return last <= cut
  }

  const sweep = () => {
    if (ttlMs <= 0) return 0
    const cut = now() - ttlMs
    let evicted = 0
    for (const [id, l] of [...live]) {
      if (!canEvict(l, cut)) continue
      live.delete(id)
      evicted++
      l.closePreviews?.()
      l.autoContinue?.dispose()
      l.helperSaves?.flush()
      l.helperSaves?.dispose()
      void l.jobs.dispose().catch(() => undefined)
    }
    return evicted
  }

  return { touch, sweep }
}

export interface SessionUsageSummary {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  costUSD: number
}

interface LedgerCacheEntry {
  mtimeMs: number
  size: number
  bySession: Map<string, SessionUsageSummary>
}

const ledgerCache = new Map<string, LedgerCacheEntry>()

/** Fast cached cumulative session usage lookup from `usage.jsonl` (falling back to in-memory `l.spend` for mock/unlogged runs). */
export function sessionUsageTotals(
  usageFile: string | false | undefined,
  sessionId: string,
  liveSpend?: { inputTokens: number; outputTokens: number; costUSD?: number },
): SessionUsageSummary {
  if (typeof usageFile === 'string' && usageFile) {
    try {
      const st = fs.statSync(usageFile)
      let hit = ledgerCache.get(usageFile)
      if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        const bySession = new Map<string, SessionUsageSummary>()
        for (const r of readUsage(usageFile)) {
          if (!r.sessionId) continue
          const cur = bySession.get(r.sessionId) ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 }
          cur.inputTokens += r.inputTokens || 0
          cur.outputTokens += r.outputTokens || 0
          cur.cacheReadTokens += r.cacheReadTokens ?? 0
          cur.costUSD += typeof r.costUSD === 'number' ? r.costUSD : 0
          bySession.set(r.sessionId, cur)
        }
        hit = { mtimeMs: st.mtimeMs, size: st.size, bySession }
        ledgerCache.set(usageFile, hit)
      }
      const found = hit.bySession.get(sessionId)
      if (found) return { ...found }
    } catch {
      ledgerCache.delete(usageFile)
    }
  }
  if (liveSpend && (liveSpend.inputTokens > 0 || liveSpend.outputTokens > 0 || (liveSpend.costUSD ?? 0) > 0)) {
    return {
      inputTokens: liveSpend.inputTokens,
      outputTokens: liveSpend.outputTokens,
      cacheReadTokens: 0,
      costUSD: liveSpend.costUSD ?? 0,
    }
  }
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 }
}

/** Async bounded streaming response for `GET /api/sessions/:id/image` with fast parent/helper lookup before child fallback. */
export async function serveSessionImage(
  c: Context,
  o: {
    store: SessionStore
    live: Map<string, LiveSession>
    pendingItems: (l: LiveSession) => QueueItem[]
  },
): Promise<Response> {
  const s = o.store.get(c.req.param('id') ?? '')
  if (!s) return c.json({ error: 'not found' }, 404)
  const want = c.req.query('path') ?? ''
  if (!want) return c.json({ error: 'not an image from this session' }, 404)
  let rec: { path: string; mediaType: string } | undefined
  const scan = (messages: typeof s.messages) => {
    for (const m of messages) {
      if (m.role === 'user') rec ??= userImagesOf(m).find((i) => i.path === want)
      if (rec) return
      if (m.role !== 'tool' || !Array.isArray(m.content)) continue
      for (const p of m.content) rec ??= toolImagesOf(p).find((i) => i.path === want)
      if (rec) return
    }
  }
  scan(s.messages)
  const pl = o.live.get(s.meta.id)
  if (!rec && pl) {
    for (const q of o.pendingItems(pl)) rec ??= q.images?.find((i) => i.path === want)
    // check known helper child session IDs directly before scanning store.list()
    if (!rec) {
      for (const h of pl.helpers.list()) {
        if (rec) break
        const cid = (h as { sessionId?: string }).sessionId
        if (cid) scan(o.store.get(cid)?.messages ?? [])
      }
    }
  }
  if (!rec) {
    for (const m of agentTree(o.store.list(), s.meta.id)) {
      if (!rec) scan(o.store.get(m.id)?.messages ?? [])
    }
  }
  const mime = rec ? imageMediaType(rec.path) : undefined
  if (!rec || !mime) return c.json({ error: 'not an image from this session' }, 404)
  let st: fs.Stats
  try {
    st = await fs.promises.stat(rec.path)
    if (!st.isFile()) return c.json({ error: 'the image is no longer on disk', code: 'gone' }, 410)
  } catch {
    return c.json({ error: 'the image is no longer on disk', code: 'gone' }, 410)
  }
  const stream = Readable.toWeb(fs.createReadStream(rec.path, { highWaterMark: 64 * 1024 })) as ReadableStream
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(st.size),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
