/**
 * Motion helpers (BL-016). Pure functions so they can be unit-tested without a DOM.
 *
 * - `rehypeFresh` wraps the part of a streaming markdown answer that arrived since the last paint in
 *   `<span class="fresh" data-at=…>` so only the new words fade in (≤120ms, CSS), never the whole message.
 * - `motionMs` / `collapseFrames` drive the height animation of expandable rows and cards.
 */

/** Minimal hast shapes (avoids a direct dependency on @types/hast). */
type Point = { line: number; column: number; offset?: number }
type Position = { start: Point; end: Point }
export type HText = { type: 'text'; value: string; position?: Position }
export type HElement = { type: 'element'; tagName: string; properties: Record<string, unknown>; children: HNode[]; position?: Position }
export type HNode = HText | HElement | { type: 'root'; children: HNode[] } | { type: string; children?: HNode[]; value?: string; position?: Position }

/** Containers whose direct text children are only inter-element whitespace. */
const STRUCTURAL = new Set(['ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr'])
/** Subtrees we never touch: code blocks are rendered by our own component from the raw text. */
const SKIP = new Set(['pre', 'script', 'style', 'svg', 'math'])

/** Custom element per chunk: react-markdown keys children by tag name, so a unique tag keeps each chunk's DOM node stable. */
const freshSpan = (value: string, at: number): HElement => ({
  type: 'element',
  tagName: `fresh-${at}`,
  properties: { className: ['fresh'] },
  children: [{ type: 'text', value }],
})

/**
 * Split text nodes at the chunk boundaries `cuts` (source offsets of the chunks painted in the last
 * ~150ms). Text from the first cut on is wrapped per chunk in `<fresh-N class="fresh">`, where N is the
 * chunk start (clamped to the node start), which stays the same across paints so a running fade is never
 * restarted. A text node whose value does not line up with its source slice (escapes, entities) is
 * wrapped whole when it starts inside the fresh region and left alone otherwise.
 * Returns the number of fresh elements inserted.
 */
export function markFresh(tree: HNode, cuts: number[]): number {
  const cs = [...new Set(cuts.filter((c) => Number.isFinite(c) && c >= 0))].sort((x, y) => x - y)
  if (!cs.length) return 0
  const min = cs[0]
  let count = 0
  const walk = (node: HNode) => {
    const kids = (node as { children?: HNode[] }).children
    if (!kids) return
    const tag = node.type === 'element' ? (node as HElement).tagName : null
    if (tag && SKIP.has(tag)) return
    if (node.type === 'root' || (tag && STRUCTURAL.has(tag))) {
      for (const k of kids) if (k.type === 'element') walk(k)
      return
    }
    const out: HNode[] = []
    for (const k of kids) {
      if (k.type === 'element') {
        walk(k)
        out.push(k)
        continue
      }
      const t = k as HText
      const s = t.position?.start.offset
      const e = t.position?.end.offset
      if (k.type !== 'text' || s == null || e == null || e <= min || !t.value.trim()) {
        out.push(k)
        continue
      }
      if (e - s !== t.value.length) {
        if (s >= min) {
          out.push(freshSpan(t.value, s))
          count++
        } else out.push(k)
        continue
      }
      let pos = s
      if (min > s) {
        out.push({ type: 'text', value: t.value.slice(0, min - s) })
        pos = min
      }
      for (let i = 0; i < cs.length && pos < e; i++) {
        const next = i + 1 < cs.length ? Math.min(cs[i + 1], e) : e
        if (next <= pos) continue
        out.push(freshSpan(t.value.slice(pos - s, next - s), Math.max(cs[i], s)))
        count++
        pos = next
      }
    }
    kids.splice(0, kids.length, ...out)
  }
  walk(tree)
  return count
}

/** unified plugin: `rehypePlugins={[[rehypeFresh, { cuts }]]}`. */
export function rehypeFresh(opts: { cuts?: number[] } = {}) {
  return (tree: HNode) => {
    if (opts.cuts?.length) markFresh(tree, opts.cuts)
  }
}

export type Chunk = { at: number; t: number }

/**
 * Track chunk boundaries of a streaming text. `painted` is the length shown at the previous paint;
 * when the text grew, a boundary at that length is recorded with the current time. Boundaries older than
 * `windowMs` are dropped (their fade has finished). A text that shrank (replaced) resets the history.
 * Returns the new history; the `at` values are the cuts for `markFresh`.
 */
export function trackChunks(history: Chunk[], painted: number, next: number, now: number, windowMs = 150): Chunk[] {
  if (next < painted) return []
  const kept = history.filter((c) => now - c.t <= windowMs && c.at < next)
  if (next > painted && !kept.some((c) => c.at === painted)) kept.push({ at: painted, t: now })
  return kept
}

/** Duration to use for an animation: 0 when the user asked for reduced motion. */
export function motionMs(base: number, reduced: boolean): number {
  return reduced ? 0 : Math.max(0, Math.round(base))
}

/** Keyframes for expanding (from 0 to h) or collapsing (from h to 0) a block. */
export function collapseFrames(from: number, to: number): Keyframe[] {
  const f = Math.max(0, Math.round(from))
  const t = Math.max(0, Math.round(to))
  return [
    { height: `${f}px`, opacity: f === 0 ? 0 : 1 },
    { height: `${t}px`, opacity: t === 0 ? 0 : 1 },
  ]
}

/** Expand/collapse animations scale a little with height so tall outputs don't snap, capped at 260ms. */
export function collapseMs(height: number, reduced: boolean, base = 180): number {
  const extra = Math.min(80, Math.max(0, (height - 240) / 10))
  return motionMs(base + extra, reduced)
}

export const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
