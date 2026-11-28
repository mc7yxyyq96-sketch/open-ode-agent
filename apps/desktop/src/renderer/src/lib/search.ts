// BL-106d: workspace "Search in files" panel — pure helpers (query state, highlight segments, keyboard rows, peek targets).
import type { SearchFilesResponse } from '@ode/server'
import { t, tn } from '../i18n'
import type { PeekTarget } from './file-refs'
import type { FindOpts } from './peek-tools'
import { splitDirBase } from './paths'

export interface SearchQuery {
  q: string
  regex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  include?: string
  exclude?: string
  /** BL-106e: context lines around each hit (0 = off) */
  context?: number
}

export type SearchFileRes = SearchFilesResponse['files'][number]
export type SearchLineRes = SearchFileRes['lines'][number]

/** panel state kept by App so it survives switching panels and the peek round trip */
export interface SearchState {
  query: SearchQuery
  /** include/exclude fields shown */
  filters: boolean
  /** collapsed file paths */
  collapsed: string[]
  /** selected row key (see `rowKey`) */
  sel?: string
  /** bumped to focus + select the query input */
  focus: number
}

export const emptySearch = (q: Partial<SearchQuery> = {}): SearchState => ({ query: { q: '', ...q }, filters: !!(q.include || q.exclude), collapsed: [], focus: 1 })

/** a stable key for "same search" (debounce, stale-result guard) */
export function searchKey(cwd: string, q: SearchQuery): string {
  return JSON.stringify([cwd, q.q, !!q.regex, !!q.caseSensitive, !!q.wholeWord, (q.include ?? '').trim(), (q.exclude ?? '').trim(), q.context ?? 0])
}

/** quick client-side check so a half-typed regex says "bad pattern" without a round trip (ripgrep has the final word) */
export function regexError(q: SearchQuery): string | undefined {
  if (!q.regex || !q.q) return
  try {
    // ripgrep's inline flags (`(?i)`) are not JS syntax: strip them so only clear mistakes block the search
    new RegExp(q.q.replace(/^\(\?[imsxU]+\)/, ''))
  } catch (e) {
    return (e as Error).message.replace(/^Invalid regular expression: /, '')
  }
}

export interface Seg {
  t: string
  hit?: boolean
}
/** split a result line into plain / highlighted runs (ranges may overlap or be out of order) */
export function segments(text: string, ranges: [number, number][]): Seg[] {
  const rs = ranges
    .map(([a, b]) => [Math.max(0, Math.min(a, text.length)), Math.max(0, Math.min(b, text.length))] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0])
  const out: Seg[] = []
  let at = 0
  for (const [a, b] of rs) {
    if (b <= at) continue
    const s = Math.max(a, at)
    if (s > at) out.push({ t: text.slice(at, s) })
    out.push({ t: text.slice(s, b), hit: true })
    at = b
  }
  if (at < text.length || !out.length) out.push({ t: text.slice(at) })
  return out
}


/** "14 results in 5 files" (+ "· showing the first 2000") */
export function searchSummary(r: Pick<SearchFilesResponse, 'total' | 'files' | 'truncated'>): string {
  if (!r.total) return t('No results')
  const s = t('{results} in {files}', { results: tn(r.total, '{n} result', '{n} results'), files: tn(r.files.length, '{n} file', '{n} files') })
  return r.truncated ? `${s} · ${t('stopped at the limit, narrow the search')}` : s
}

/** files that matched but are not shown, or '' */
export function skippedNote(s: SearchFilesResponse['skipped'] | undefined): string {
  if (!s) return ''
  const n = s.secret + s.denied
  if (!n) return ''
  const why = [s.secret ? t('{n} secret-looking (.env, keys)', { n: s.secret }) : '', s.denied ? t('{n} covered by a Read deny rule', { n: s.denied }) : ''].filter(Boolean).join(t(', '))
  return tn(n, '{n} file with matches not shown: {why}', '{n} files with matches not shown: {why}', { why })
}

/** "src/" + "price.ts" */
export function splitPath(p: string): { dir: string; base: string } {
  return splitDirBase(p)
}

