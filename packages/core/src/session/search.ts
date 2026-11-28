/**
 * Session search: query parsing, match ranges and snippets shared by the SQLite (FTS5) and
 * in-memory stores, plus `agent://` deep links.
 *
 * Query syntax: words and "quoted phrases" must all appear (case-insensitive) in one message, or
 * in the title / folder; `-word` or `-"phrase"` excludes messages that contain it.
 */

export interface ParsedQuery {
  terms: string[]
  exclude: string[]
}

export function parseSearchQuery(q: string): ParsedQuery {
  const terms: string[] = []
  const exclude: string[] = []
  const re = /(-?)"([^"]*)"?|(\S+)/g
  for (let m: RegExpExecArray | null; (m = re.exec(q)); ) {
    let neg = m[1] === '-'
    let t = (m[2] ?? m[3] ?? '').replace(/\s+/g, ' ').trim()
    if (m[3] && t.length > 1 && t.startsWith('-')) (neg = true), (t = t.slice(1))
    if (!t) continue
    const list = neg ? exclude : terms
    if (!list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t)
  }
  // a lone "-" or only exclusions: treat the raw text as one term so the query still finds something
  if (!terms.length && !exclude.length && q.trim()) terms.push(q.trim())
  return { terms, exclude }
}

/** FTS5 trigram needs ≥3 characters; shorter terms are matched with LIKE. */
export const FTS_MIN = 3
const chars = (s: string) => [...s].length
export const isFtsTerm = (t: string) => chars(t) >= FTS_MIN

/** An FTS5 MATCH expression of quoted phrases ANDed together (quotes doubled). */
export function ftsExpression(terms: string[]): string | undefined {
  const long = terms.filter(isFtsTerm)
  if (!long.length) return undefined
  return long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ')
}

export const likePattern = (t: string) => `%${t.replace(/[\\%_]/g, (c) => '\\' + c)}%`

/** does `text` contain every term (and none of the exclusions)? */
export function matchesAll(text: string, p: ParsedQuery): boolean {
  const low = text.toLowerCase()
  return p.terms.every((t) => low.includes(t.toLowerCase())) && !p.exclude.some((t) => low.includes(t.toLowerCase()))
}

/** sorted, merged [start, end) ranges of every occurrence of the terms */
export function matchRanges(text: string, terms: string[]): Array<[number, number]> {
  const low = text.toLowerCase()
  const out: Array<[number, number]> = []
  for (const t of terms) {
    const n = t.toLowerCase()
    if (!n) continue
    for (let i = low.indexOf(n); i >= 0; i = low.indexOf(n, i + n.length)) out.push([i, i + n.length])
  }
  out.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<[number, number]> = []
  for (const r of out) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  return merged
}

export interface Snippet {
  text: string
  /** [start, end) ranges in `text` to highlight */
  ranges: Array<[number, number]>
}

/**
 * Text around the first match, whitespace collapsed, with the match ranges re-based onto the
 * snippet (so a UI can wrap them in <mark>). About `width` characters in total either side of the
 * match: a third before it (so the hit stays visible in a clamped one/two-line row), the rest after.
 */
export function buildSnippet(text: string, terms: string[], width = 60): Snippet | undefined {
  const flat = text.replace(/\s+/g, ' ').trim()
  const all = matchRanges(flat, terms)
  if (!all.length) return undefined
  const first = all[0]!
  const lead = Math.round(width / 3)
  let start = Math.max(0, first[0] - lead)
  let end = Math.min(flat.length, first[1] + width * 2 - lead)
  // don't cut a word in half when there is a space nearby
  if (start > 0) {
    const sp = flat.indexOf(' ', start)
    if (sp >= 0 && sp < first[0] && sp - start < 10) start = sp + 1
  }
  if (end < flat.length) {
    const sp = flat.lastIndexOf(' ', end)
    if (sp > first[1] && end - sp < 12) end = sp
  }
  const pre = start > 0 ? '…' : ''
  const body = flat.slice(start, end)
  const ranges = all
    .filter(([s, e]) => s >= start && e <= end)
    .map(([s, e]) => [s - start + pre.length, e - start + pre.length] as [number, number])
  return { text: pre + body + (end < flat.length ? '…' : ''), ranges }
}

/** One message that matched, as returned with a session hit or by an in-session search. */
export interface MessageMatch {
  /** stored message index (0-based), the deep-link / jump target */
  index: number
  role: string
  snippet: string
  ranges: Array<[number, number]>
}

// ---------- deep links ----------

export const DEEP_LINK_SCHEME = 'agent'
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

export type DeepLink = { kind: 'session'; id: string; /** stored message index to scroll to */ index?: number; /** search terms to highlight */ q?: string }

/** `agent://session/<id>[?m=<index>&q=<terms>]` */
export function sessionLink(id: string, o: { index?: number; q?: string } = {}): string {
  const p = new URLSearchParams()
  if (o.index !== undefined && Number.isInteger(o.index) && o.index >= 0) p.set('m', String(o.index))
  if (o.q?.trim()) p.set('q', o.q.trim())
  const qs = p.toString()
  return `${DEEP_LINK_SCHEME}://session/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`
}

/** Parse an `agent://` URL; anything else (other schemes, bad ids, unknown hosts) is undefined. */
export function parseDeepLink(raw: string): DeepLink | undefined {
  if (typeof raw !== 'string' || raw.length > 4096) return undefined
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return undefined
  }
  if (u.protocol !== `${DEEP_LINK_SCHEME}:`) return undefined
  // agent://session/<id> parses as host "session", path "/<id>"; also accept agent:session/<id>
  const parts = (u.host ? [u.host, ...u.pathname.split('/')] : u.pathname.split('/')).filter(Boolean)
  if (parts[0] !== 'session' || parts.length !== 2) return undefined
  let id: string
  try {
    id = decodeURIComponent(parts[1]!)
  } catch {
    return undefined
  }
  if (!ID_RE.test(id)) return undefined
  const link: DeepLink = { kind: 'session', id }
  const m = u.searchParams.get('m')
  if (m !== null && /^\d{1,7}$/.test(m)) link.index = Number(m)
  const q = u.searchParams.get('q')?.trim()
  if (q) link.q = q.slice(0, 200)
  return link
}

/** the first deep link in a process argv (Windows/Linux pass it on the command line) */
export const deepLinkFromArgv = (argv: string[]) => argv.find((a) => typeof a === 'string' && a.startsWith(`${DEEP_LINK_SCHEME}://`) && !!parseDeepLink(a))
