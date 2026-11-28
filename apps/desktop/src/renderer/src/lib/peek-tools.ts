// BL-106b: code peek tools — find in file, go to line, diff gutter → peek line, live refresh key. Pure helpers.
import type { DiffLine } from '@ode/client'
import { t as tr } from '../i18n'
import { normPath } from './file-refs'

export interface FindOpts {
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
}
export interface FindMatch {
  /** 1-based line */
  line: number
  /** [start, end) in UTF-16 units of that line */
  start: number
  end: number
}

export const FIND_MAX = 5000

/** every match of `query` in `lines` (document order, non-overlapping per line); bad regex → error */
export function findInLines(lines: string[], query: string, o: FindOpts = {}): { matches: FindMatch[]; error?: string; capped?: boolean } {
  if (!query) return { matches: [] }
  let re: RegExp
  try {
    const src = o.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    re = new RegExp(o.wholeWord ? `(?<![\\w$])(?:${src})(?![\\w$])` : src, o.caseSensitive ? 'gu' : 'giu')
  } catch (e) {
    return { matches: [], error: (e as Error).message.replace(/^Invalid regular expression: /, '') }
  }
  const matches: FindMatch[] = []
  for (let i = 0; i < lines.length; i++) {
    re.lastIndex = 0
    const l = lines[i]!
    for (let m = re.exec(l); m; m = re.exec(l)) {
      if (!m[0].length) {
        // an empty match (e.g. `^` or `a*`) would loop forever and paint nothing
        re.lastIndex++
        continue
      }
      matches.push({ line: i + 1, start: m.index, end: m.index + m[0].length })
      if (matches.length >= FIND_MAX) return { matches, capped: true }
    }
  }
  return { matches }
}

/** the first match at or after line `from` (wraps to the first match); -1 when there is none */
export function matchFrom(matches: FindMatch[], from = 0): number {
  if (!matches.length) return -1
  const i = matches.findIndex((m) => m.line >= from)
  return i < 0 ? 0 : i
}

export const stepFind = (cur: number, total: number, dir: 1 | -1) => (total ? (((cur < 0 ? (dir === 1 ? -1 : 0) : cur) + dir) % total + total) % total : -1)

/** "3 of 12", "No results", "5000+ results" */
export function findCount(cur: number, total: number, capped?: boolean, query?: string) {
  if (!query) return ''
  if (!total) return tr('No results')
  return tr('{cur} of {total}', { cur: cur >= 0 ? cur + 1 : '?', total: `${total}${capped ? '+' : ''}` })
}

/** Ctrl+G input: `42`, `42:7`, `:42`, `+5` / `-5` (relative to `current`), `50%`. Out-of-range lines are clamped. */
export function parseGoToLine(input: string, total: number, current = 1): { line: number; col?: number } | undefined {
  const s = input.trim().replace(/^:/, '')
  if (!s || total < 1) return undefined
  const clamp = (n: number) => Math.min(Math.max(1, Math.round(n)), total)
  let m = /^(\d+)\s*%$/.exec(s)
  if (m) return { line: clamp((Number(m[1]) / 100) * total || 1) }
  m = /^([+-])(\d+)$/.exec(s)
  if (m) return { line: clamp(current + (m[1] === '+' ? 1 : -1) * Number(m[2])) }
  m = /^(\d+)(?:[:,](\d+))?$/.exec(s)
  if (!m) return undefined
  const col = m[2] ? Number(m[2]) : undefined
  return { line: clamp(Number(m[1])), ...(col ? { col } : {}) }
}

/** hint under the go-to-line box */
export function goToHint(input: string, total: number, current = 1): string {
  if (!input.trim()) return tr('Line 1–{total} · :line:col · +n / −n · n%', { total })
  const t = parseGoToLine(input, total, current)
  return t ? (t.col ? tr('Go to line {line}, column {col}', { line: t.line, col: t.col }) : tr('Go to line {line}', { line: t.line })) : tr('Type a line number')
}

/**
 * The line in the file on disk for diff row `i`. Added and context rows carry the new number; a removed row
 * no longer exists, so it maps to where it was (the next kept/added row, else one after the previous one).
 */
export function diffPeekLine(lines: DiffLine[], i: number): number | undefined {
  const l = lines[i]
  if (!l || l.sign === '…' || !l.n) return undefined
  if (l.sign !== '-') return Number(l.n) || undefined
  for (let k = i + 1; k < lines.length; k++) {
    const x = lines[k]!
    if (x.sign === '…') break
    if (x.sign !== '-' && x.n) return Number(x.n) || undefined
  }
  for (let k = i - 1; k >= 0; k--) {
    const x = lines[k]!
    if (x.sign === '…') break
    if (x.sign !== '-' && x.n) return Number(x.n) + 1
  }
  return Number(l.n) || undefined
}

/** tools whose finished call changes a file on disk (input path field) */
const EDIT_TOOLS: Record<string, string> = { Edit: 'file_path', Write: 'file_path' }

/**
 * Live refresh: a key that changes each time a finished edit-like tool touched `path` (or, for tools that can touch
 * any file — RenameSymbol, Bash — each time one finishes). The peek reloads when it changes.
 */
export function editKey(items: ReadonlyArray<{ kind: string; name?: string; input?: any; status?: unknown; id?: string }>, path: string | undefined, cwd?: string): string {
  if (!path) return ''
  const want = normPath(path, cwd)
  let n = 0
  let last = ''
  for (const it of items) {
    if (it.kind !== 'tool' || it.status !== 'done' || !it.name) continue
    const field = EDIT_TOOLS[it.name]
    const hit = field ? typeof it.input?.[field] === 'string' && normPath(it.input[field], cwd) === want : it.name === 'RenameSymbol' || it.name === 'MoveFile' || it.name === 'Bash'
    if (hit) (n++, (last = it.id ?? String(n)))
  }
  return n ? `${n}:${last}` : ''
}