export type Row = { kind: 'file'; key: string; path: string } | { kind: 'line'; key: string; path: string; line: number }
export const rowKey = (path: string, line?: number) => (line === undefined ? `f:${path}` : `l:${path}:${line}`)

/** the rows keyboard navigation walks (lines of collapsed files are skipped) */
export function flatRows(files: Pick<SearchFileRes, 'path' | 'lines'>[], collapsed: string[]): Row[] {
  const c = new Set(collapsed)
  const rows: Row[] = []
  for (const f of files) {
    rows.push({ kind: 'file', key: rowKey(f.path), path: f.path })
    if (!c.has(f.path)) for (const l of f.lines) rows.push({ kind: 'line', key: rowKey(f.path, l.line), path: f.path, line: l.line })
  }
  return rows
}

/** next/previous row (clamped; from nothing, down = the first line row) */
export function stepRow(rows: Row[], sel: string | undefined, dir: 1 | -1): string | undefined {
  if (!rows.length) return
  const i = sel ? rows.findIndex((r) => r.key === sel) : -1
  if (i < 0) return (dir === 1 ? (rows.find((r) => r.kind === 'line') ?? rows[0]) : rows[rows.length - 1])!.key
  return rows[Math.max(0, Math.min(rows.length - 1, i + dir))]!.key
}

export const findOpts = (q: SearchQuery): FindOpts => ({ ...(q.caseSensitive ? { caseSensitive: true } : {}), ...(q.wholeWord ? { wholeWord: true } : {}), ...(q.regex ? { regex: true } : {}) })

/** open a result in the peek: at that line (column of the first hit), F8 steps through the file's other hits, the query highlighted, "Search" back chip */
export function peekTargetFor(file: Pick<SearchFileRes, 'path' | 'lines'>, line: SearchLineRes | undefined, q: SearchQuery): PeekTarget {
  const at = line ?? file.lines[0]
  const marks = [...new Set(file.lines.map((l) => l.line))]
  return {
    path: file.path,
    ...(at ? { line: at.line, ...(at.ranges[0] ? { col: at.pre + at.ranges[0][0] + 1 } : {}) } : {}),
    ...(marks.length > 1 ? { marks, markLabel: 'match' } : {}),
    from: { kind: 'search' },
    ...(q.q ? { find: { q: q.q, opts: findOpts(q) } } : {}),
  }
}

/** the peek find bar → search panel: same text and options; one-line selections only */
export function handOff(q: string, opts: FindOpts | undefined, prev?: SearchQuery): SearchQuery {
  return { ...(prev ?? { q: '' }), q: q.split('\n')[0]!.slice(0, 500), regex: !!opts?.regex, caseSensitive: !!opts?.caseSensitive, wholeWord: !!opts?.wholeWord }
}

// ---- BL-106e: context lines around hits ----

/** choices offered when context is on (ripgrep -C) */
export const CONTEXT_CHOICES = [1, 2, 3, 5] as const
export const DEFAULT_CONTEXT = 2
const CONTEXT_KEY = 'agent.search.context'

/** remembered context setting (0 = off), so the toggle survives restarts */
export function searchContextPref(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): number {
  try {
    const n = Number(storage?.getItem(CONTEXT_KEY) ?? 0)
    return (CONTEXT_CHOICES as readonly number[]).includes(n) ? n : 0
  } catch {
    return 0
  }
}
export function setSearchContextPref(n: number, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(CONTEXT_KEY, String(n))
  } catch {}
}

export type CtxRow =
  | { kind: 'hit'; line: number; hit: SearchLineRes; indent: number }
  | { kind: 'ctx'; line: number; text: string; indent: number }
  | { kind: 'gap'; line: number; skipped: number }

/**
 * A file's hits with their context lines in line order: lines shared by two hits appear once, a `gap` row
 * marks skipped lines between blocks, and `indent` is relative to the least-indented line of the file's rows
 * (capped, so deep code still fits the narrow panel).
 */
