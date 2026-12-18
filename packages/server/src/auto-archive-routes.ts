/**
 * 自动归档 routes and the sweep timer. Off by default; when on, chats idle for N days move into Archived, at most
 * once at startup (after a short delay, so it never slows the window opening) and once a day — never on a list read
 * or a render. Every reply is counts and titles; nothing is deleted, restore is one call, and an auto-archived chat
 * that gets a new message comes back by itself (the session stores do that).
 */
import {
  AUTO_ARCHIVE_DAYS,
  autoArchiveSettings,
  clampDays,
  planAutoArchive,
  queuedChats,
  readAutoArchiveState,
  restoreArchived,
  runAutoArchive,
  setAutoArchiveSettings,
  type ArchiveContext,
  type ArchiveKeepReason,
  type AutoArchiveSweep,
  type SessionStore,
} from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { ActivityEvent } from './protocol'
import type { AutoArchivePreview, AutoArchiveResponse } from './protocol-auto-archive'

const DAY_MS = 86_400_000
const PREVIEW_MAX = 500
const RESTORE_MAX = 500

export interface AutoArchiveDeps {
  home: string
  store: SessionStore
  live: Map<string, LiveSession>
  activityListeners?: Set<(a: ActivityEvent) => void>
  now?: () => number
  /** first sweep after start (default 45 s; 0 = no timers, tests call `sweep`) */
  startDelayMs?: number
  /** how often the daily sweep is checked for (default 1 h) */
  checkMs?: number
}

