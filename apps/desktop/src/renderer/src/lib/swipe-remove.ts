// BL-154: drag a bell row left (mouse, pen or touch) to remove it, with an Undo bar. Pure helpers, no DOM.

/** how far the pointer may wander before a drag picks an axis */
export const SWIPE_SLOP = 6
/** how long the Undo bar waits before the removal is made for real */
export const UNDO_MS = 5000

/** 'x' once the drag is clearly sideways, 'y' once it is clearly a scroll, undefined while still inside the slop */
export function swipeAxis(dx: number, dy: number): 'x' | 'y' | undefined {
  if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return undefined
  return Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y'
}

/** the drag distance that arms the removal: about a third of the row, never under 64 px or over 120 px */
export const swipeThreshold = (width: number) => Math.max(64, Math.min(120, Math.round(width * 0.35)))

/** where the row is drawn: follows the pointer to the left, barely moves to the right (rubber band, ≤ 16 px) */
export function swipeOffset(dx: number, width = Infinity): number {
  if (dx >= 0) return Math.min(16, Math.round(dx * 0.2))
  return Math.max(-width, Math.round(dx))
}

/** what happens on release */
export const swipeOutcome = (dx: number, width: number): 'remove' | 'back' => (-dx >= swipeThreshold(width) ? 'remove' : 'back')

export type RemovalKind = 'result' | 'activity'
export interface PendingRemoval {
  kind: RemovalKind
  ids: string[]
  /** what the Undo bar says ("Removed “…”") */
  text: string
  /** bumps on every new removal, restarts the countdown line */
  n: number
}

/** the list without the rows waiting for their Undo to run out */
export function withoutPending<T extends { id: string }>(list: T[], p: PendingRemoval | undefined, kind: RemovalKind): T[] {
  if (!p || p.kind !== kind) return list
  const gone = new Set(p.ids)
  return list.filter((x) => !gone.has(x.id))
}

/** the row to put the keyboard on after `id` goes: the next one, else the one before, else nothing (→ the Undo button) */
export function focusAfter(order: string[], id: string): string | undefined {
  const i = order.indexOf(id)
  if (i < 0) return undefined
  return order[i + 1] ?? order[i - 1]
}

/** a short quote of a title for the Undo bar */
export function quote(s: string, max = 48): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one
}
