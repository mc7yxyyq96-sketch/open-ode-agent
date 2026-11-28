// BL-103: finding your way around a long diff — change blocks, next/previous change, an overview
// minimap and the "Change 3 of 8" readout. Pure functions; Diff.tsx feeds them row geometry.

/** One rendered diff row as navigation sees it: which sides changed and its line number. */
export type NavRow = { del?: boolean; add?: boolean; gap?: boolean; n?: string }

/** A run of consecutive changed rows. `start`/`end` are row indices (end exclusive). */
export type ChangeBlock = { start: number; end: number; kind: 'add' | 'del' | 'mod'; adds: number; dels: number; line?: string }

/** Contiguous changed rows form one block (a removal right before its replacement is one "mod" block). */
export function changeBlocks(rows: readonly NavRow[]): ChangeBlock[] {
  const out: ChangeBlock[] = []
  let cur: ChangeBlock | undefined
  rows.forEach((r, i) => {
    const changed = !r.gap && (r.add || r.del)
    if (!changed) {
      cur = undefined
      return
    }
    if (!cur) {
      cur = { start: i, end: i + 1, kind: 'add', adds: 0, dels: 0, line: r.n || undefined }
      out.push(cur)
    }
    cur.end = i + 1
    if (r.add) cur.adds++
    if (r.del) cur.dels++
    if (!cur.line && r.n) cur.line = r.n
    cur.kind = cur.adds && cur.dels ? 'mod' : cur.adds ? 'add' : 'del'
  })
  return out
}

/** Unified rows: one per diff line. */
export const unifiedNavRows = (lines: readonly { sign: string; n: string }[]): NavRow[] =>
  lines.map((l) => (l.sign === '…' ? { gap: true } : { add: l.sign === '+', del: l.sign === '-', n: l.n }))

/** Split rows: a row changes on the left (del), the right (add) or both. Prefer the new line number. */
export const splitNavRows = (rows: readonly { left?: { sign: string; n: string }; right?: { sign: string; n: string }; gap?: unknown }[]): NavRow[] =>
  rows.map((r) =>
    r.gap !== undefined
      ? { gap: true }
      : { del: r.left?.sign === '-', add: r.right?.sign === '+', n: (r.right?.sign === '+' ? r.right.n : undefined) || r.left?.n || r.right?.n },
  )

/** Index of the row at content offset `y`, given each row's top (ascending). */
export function rowAt(tops: readonly number[], y: number): number {
  if (!tops.length) return 0
  let lo = 0
  let hi = tops.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (tops[mid]! <= y) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Rows of context kept above a change when jumping to it. */
export const NAV_CONTEXT = 3

/**
 * Which block the reader is "at". `anchor` is the row just under the top context band. A `pin`
 * (the block we last jumped to) wins while the view hasn't been scrolled away from where the jump
 * landed — near the end of a diff the scroller can't bring the last blocks to the top, so the
 * anchor alone would never reach them.
 */
export function currentBlock(blocks: readonly ChangeBlock[], anchor: number, pin?: number): number {
  if (pin !== undefined && pin >= 0 && pin < blocks.length) return pin
  let cur = -1
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i]!.start <= anchor) cur = i
    else break
  }
  return cur
}

/** The block a next (+1) / previous (−1) jump goes to, or −1 when there is none. */
export function stepBlock(blocks: readonly ChangeBlock[], anchor: number, dir: 1 | -1, pin?: number): number {
  if (!blocks.length) return -1
  if (pin !== undefined && pin >= 0 && pin < blocks.length) {
    const t = pin + dir
    return t >= 0 && t < blocks.length ? t : -1
  }
  if (dir > 0) {
    const i = blocks.findIndex((b) => b.start > anchor)
    return i
  }
  // previous: the block starting above the anchor; if the anchor sits inside a block, that block's start
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.start < anchor) return i
  return -1
}

/** Scroll position that puts row `row` (top `rowTop`) `NAV_CONTEXT` rows below the top, clamped. */
export function jumpScrollTop(rowTop: number, rowH: number, maxScroll: number, context = NAV_CONTEXT): number {
  return Math.max(0, Math.min(Math.max(0, maxScroll), Math.round(rowTop - context * rowH)))
}

export type MapMark = { top: number; height: number; kind: ChangeBlock['kind']; block: number }

/**
 * Minimap marks as fractions (0–1) of the whole diff. Every mark is at least `minFrac` tall so a
 * one-line change in a 5,000-line diff stays visible; marks that would overlap merge (kind → mod
 * when they differ). `block` is the first block a mark covers (clicking it jumps there).
 */
export function minimapMarks(blocks: readonly ChangeBlock[], count: number, minFrac = 0.008): MapMark[] {
  if (count <= 0) return []
  const out: MapMark[] = []
  blocks.forEach((b, i) => {
    const top = b.start / count
    const height = Math.max(minFrac, (b.end - b.start) / count)
    const last = out[out.length - 1]
    if (last && top <= last.top + last.height) {
      last.height = Math.min(1 - last.top, Math.max(last.height, top + height - last.top))
      if (last.kind !== b.kind) last.kind = 'mod'
      return
    }
    out.push({ top, height: Math.min(height, 1 - top), kind: b.kind, block: i })
  })
  return out
}

/** Viewport thumb on the minimap, as fractions of the content. */
export function minimapThumb(scrollTop: number, clientHeight: number, scrollHeight: number): { top: number; height: number } {
  if (scrollHeight <= 0 || clientHeight >= scrollHeight) return { top: 0, height: 1 }
  return { top: Math.max(0, scrollTop / scrollHeight), height: Math.min(1, clientHeight / scrollHeight) }
}

/** Scroll position for a click at fraction `f` of the minimap: centre that point in the viewport. */
export const mapClickScrollTop = (f: number, clientHeight: number, scrollHeight: number) =>
  Math.max(0, Math.min(scrollHeight - clientHeight, Math.round(f * scrollHeight - clientHeight / 2)))

/** "Change 3 of 8", or "8 changes" before the first one. */
export function navLabel(cur: number, total: number): string {
  if (total === 0) return 'No changes'
  if (cur < 0) return `${total} change${total === 1 ? '' : 's'}`
  return `${cur + 1} of ${total}`
}

/** Keys that move between changes while a diff (or the review dialog) has focus. */
export function navKey(e: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): 1 | -1 | 0 {
  if (e.ctrlKey || e.metaKey || e.altKey) return 0
  if (e.key === 'n' || e.key === ']') return 1
  if (e.key === 'p' || e.key === '[' || e.key === 'N') return -1
  return 0
}

/** Navigation is worth showing when the diff scrolls and has something to jump between. */
export const showNav = (blocks: number, overflows: boolean) => overflows && blocks >= 1
