/**
 * AR-a 自动归档: chats nobody touched for N days (default 30) move into "Archived" by themselves — off by default.
 * Nothing is ever deleted: an archived chat keeps every message, stays searchable, comes back with one click, and an
 * auto-archived chat that gets new activity comes back by itself.
 *
 * Never archived automatically (each reason shown in the preview so the user sees why):
 *   pinned · running · queued messages · waiting on you (approval / question) · open on a screen right now ·
 *   a turn that was cut off or paused at its step limit · a chat you said to keep ("不要自动归档").
 * Sub-agent transcripts follow their parent and are never looked at on their own.
 *
 * The plan is a pure pass over the session list (no message reads), so a sweep of 10k chats takes milliseconds; the
 * server runs it at most once at startup and once a day. Settings live in the user settings file only (a cloned
 * repo's workspace settings can't switch it on).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { SessionMeta, SessionStore } from './store'
import { readSettingsText, writeSettingsJson, writeTextAtomic } from '../settings-text'

export const AUTO_ARCHIVE_DAYS = { default: 30, min: 1, max: 365 } as const
/** how many ids of the last sweep are kept for "undo this sweep" */
export const AUTO_ARCHIVE_UNDO_MAX = 5000
const DAY_MS = 86_400_000

export interface AutoArchiveSettings {
  enabled: boolean
  /** days without activity before a chat is archived */
  days: number
}

/** why an idle chat is not archived automatically */
export type ArchiveKeepReason = 'pinned' | 'running' | 'queued' | 'waiting' | 'open' | 'interrupted' | 'kept'
export const ARCHIVE_KEEP_REASONS: readonly ArchiveKeepReason[] = ['pinned', 'running', 'queued', 'waiting', 'open', 'interrupted', 'kept']

export interface ArchivePlanItem {
  id: string
  title?: string
  cwd: string
  /** last activity (messages, a restore) */
  lastActive: string
  idleDays: number
  /** only on kept chats */
  reasons?: ArchiveKeepReason[]
}

export interface ArchivePlan {
  days: number
  /** chats last active before this are idle */
  cutoff: string
  /** top-level chats looked at */
  scanned: number
  /** would be (or were) archived, longest idle first */
  archive: ArchivePlanItem[]
  /** idle long enough but kept, with the reasons */
  kept: ArchivePlanItem[]
}

/** what only the running app knows (all optional: the CLI passes what it can read from ~/.ode) */
export interface ArchiveContext {
  now: number
  days: number
  running?: ReadonlySet<string>
  waiting?: ReadonlySet<string>
  queued?: ReadonlySet<string>
  open?: ReadonlySet<string>
}

export interface AutoArchiveSweep {
  at: string
  /** what started it */
  by: 'startup' | 'daily' | 'switch' | 'manual'
  days: number
  scanned: number
  archived: number
  kept: number
  ms: number
  /** ids archived by this sweep (capped), for "undo this sweep" */
  ids: string[]
}

export interface AutoArchiveState {
  version: 1
  lastSweep?: AutoArchiveSweep
}

export function clampDays(d: unknown): number | undefined {
  if (typeof d !== 'number' || !Number.isInteger(d) || d < AUTO_ARCHIVE_DAYS.min || d > AUTO_ARCHIVE_DAYS.max) return undefined
  return d
}

const userSettings = (home: string) => path.join(home, '.ode', 'settings.json')
const stateFile = (home: string) => path.join(home, '.ode', 'auto-archive.json')

function readObject(file: string): Record<string, any> {
  if (!fs.existsSync(file)) return {}
  const parsed = JSON.parse(readSettingsText(file))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
  return parsed
}

