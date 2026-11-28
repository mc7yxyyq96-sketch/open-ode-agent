/**
 * BL-210: the composer's "Waiting for your approval / your answer" strip repeated the approval or question card
 * right above it (same keys, same message). Now it only shows while that card is out of view (scrolled up, or
 * hidden behind the composer), and then it carries a button that brings the card back.
 *
 * Pure geometry here; the hook in Composer.tsx feeds it the card's and the transcript's rectangles.
 */
export type PendingKind = 'approval' | 'question'

/** The card that answers the pending request. The keys answer the first approval, so that is the one we track. */
export const PENDING_CARD: Record<PendingKind, string> = {
  approval: '.approval',
  question: '.qcard:not(.answered)',
}

/** How much of the card's bottom edge (where its buttons are) must be on screen to count as "in view". */
export const CARD_TAIL_PX = 32

type Box = { top: number; bottom: number }

/**
 * Is the card's button row on screen? `view` is the visible part of the transcript: from its top edge down to the
 * top of the composer box (the dock floats over the transcript, so anything behind it is not visible).
 */
export function cardInView(card: Box | null | undefined, view: Box, tail = CARD_TAIL_PX): boolean {
  if (!card || view.bottom <= view.top) return false
  const h = Math.max(0, card.bottom - card.top)
  const need = Math.min(h, tail)
  const visTop = Math.max(card.top, view.top)
  const visBottom = Math.min(card.bottom, view.bottom)
  // the bottom `need` px of the card (its buttons) must all be visible
  return visBottom >= card.bottom - 1 && visBottom - visTop >= need - 1
}

/**
 * Show the strip? Only while something is pending and its card is not in view. Before the first measurement
 * (`inView` undefined) it stays hidden: the card scrolls itself into view when it appears, so showing the strip
 * first would just flash.
 */
export function showPendingStrip(pending: PendingKind | undefined, inView: boolean | undefined): boolean {
  return !!pending && inView === false
}