export function contextRows(lines: SearchLineRes[], maxIndent = 12): CtxRow[] {
  const byLine = new Map<number, CtxRow>()
  for (const h of lines) {
    for (const c of [...(h.before ?? []), ...(h.after ?? [])]) if (!byLine.has(c.line)) byLine.set(c.line, { kind: 'ctx', line: c.line, text: c.text, indent: c.indent })
    byLine.set(h.line, { kind: 'hit', line: h.line, hit: h, indent: h.indent ?? 0 })
  }
  const rows = [...byLine.values()].sort((a, b) => a.line - b.line)
  const base = rows.length ? Math.min(...rows.map((r) => (r.kind === 'gap' ? 0 : r.indent))) : 0
  const out: CtxRow[] = []
  for (const r of rows) {
    const prev = out[out.length - 1]
    if (prev && r.line - prev.line > 1) out.push({ kind: 'gap', line: prev.line + 1, skipped: r.line - prev.line - 1 })
    if (r.kind !== 'gap') out.push({ ...r, indent: Math.min(maxIndent, Math.max(0, r.indent - base)) })
  }
  return out
}

// ---- BL-106e: recent searches (per folder, in localStorage) ----

export type RecentSearch = Omit<SearchQuery, 'context'>
const RECENT_KEY = 'agent.search.recent.v1'
export const MAX_RECENT = 10
const MAX_RECENT_FOLDERS = 30

const recentId = (r: RecentSearch) => JSON.stringify([r.q, !!r.regex, !!r.caseSensitive, !!r.wholeWord, (r.include ?? '').trim(), (r.exclude ?? '').trim()])

/** keep only the fields worth remembering (no empty globs, no false flags) */
export function toRecent(q: SearchQuery): RecentSearch {
  const r: RecentSearch = { q: q.q }
  if (q.regex) r.regex = true
  if (q.caseSensitive) r.caseSensitive = true
  if (q.wholeWord) r.wholeWord = true
  if (q.include?.trim()) r.include = q.include.trim()
  if (q.exclude?.trim()) r.exclude = q.exclude.trim()
  return r
}

/**
 * newest first, no duplicates; a newer search that just extends the previous newest one (typing "cart" then
 * "cartTotal" with the same options) replaces it so half-typed words don't pile up
 */
export function pushRecent(list: RecentSearch[], q: SearchQuery, max = MAX_RECENT): RecentSearch[] {
  const r = toRecent(q)
  if (!r.q.trim()) return list
  const id = recentId(r)
  let rest = list.filter((x) => recentId(x) !== id)
  const top = rest[0]
  if (top && r.q.startsWith(top.q) && recentId({ ...top, q: r.q }) === id) rest = rest.slice(1)
  return [r, ...rest].slice(0, max)
}

export function removeRecent(list: RecentSearch[], r: RecentSearch): RecentSearch[] {
  const id = recentId(r)
  return list.filter((x) => recentId(x) !== id)
}

function readAll(storage: Pick<Storage, 'getItem'> | undefined): Record<string, RecentSearch[]> {
  try {
    const v = JSON.parse(storage?.getItem(RECENT_KEY) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

export function loadRecents(cwd: string, storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): RecentSearch[] {
  const v = readAll(storage)[cwd]
  return Array.isArray(v) ? v.filter((r) => r && typeof r.q === 'string' && r.q).slice(0, MAX_RECENT) : []
}

/** save one folder's list (an empty list forgets the folder); the least recently used folders drop off past 30 */
export function saveRecents(cwd: string, list: RecentSearch[], storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage) {
  try {
    const all = readAll(storage)
    delete all[cwd]
    const next: Record<string, RecentSearch[]> = list.length ? { [cwd]: list.slice(0, MAX_RECENT) } : {}
    for (const [k, v] of Object.entries(all).slice(0, MAX_RECENT_FOLDERS - 1)) next[k] = v
    storage?.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {}
}

/** the option badges shown next to a recent query */
export function recentBadges(r: RecentSearch): string[] {
  return [r.caseSensitive && 'Aa', r.wholeWord && 'ab', r.regex && '.*', r.include && `+${r.include}`, r.exclude && `−${r.exclude}`].filter((x): x is string => !!x)
}