/** the saved switch (user settings only); a broken settings file reads as off */
export function autoArchiveSettings(home: string): AutoArchiveSettings {
  let raw: any
  try {
    raw = readObject(userSettings(home)).autoArchive
  } catch {
    raw = undefined
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return { enabled: o.enabled === true, days: clampDays(o.days) ?? AUTO_ARCHIVE_DAYS.default }
}

/** save `autoArchive` in ~/.ode/settings.json (only `enabled` and `days`; anything else is refused) */
export function setAutoArchiveSettings(home: string, patch: { enabled?: unknown; days?: unknown }): AutoArchiveSettings {
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw new Error('enabled must be true or false')
  if (patch.days !== undefined && clampDays(patch.days) === undefined) throw new Error(`days must be a whole number from ${AUTO_ARCHIVE_DAYS.min} to ${AUTO_ARCHIVE_DAYS.max}`)
  const file = userSettings(home)
  const s = readObject(file)
  const cur = s.autoArchive && typeof s.autoArchive === 'object' && !Array.isArray(s.autoArchive) ? { ...s.autoArchive } : {}
  if (patch.enabled !== undefined) cur.enabled = patch.enabled
  if (patch.days !== undefined) cur.days = patch.days
  s.autoArchive = { enabled: cur.enabled === true, days: clampDays(cur.days) ?? AUTO_ARCHIVE_DAYS.default }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return s.autoArchive
}

export function readAutoArchiveState(home: string): AutoArchiveState {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(home), 'utf8'))
    if (j && j.version === 1) return { version: 1, ...(j.lastSweep && typeof j.lastSweep.at === 'string' ? { lastSweep: { ...j.lastSweep, ids: Array.isArray(j.lastSweep.ids) ? j.lastSweep.ids.filter((x: unknown) => typeof x === 'string') : [] } } : {}) }
  } catch {
    /* none yet or damaged: no sweep recorded */
  }
  return { version: 1 }
}

export function writeAutoArchiveState(home: string, st: AutoArchiveState): void {
  try {
    fs.mkdirSync(path.dirname(stateFile(home)), { recursive: true })
    writeTextAtomic(stateFile(home), JSON.stringify(st) + '\n', { mode: 0o600 })
  } catch {
    /* a full disk must not break the sweep; the next one simply runs again */
  }
}

/** the last time anything happened in the chat (a message, or you restoring it) */
export function lastActive(m: Pick<SessionMeta, 'createdAt' | 'updatedAt' | 'restoredAt'>): number {
  const a = Date.parse(m.updatedAt ?? '') || 0
  const b = Date.parse(m.createdAt ?? '') || 0
  const c = Date.parse(m.restoredAt ?? '') || 0
  return Math.max(a, b, c)
}

/** the reasons this chat is never archived automatically (empty = it may be) */
export function keepReasons(m: SessionMeta, ctx: ArchiveContext): ArchiveKeepReason[] {
  const r: ArchiveKeepReason[] = []
  if (m.pinnedAt) r.push('pinned')
  if (ctx.running?.has(m.id)) r.push('running')
  if (ctx.queued?.has(m.id)) r.push('queued')
  if (ctx.waiting?.has(m.id)) r.push('waiting')
  if (ctx.open?.has(m.id)) r.push('open')
  if (m.run || m.stepPause) r.push('interrupted')
  if (m.keepFromAutoArchive) r.push('kept')
  return r
}

/** which idle chats would be archived now, and which idle ones are kept (and why). Pure; no message reads. */
export function planAutoArchive(metas: readonly SessionMeta[], ctx: ArchiveContext): ArchivePlan {
  const days = clampDays(ctx.days) ?? AUTO_ARCHIVE_DAYS.default
  const cutoff = ctx.now - days * DAY_MS
  const archive: ArchivePlanItem[] = []
  const kept: ArchivePlanItem[] = []
  let scanned = 0
  for (const m of metas) {
    if (m.parentId) continue // sub-agent transcripts follow their parent
    scanned++
    if (m.archivedAt) continue
    const at = lastActive(m)
    if (at > cutoff) continue
    const item: ArchivePlanItem = { id: m.id, ...(m.title ? { title: m.title } : {}), cwd: m.cwd, lastActive: new Date(at).toISOString(), idleDays: Math.floor((ctx.now - at) / DAY_MS) }
    const why = keepReasons(m, ctx)
    if (why.length) kept.push({ ...item, reasons: why })
    else archive.push(item)
  }
  const byIdle = (a: ArchivePlanItem, b: ArchivePlanItem) => b.idleDays - a.idleDays || a.id.localeCompare(b.id)
  return { days, cutoff: new Date(cutoff).toISOString(), scanned, archive: archive.sort(byIdle), kept: kept.sort(byIdle) }
}