export function autoArchiveRoutes(app: Hono, d: AutoArchiveDeps) {
  const now = () => (d.now ? d.now() : Date.now())
  const context = (): Omit<ArchiveContext, 'days'> => {
    const running = new Set<string>()
    const waiting = new Set<string>()
    const open = new Set<string>()
    const queued = queuedChats(d.home)
    for (const l of d.live.values()) {
      if (l.busy) running.add(l.id)
      if (l.waiting.size) waiting.add(l.id)
      if (l.queue.some((q) => q.kind === 'queue')) queued.add(l.id)
      if (l.listeners.size || l.closePreviews) open.add(l.id)
    }
    return { now: now(), running, waiting, open, queued }
  }
  const announce = (by: 'auto' | 'restore', count: number) => {
    if (!count) return
    const e = { kind: 'archived', by, count, sessionId: '', cwd: '', at: new Date(now()).toISOString() } as ActivityEvent
    for (const f of d.activityListeners ?? []) f(e)
  }
  const sweep = (by: AutoArchiveSweep['by']) => {
    const r = runAutoArchive(d.store, d.home, context(), by)
    announce('auto', r.sweep.archived)
    return r
  }
  const view = (extra: Partial<AutoArchiveResponse> = {}): AutoArchiveResponse => {
    const settings = autoArchiveSettings(d.home)
    const last = readAutoArchiveState(d.home).lastSweep
    let archived = 0
    let autoArchived = 0
    let keptByYou = 0
    let undoable = 0
    const ids = new Set(last?.ids ?? [])
    for (const m of d.store.list()) {
      if (m.parentId) continue
      if (m.keepFromAutoArchive) keptByYou++
      if (!m.archivedAt) continue
      archived++
      if (m.archivedBy === 'auto') autoArchived++
      if (last && m.archivedBy === 'auto' && m.archivedAt === last.at && ids.has(m.id)) undoable++
    }
    const lastAt = last ? Date.parse(last.at) : 0
    return {
      settings,
      limits: { min: AUTO_ARCHIVE_DAYS.min, max: AUTO_ARCHIVE_DAYS.max, default: AUTO_ARCHIVE_DAYS.default },
      ...(last ? { lastSweep: { at: last.at, by: last.by, days: last.days, scanned: last.scanned, archived: last.archived, kept: last.kept, ms: last.ms, undoable } } : {}),
      ...(settings.enabled ? { nextSweepAt: new Date(Math.max(now(), lastAt + DAY_MS)).toISOString() } : {}),
      archived,
      autoArchived,
      keptByYou,
      ...extra,
    }
  }
  const bad = (c: any, error: string, status = 400) => c.json({ error }, status)

  app.get('/api/auto-archive', (c) => c.json(view()))

  app.put('/api/auto-archive', async (c) => {
    const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!b || typeof b !== 'object' || Array.isArray(b)) return bad(c, 'send {enabled, days}')
    const extra = Object.keys(b).filter((k) => k !== 'enabled' && k !== 'days')
    if (extra.length) return bad(c, `unknown field: ${extra[0]}`)
    const was = autoArchiveSettings(d.home)
    try {
      setAutoArchiveSettings(d.home, b)
    } catch (e: any) {
      return bad(c, e.message)
    }
    const st = autoArchiveSettings(d.home)
    // switched on (or the days changed while on): tidy up now, as the preview showed
    if (st.enabled && (!was.enabled || st.days !== was.days)) {
      const r = sweep('switch')
      return c.json(view({ swept: { archived: r.sweep.archived, kept: r.sweep.kept, ms: r.sweep.ms } }))
    }
    return c.json(view())
  })

  app.get('/api/auto-archive/preview', (c) => {
    const q = c.req.query('days')
    const days = q === undefined ? autoArchiveSettings(d.home).days : clampDays(Number(q))
    if (days === undefined) return bad(c, `days must be a whole number from ${AUTO_ARCHIVE_DAYS.min} to ${AUTO_ARCHIVE_DAYS.max}`)
    const t0 = performance.now()
    const plan = planAutoArchive(d.store.list(), { ...context(), days })
    const reasons: Partial<Record<ArchiveKeepReason, number>> = {}
    for (const k of plan.kept) for (const r of k.reasons ?? []) reasons[r] = (reasons[r] ?? 0) + 1
    return c.json({
      days: plan.days,
      cutoff: plan.cutoff,
      scanned: plan.scanned,
      archiveCount: plan.archive.length,
      keptCount: plan.kept.length,
      archive: plan.archive.slice(0, PREVIEW_MAX),
      kept: plan.kept.slice(0, PREVIEW_MAX),
      reasons,
      ms: Math.round((performance.now() - t0) * 10) / 10,
    } satisfies AutoArchivePreview)
  })

  app.post('/api/auto-archive/run', (c) => {
    if (!autoArchiveSettings(d.home).enabled) return bad(c, '自动归档 is off', 409)
    const r = sweep('manual')
    return c.json(view({ swept: { archived: r.sweep.archived, kept: r.sweep.kept, ms: r.sweep.ms } }))
  })

  // put back every chat the last sweep archived that is still archived by it
  app.post('/api/auto-archive/undo', (c) => {
    const st = readAutoArchiveState(d.home)
    const last = st.lastSweep
    if (!last) return c.json(view({ restored: 0 }))
    const ids = new Set(last.ids)
    const still = d.store.list().filter((m) => ids.has(m.id) && m.archivedBy === 'auto' && m.archivedAt === last.at).map((m) => m.id)
    const back = restoreArchived(d.store, still, new Date(now()).toISOString())
    announce('restore', back.length)
    return c.json(view({ restored: back.length }))
  })

  app.post('/api/auto-archive/restore', async (c) => {
    const b = (await c.req.json().catch(() => null)) as { ids?: unknown } | null
    const ids = b?.ids
    if (!Array.isArray(ids) || !ids.length || ids.length > RESTORE_MAX || ids.some((x) => typeof x !== 'string' || !/^[\w-]{1,128}$/.test(x))) return bad(c, `send {ids: [...]} (1-${RESTORE_MAX} chat ids)`)
    if (Object.keys(b!).some((k) => k !== 'ids')) return bad(c, 'only ids')
    const back = restoreArchived(d.store, ids as string[], new Date(now()).toISOString())
    announce('restore', back.length)
    return c.json(view({ restored: back.length }))
  })

  // "不要自动归档这个聊天" (and undo)
  app.put('/api/sessions/:id/auto-archive-keep', async (c) => {
    const id = c.req.param('id')
    const m = d.store.list().find((x) => x.id === id)
    if (!m || m.parentId) return bad(c, 'not found', 404)
    const b = (await c.req.json().catch(() => null)) as { keep?: unknown } | null
    if (!b || typeof b.keep !== 'boolean' || Object.keys(b).some((k) => k !== 'keep')) return bad(c, 'send {keep: true|false}')
    if (b.keep !== !!m.keepFromAutoArchive) d.store.updateMeta(id, { keepFromAutoArchive: b.keep ? new Date(now()).toISOString() : undefined })
    return c.json({ id, keep: b.keep })
  })

  // ---- the timer: once at startup, then once a day ----
  let first: ReturnType<typeof setTimeout> | undefined
  let tick: ReturnType<typeof setInterval> | undefined
  let closed = false
  const safe = (by: AutoArchiveSweep['by']) => {
    if (closed || !autoArchiveSettings(d.home).enabled) return
    try {
      sweep(by)
    } catch {
      /* a locked or closed store: nothing recorded, so the next check tries again */
    }
  }
  const delay = d.startDelayMs ?? 45_000
  if (delay > 0) {
    first = setTimeout(() => safe('startup'), delay)
    first.unref?.()
    tick = setInterval(() => {
      const last = readAutoArchiveState(d.home).lastSweep
      if (!last || now() - Date.parse(last.at) >= DAY_MS) safe('daily')
    }, d.checkMs ?? 3_600_000)
    tick.unref?.()
  }
  return {
    sweep,
    close() {
      closed = true
      clearTimeout(first)
      clearInterval(tick)
    },
  }
}