/** one tick per matching line on the scroll rail (percent from the top) */
export function railMarks(matches: FindMatch[], total: number, cur: number): Array<{ line: number; top: number; current: boolean }> {
  const curLine = matches[cur]?.line
  const seen = new Map<number, { line: number; top: number; current: boolean }>()
  for (const m of matches) if (!seen.has(m.line)) seen.set(m.line, { line: m.line, top: total > 1 ? ((m.line - 1) / (total - 1)) * 100 : 0, current: m.line === curLine })
  return [...seen.values()]
}

/* ---------------------------------------------------------------- BL-106c: Git panel / review dialog / outside edits */

/**
 * Line `line` of the index (a staged diff's new side) → the same line in the working tree, through the unstaged diff
 * (index → working tree). `exact: false` when that line itself was changed or removed in the working tree; the result
 * is then the nearest line where it would be.
 */
export function mapIndexLine(unstagedDiff: string, line: number): { line: number; exact: boolean } {
  let shift = 0
  for (const h of hunks(unstagedDiff)) {
    if (line < h.oldStart) break
    if (line >= h.oldStart + h.oldLen) {
      shift += h.newLen - h.oldLen
      continue
    }
    // inside this hunk: walk it
    let o = h.oldStart
    let n = h.newStart
    for (const row of h.rows) {
      if (row === ' ') {
        if (o === line) return { line: n, exact: true }
        o++, n++
      } else if (row === '-') {
        if (o === line) return { line: Math.max(1, n), exact: false }
        o++
      } else n++
    }
    return { line: Math.max(1, n), exact: false }
  }
  return { line: Math.max(1, line + shift), exact: true }
}

function hunks(diff: string) {
  const out: { oldStart: number; oldLen: number; newStart: number; newLen: number; rows: string[] }[] = []
  let cur: (typeof out)[number] | undefined
  for (const raw of diff.split('\n')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw)
    if (h) {
      const oldLen = h[2] === undefined ? 1 : Number(h[2])
      const newLen = h[4] === undefined ? 1 : Number(h[4])
      // an empty side ("-3,0") names the line *before* the hunk
      cur = { oldStart: Number(h[1]) + (oldLen ? 0 : 1), oldLen, newStart: Number(h[3]) + (newLen ? 0 : 1), newLen, rows: [] }
      out.push(cur)
      continue
    }
    if (!cur) continue
    if (raw.startsWith('diff --git ')) cur = undefined
    else if (raw[0] === ' ' || raw[0] === '-' || raw[0] === '+') cur.rows.push(raw[0])
  }
  return out
}

/** a path relative to the repo root (git status) → relative to the session folder (what the peek reads), `/`-separated */
export function repoToCwd(root: string, cwd: string, p: string): string {
  const split = (x: string) => x.replace(/\\/g, '/').split('/')
  const resolve = (parts: string[]) => {
    const out: string[] = []
    for (const x of parts) {
      if (!x || x === '.') continue
      if (x === '..') out.pop()
      else out.push(x)
    }
    return out
  }
  const abs = resolve([...split(root), ...split(p)])
  const c = resolve(split(cwd))
  const ci = /^[a-z]:$/i.test(abs[0] ?? '') // windows drive letters / paths compare case-insensitively
  const eq = (a?: string, b?: string) => (ci ? a?.toLowerCase() === b?.toLowerCase() : a === b)
  let k = 0
  while (k < abs.length && k < c.length && eq(abs[k], c[k])) k++
  return [...c.slice(k).map(() => '..'), ...abs.slice(k)].join('/') || '.'
}

/** the Git panel gutter: which working-tree line to peek for row `i` of a staged or unstaged diff */
export function gitPeekLine(lines: DiffLine[], i: number, staged: boolean, unstagedDiff?: string): { line: number; note?: string } | undefined {
  const l = diffPeekLine(lines, i)
  if (!l) return undefined
  if (!staged || unstagedDiff === undefined || !unstagedDiff.trim()) return { line: l }
  const m = mapIndexLine(unstagedDiff, l)
  return m.exact
    ? { line: m.line, ...(m.line !== l ? { note: tr('Staged line {staged} is line {line} in the working tree (unstaged edits moved it).', { staged: l, line: m.line }) } : {}) }
    : { line: m.line, note: tr('Staged line {staged} was changed again in the working tree; showing where it is now.', { staged: l }) }
}

/** a note for peeking from the review dialog: an older turn's line numbers may not match the file now */
export function reviewPeekNote(scope: 'turn' | 'session' | 'tree', shownIndex: number | undefined, latestIndex: number | undefined): string | undefined {
  if (scope !== 'turn' || shownIndex === undefined || latestIndex === undefined || shownIndex === latestIndex) return undefined
  return tr('Line numbers are from an earlier turn; the file may have changed since.')
}

/** BL-106c outside edits: does a polled stat differ from what the peek shows? (missing ↔ present counts too) */
export function statChanged(shown: { mtimeMs: number; size: number } | 'missing' | undefined, now: { ok: true; mtimeMs: number; size: number } | { ok: false; code: string }): boolean {
  if (!shown) return false
  if (shown === 'missing') return now.ok
  if (!now.ok) return now.code === 'missing'
  return now.mtimeMs !== shown.mtimeMs || now.size !== shown.size
}

/** how often the open peek checks the file on disk (only while the window is visible) */
export const PEEK_POLL_MS = 1500
