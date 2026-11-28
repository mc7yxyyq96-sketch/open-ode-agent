// INV-7f: the whole diff of a waiting approval for the phone's full-screen viewer (GET /api/waiting/:requestId/diff).
// Core's previews (Edit / Write: `simpleDiff`; RenameSymbol / MoveFile: one block per file) are parsed into files
// and rows, and every file's rows are masked as ONE unified diff (core `redactDisplay` kind 'diff', which also hides a
// private key spread over several rows) before anything is cut into pages — so a key on a page boundary, or a key
// block across one, never shows. Pages are whole rows. Past DIFF_MAX_ROWS / DIFF_MAX_CHARS only the counts go out
// (`tooLong`: the phone says 「太长了，去电脑上看」).
import { redactDisplay } from '@ode/core'
import type { ApprovalDiffFile, ApprovalDiffResponse, ApprovalDiffRow } from './protocol-approvals'

/** rows per page */
export const DIFF_PAGE_ROWS = 400
/** above this many rows, or this many characters of preview, the phone gets the counts only */
export const DIFF_MAX_ROWS = 20_000
export const DIFF_MAX_CHARS = 1_000_000
/** one row's text is cut here (a minified line) */
export const DIFF_ROW_CHARS = 2_000
/** a card's diff shows this many rows; past it (or clipped, or several files) the card offers the full view */
export const CARD_DIFF_ROWS = 80

const ROW = /^\s*(\d+) ([+\- ]) ?(.*)$/
const GAP = /^… (\d+) unchanged lines?$/
const MORE = /^… (\d+) more diff lines?$/

export interface FullDiff {
  files: ApprovalDiffFile[]
  rows: ApprovalDiffRow[]
  add: number
  del: number
  /** row index where each change (a run of + / − rows) starts */
  changes: number[]
  chars: number
  tooLong?: true
}

const hide = (s: string) => redactDisplay(s, { kind: 'text' }).text

/** core preview → files and rows, masked; undefined when it is not a diff */
export function parseFullDiff(preview: unknown): FullDiff | undefined {
  if (typeof preview !== 'string' || !preview.includes('\n')) return undefined
  if (preview.length > DIFF_MAX_CHARS) return { files: [], rows: [], add: 0, del: 0, changes: [], chars: preview.length, tooLong: true }
  const files: (ApprovalDiffFile & { list: ApprovalDiffRow[] })[] = []
  let cur: (typeof files)[number] | undefined
  let mode: 'num' | 'plain' | undefined
  let sign: '-' | '+' = '-'
  for (const l of preview.replace(/\n$/, '').split('\n')) {
    if (l === '') {
      cur = undefined
      continue
    }
    if (cur) {
      const f = files.length - 1
      const m = mode !== 'plain' ? ROW.exec(l) : null
      const g = mode !== 'plain' ? GAP.exec(l) ?? MORE.exec(l) : null
      if (m) {
        mode = 'num'
        cur.list.push({ f, k: m[2] === '+' ? 'add' : m[2] === '-' ? 'del' : 'ctx', n: Number(m[1]), t: m[3]! })
        continue
      }
      if (g) {
        mode = 'num'
        cur.list.push({ f, k: 'gap', t: g[1]!, ...(MORE.test(l) ? { more: true as const } : {}) })
        continue
      }
      // Edit's fallback when the old text isn't in the file any more: `- old` then `+ new` (texts may span lines)
      if (mode === undefined && l.startsWith('- ')) {
        mode = 'plain'
        sign = '-'
        cur.list.push({ f, k: 'del', t: l.slice(2) })
        continue
      }
      if (mode === 'plain') {
        if (sign === '-' && l.startsWith('+ ')) {
          sign = '+'
          cur.list.push({ f, k: 'add', t: l.slice(2) })
        } else cur.list.push({ f, k: sign === '+' ? 'add' : 'del', t: l })
        continue
      }
    }
    // a line that isn't a row starts a file (its name / what happens to it)
    cur = { name: hide(l.trim()), add: 0, del: 0, rows: 0, start: 0, list: [] }
    mode = undefined
    files.push(cur)
  }
  const rows: ApprovalDiffRow[] = []
  for (const f of files) {
    // the file's rows as one unified diff, masked together (same lines out as in), then put back
    const masked = redactDisplay(f.list.map((r) => (r.k === 'add' ? '+' : r.k === 'del' ? '-' : ' ') + (r.k === 'gap' ? '' : r.t)).join('\n'), { kind: 'diff' }).text.split('\n')
    f.start = rows.length
    f.list.forEach((r, i) => {
      if (r.k !== 'gap') {
        const t = (masked[i] ?? '').slice(1)
        r.t = t.length > DIFF_ROW_CHARS ? t.slice(0, DIFF_ROW_CHARS) : t
        if (t.length > DIFF_ROW_CHARS) r.cut = true
      }
      if (r.k === 'add') f.add++
      if (r.k === 'del') f.del++
      rows.push(r)
    })
    f.rows = f.list.length
  }
  const add = files.reduce((s, f) => s + f.add, 0)
  const del = files.reduce((s, f) => s + f.del, 0)
  if (!add && !del) return undefined
  const changes: number[] = []
  rows.forEach((r, i) => {
    const p = rows[i - 1]
    if ((r.k === 'add' || r.k === 'del') && (!p || p.f !== r.f || (p.k !== 'add' && p.k !== 'del'))) changes.push(i)
  })
  const out: FullDiff = { files: files.map(({ list: _list, ...f }) => f), rows, add, del, changes, chars: preview.length }
  return rows.length > DIFF_MAX_ROWS ? { ...out, rows: [], changes: [], tooLong: true } : out
}

/** the card's line about it: offered when the card can't show it all (more rows than the card, clipped, several files) */
export function fullDiffSummary(d: FullDiff | undefined, clipped: boolean): { files: number; rows: number; add: number; del: number; tooLong?: true } | undefined {
  if (!d) return undefined
  if (!d.tooLong && !clipped && d.files.length < 2 && d.rows.length <= CARD_DIFF_ROWS) return undefined
  return { files: d.files.length, rows: d.tooLong ? 0 : d.rows.length, add: d.add, del: d.del, ...(d.tooLong ? { tooLong: true as const } : {}) }
}

/** one page of it (whole rows from `offset`) */
export function fullDiffPage(requestId: string, d: FullDiff, offset: number, limit = DIFF_PAGE_ROWS): ApprovalDiffResponse {
  const head = { requestId, files: d.files, total: d.rows.length, add: d.add, del: d.del }
  if (d.tooLong) return { ...head, total: 0, offset: 0, rows: [], changes: [], tooLong: true, limits: { rows: DIFF_MAX_ROWS, chars: DIFF_MAX_CHARS } }
  const from = Math.max(0, Math.min(Math.floor(offset) || 0, d.rows.length))
  const rows = d.rows.slice(from, from + limit)
  return { ...head, offset: from, rows, changes: d.changes, ...(from + rows.length < d.rows.length ? { next: from + rows.length } : {}) }
}

/** parsed diffs by request id (a waiting approval is asked about every 2 s; its preview doesn't change) */
const cache = new Map<string, { preview: string; d: FullDiff | undefined }>()
export function fullDiffOf(requestId: string, preview: unknown): FullDiff | undefined {
  if (typeof preview !== 'string') return undefined
  const hit = cache.get(requestId)
  if (hit && hit.preview === preview) return hit.d
  const d = parseFullDiff(preview)
  cache.set(requestId, { preview, d })
  while (cache.size > 32) cache.delete(cache.keys().next().value!)
  return d
}
