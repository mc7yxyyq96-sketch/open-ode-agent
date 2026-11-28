// BL-011: fixed-row-height windowing for long diffs (rows never wrap: `white-space: pre`).

/** Rows at or below this count render fully; above it only the visible window is in the DOM. */
export const VIRTUAL_MIN = 160

export type Window = { start: number; end: number; top: number; bottom: number }

/**
 * Which rows to render for a scroll container: `[start, end)` plus the spacer heights above and
 * below. `offset` is where the rows begin inside the scroller (padding above the first row).
 * `overscan` extra rows on each side keep fast flings from showing blank space.
 */
export function visibleWindow(o: {
  count: number
  rowHeight: number
  scrollTop: number
  viewport: number
  offset?: number
  overscan?: number
  /** the first row snaps to multiples of this, so scrolling re-renders every `step` rows, not every row */
  step?: number
}): Window {
  const { count, rowHeight: h } = o
  if (count <= 0 || h <= 0) return { start: 0, end: count, top: 0, bottom: 0 }
  const over = o.overscan ?? 24
  const step = Math.max(1, o.step ?? 8)
  const y = Math.max(0, o.scrollTop - (o.offset ?? 0))
  const first = Math.floor(Math.floor(y / h) / step) * step
  const visible = Math.ceil(Math.max(o.viewport, h) / h) + 1
  const start = Math.max(0, Math.min(count - 1, first - over))
  const end = Math.min(count, first + visible + step + over)
  return { start, end, top: start * h, bottom: (count - end) * h }
}

/** Same window, i.e. no re-render needed (scrolling within the overscan band). */
export const sameWindow = (a: Window, b: Window) => a.start === b.start && a.end === b.end
