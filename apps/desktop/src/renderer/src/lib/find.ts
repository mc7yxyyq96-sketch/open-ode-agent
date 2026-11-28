// BL-096c: session search results, find-in-session and agent:// deep links (renderer side).
// The query parser and link format are shared with core (pure module, no node imports).
import { parseSearchQuery, sessionLink, parseDeepLink, type DeepLink } from '../../../../../../packages/core/src/session/search'

import { t } from '../i18n'

export { parseSearchQuery, sessionLink, parseDeepLink, type DeepLink }

/** A snippet split into plain and highlighted parts (ranges are [start, end) and sorted). */
export function snippetParts(text: string, ranges: Array<[number, number]> = []): Array<{ text: string; hit: boolean }> {
  const out: Array<{ text: string; hit: boolean }> = []
  let at = 0
  for (const [a0, b0] of ranges) {
    const a = Math.max(at, Math.min(a0, text.length))
    const b = Math.max(a, Math.min(b0, text.length))
    if (a > at) out.push({ text: text.slice(at, a), hit: false })
    if (b > a) out.push({ text: text.slice(a, b), hit: true })
    at = b
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false })
  return out
}

/** where a sidebar hit came from, for the little role label */
export function hitWhere(h: { matchedIn?: string; match?: { role: string } }): 'you' | 'agent' | 'tool' | 'title' | 'folder' | undefined {
  if (h.matchedIn === 'title') return 'title'
  if (h.matchedIn === 'cwd') return 'folder'
  const r = h.match?.role
  return r === 'user' ? 'you' : r === 'assistant' ? 'agent' : r === 'tool' ? 'tool' : undefined
}

/** "3 matches" chip text; nothing for a single match or title/folder-only hits */
export const matchChip = (n?: number) => (n && n > 1 ? `${n > 99 ? '99+' : n} matches` : undefined)
/** just the number for the sidebar chip ("4", "99+"): no English word to strip (BL-107b) */
export const matchCount = (n?: number) => (n && n > 1 ? (n > 99 ? '99+' : String(n)) : undefined)

/** The turn (user message index) that contains stored message `index`: the last user index ≤ it. */
export function turnFor(index: number, userIndexes: number[]): number | undefined {
  let best: number | undefined
  for (const u of userIndexes) if (u <= index && (best === undefined || u > best)) best = u
  return best ?? (userIndexes.length ? Math.min(...userIndexes) : undefined)
}

/** "2 of 7", "No matches", "Searching…" */
export function findLabel(cur: number, total: number, loading?: boolean) {
  if (loading) return t('Searching…')
  if (!total) return t('No matches')
  return t('{cur} of {total}', { cur: cur + 1, total })
}

/** next/previous position, wrapping around */
export const stepMatch = (cur: number, total: number, dir: 1 | -1) => (total ? (cur + dir + total) % total : 0)

/** start at the match the user clicked (a stored index), else the first one */
export function startAt(matches: Array<{ index: number }>, index?: number) {
  if (index === undefined) return 0
  const i = matches.findIndex((m) => m.index >= index)
  return i < 0 ? Math.max(0, matches.length - 1) : i
}

/** literal terms to highlight in the transcript (exclusions are not shown) */
export const highlightTerms = (q: string) => parseSearchQuery(q).terms.filter((t) => t.trim())

// ---------- DOM: CSS Custom Highlight API ----------

/** All ranges of the terms in text nodes under `root` (case-insensitive), in document order. */
export function textRanges(root: Node, terms: string[]): Range[] {
  const needles = terms.map((t) => t.toLowerCase()).filter(Boolean)
  if (!needles.length) return []
  const out: Range[] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest('.findbar, .msg-actions, button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  })
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const low = (n.nodeValue ?? '').toLowerCase()
    const hits: Array<[number, number]> = []
    for (const t of needles) for (let i = low.indexOf(t); i >= 0; i = low.indexOf(t, i + t.length)) hits.push([i, i + t.length])
    hits.sort((a, b) => a[0] - b[0])
    let end = -1
    for (const [a, b] of hits) {
      if (a < end) continue
      const r = document.createRange()
      r.setStart(n, a)
      r.setEnd(n, b)
      out.push(r)
      end = b
    }
  }
  return out
}

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void }
const registry = (): HighlightRegistry | undefined => (globalThis as any).CSS?.highlights
const Highlight = (): (new (...r: Range[]) => unknown) | undefined => (globalThis as any).Highlight

export function paintHighlights(all: Range[], current?: Range) {
  const reg = registry()
  const H = Highlight()
  if (!reg || !H) return
  reg.set('find-hit', new H(...all.filter((r) => r !== current)))
  if (current) reg.set('find-current', new H(current))
  else reg.delete('find-current')
}

export function clearHighlights() {
  const reg = registry()
  reg?.delete('find-hit')
  reg?.delete('find-current')
}

/** the first range inside [from, to) (elements in document order); `to` undefined = to the end */
export function firstRangeBetween(ranges: Range[], from: Element | null, to: Element | null): Range | undefined {
  return ranges.find((r) => {
    const n = r.startContainer
    const afterFrom = !from || !!(from.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) || from.contains(n)
    const beforeTo = !to || !!(to.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING)
    return afterFrom && beforeTo
  })
}
