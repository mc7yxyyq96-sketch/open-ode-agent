/**
 * BL-176: pick which memories a bulk "clear" takes (terminal `agent memory clear`), without changing anything.
 * Choices match the app's Clear… panel (BL-175) plus filters the app doesn't have: a tag, "not used or changed
 * in N days", and "never recalled". Pinned memories stay unless asked.
 */
import path from 'node:path'
import type { MemoryItem } from './index'

/** here: what this folder sees (everywhere + this project) · all: every folder · everywhere: only user-wide · project: only this folder's */
export type MemoryClearWhere = 'here' | 'all' | 'everywhere' | 'project'

export interface MemoryClearOptions {
  where: MemoryClearWhere
  cwd: string
  /** every one of these tags (cleaned like tags) */
  tags?: string[]
  /** only memories not used or changed for at least this many days */
  olderThanDays?: number
  /** only memories Recall never returned */
  unused?: boolean
  /** default true */
  keepPinned?: boolean
  now?: Date
}

export interface MemoryClearPlan {
  /** what would be forgotten */
  gone: MemoryItem[]
  /** pinned memories that matched but stay */
  keptPinned: MemoryItem[]
  /** memories in the chosen place before the filters */
  inPlace: number
}

const sameFolder = (a: string, b: string) => path.resolve(a) === path.resolve(b)
const under = (project: string, cwd: string) => {
  const p = path.resolve(project)
  const c = path.resolve(cwd)
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

/** When a memory was last used or changed (newest of lastUsedAt / updatedAt / createdAt), ms since epoch. */
export function memoryLastTouched(m: MemoryItem): number {
  const t = [m.lastUsedAt, m.updatedAt, m.createdAt].map((v) => (v ? Date.parse(v) : NaN)).filter((v) => !Number.isNaN(v))
  return t.length ? Math.max(...t) : 0
}

/**
 * "30", "30d", "2w", "6m", "1y" (also 天/周/月/年) → days. Undefined for anything else, 0 or more than 100 years.
 * Months are 30 days and years 365.
 */
export function parseMemoryAge(v: string): number | undefined {
  const m = /^\s*(\d{1,5})\s*(d|day|days|w|wk|week|weeks|m|mo|month|months|y|yr|year|years|天|日|周|星期|个月|月|年)?\s*$/i.exec(v ?? '')
  if (!m) return undefined
  const n = Number(m[1])
  const u = (m[2] ?? 'd').toLowerCase()
  const per = /^(w|wk|week|weeks|周|星期)$/.test(u) ? 7 : /^(m|mo|month|months|个月|月)$/.test(u) ? 30 : /^(y|yr|year|years|年)$/.test(u) ? 365 : 1
  const days = n * per
  return days >= 1 && days <= 36_500 ? days : undefined
}

export function memoryClearPlan(items: readonly MemoryItem[], o: MemoryClearOptions): MemoryClearPlan {
  const inPlace = items.filter((m) =>
    o.where === 'all'
      ? true
      : o.where === 'everywhere'
        ? m.scope === 'user'
        : o.where === 'project'
          ? m.scope === 'project' && !!m.project && sameFolder(m.project, o.cwd)
          : m.scope === 'user' || (!!m.project && under(m.project, o.cwd)),
  )
  const tags = (o.tags ?? []).map((t) => t.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-')).filter(Boolean)
  const cutoff = o.olderThanDays ? (o.now ?? new Date()).getTime() - o.olderThanDays * 86_400_000 : undefined
  const hit = inPlace.filter(
    (m) => tags.every((t) => m.tags?.includes(t)) && (cutoff === undefined || memoryLastTouched(m) <= cutoff) && (!o.unused || !(m.uses && m.uses > 0)),
  )
  const keep = o.keepPinned !== false
  return { gone: hit.filter((m) => !(keep && m.pinned)), keptPinned: keep ? hit.filter((m) => m.pinned) : [], inPlace: inPlace.length }
}