/** many meta patches at once (one transaction where the store supports it) */
function patchAll(store: SessionStore, patches: Array<[string, Partial<SessionMeta>]>): void {
  const many = (store as { updateMetaMany?(p: Array<[string, Partial<SessionMeta>]>): void }).updateMetaMany
  if (many) return many.call(store, patches)
  for (const [id, p] of patches) store.updateMeta(id, p)
}

/**
 * archive the plan's chats (marked `archivedBy: 'auto'`). Each chat is checked again right before (a chat that got a
 * message, a pin or an archive since the plan was made is left alone). Returns the ids archived.
 */
export function applyAutoArchive(store: SessionStore, plan: ArchivePlan, at = new Date().toISOString()): string[] {
  const cutoff = Date.parse(plan.cutoff)
  const want = new Set(plan.archive.map((x) => x.id))
  const patches: Array<[string, Partial<SessionMeta>]> = []
  for (const m of store.list()) {
    if (!want.has(m.id) || m.archivedAt || m.pinnedAt || m.keepFromAutoArchive || lastActive(m) > cutoff) continue
    patches.push([m.id, { archivedAt: at, archivedBy: 'auto', restoredAt: undefined }])
  }
  patchAll(store, patches)
  return patches.map(([id]) => id)
}

/** bring archived chats back (any archive, yours or automatic); the idle clock starts again from now. Returns the ids restored. */
export function restoreArchived(store: SessionStore, ids: readonly string[], at = new Date().toISOString()): string[] {
  const want = new Set(ids)
  const patches: Array<[string, Partial<SessionMeta>]> = []
  for (const m of store.list()) if (want.has(m.id) && m.archivedAt) patches.push([m.id, { archivedAt: undefined, archivedBy: undefined, restoredAt: at }])
  patchAll(store, patches)
  return patches.map(([id]) => id)
}

/** the patch that brings an auto-archived chat back when something new happens in it (undefined = nothing to do) */
export function wakePatch(m: Pick<SessionMeta, 'archivedAt' | 'archivedBy'>, at: string): Partial<SessionMeta> | undefined {
  return m.archivedAt && m.archivedBy === 'auto' ? { archivedAt: undefined, archivedBy: undefined, restoredAt: at } : undefined
}

/** chats with queued messages saved by the app (~/.ode/queues/<id>.json) */
export function queuedChats(home: string): Set<string> {
  try {
    return new Set(fs.readdirSync(path.join(home, '.ode', 'queues')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)))
  } catch {
    return new Set()
  }
}

/** one sweep: plan, archive, record it (the state file keeps the ids for "undo this sweep") */
export function runAutoArchive(store: SessionStore, home: string, ctx: Omit<ArchiveContext, 'days'> & { days?: number }, by: AutoArchiveSweep['by']): { sweep: AutoArchiveSweep; plan: ArchivePlan } {
  const t0 = performance.now()
  const days = ctx.days ?? autoArchiveSettings(home).days
  const plan = planAutoArchive(store.list(), { ...ctx, days })
  const at = new Date(ctx.now).toISOString()
  const ids = applyAutoArchive(store, plan, at)
  const sweep: AutoArchiveSweep = { at, by, days, scanned: plan.scanned, archived: ids.length, kept: plan.kept.length, ms: Math.round((performance.now() - t0) * 10) / 10, ids: ids.slice(0, AUTO_ARCHIVE_UNDO_MAX) }
  writeAutoArchiveState(home, { version: 1, lastSweep: sweep })
  return { sweep, plan }
}
