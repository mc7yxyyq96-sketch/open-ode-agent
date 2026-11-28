import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { cardInView, PENDING_CARD, type PendingKind } from '../lib/pending-strip'

/** Cards scroll themselves into view (smoothly) when they appear: don't call them "out of view" before that settles. */
const SETTLE_MS = 450

function parts(composer: HTMLElement | null, pending: PendingKind) {
  const dock = composer?.closest('.composer-dock')
  const scroller = dock?.parentElement?.querySelector<HTMLElement>('.transcript') ?? null
  const card = scroller?.querySelector<HTMLElement>(PENDING_CARD[pending]) ?? null
  const box = composer?.querySelector<HTMLElement>('.composer-box') ?? null
  return { scroller, card, box }
}

/**
 * BL-210: is the pending approval/question card on screen? `undefined` until it is measured (or while nothing is
 * pending). `jump()` scrolls the card into view.
 */
export function usePendingCard(composer: RefObject<HTMLElement | null>, pending: PendingKind | undefined) {
  const [state, setState] = useState<{ inView?: boolean; hasCard: boolean }>({ hasCard: false })
  const since = useRef(0)
  useEffect(() => {
    setState({ hasCard: false })
    if (!pending) return
    since.current = Date.now()
    let frame = 0
    const measure = () => {
      frame = 0
      const { scroller, card, box } = parts(composer.current, pending)
      if (!scroller) return
      const sr = scroller.getBoundingClientRect()
      const bottom = box ? Math.min(sr.bottom, box.getBoundingClientRect().top) : sr.bottom
      const inView = cardInView(card?.getBoundingClientRect(), { top: sr.top, bottom })
      if (!inView && Date.now() - since.current < SETTLE_MS) return
      setState((s) => (s.inView === inView && s.hasCard === !!card ? s : { inView, hasCard: !!card }))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    const { scroller } = parts(composer.current, pending)
    scroller?.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    if (scroller) ro?.observe(scroller)
    if (scroller?.firstElementChild) ro?.observe(scroller.firstElementChild)
    const mo = typeof MutationObserver === 'undefined' || !scroller ? null : new MutationObserver(schedule)
    mo?.observe(scroller!, { childList: true, subtree: true })
    schedule()
    const settle = setTimeout(schedule, SETTLE_MS + 30)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      clearTimeout(settle)
      scroller?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [composer, pending])
  const jump = useCallback(() => {
    if (!pending) return
    const { card } = parts(composer.current, pending)
    if (!card) return
    card.closest('.card')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // the jump button disappears once the card is in view: hand focus to the card's main button (or the question)
    const main = pending === 'approval' ? card.querySelector<HTMLElement>('.approval-acts > button:last-child') : null
    ;(main ?? card).focus({ preventScroll: true })
  }, [composer, pending])
  return { inView: pending ? state.inView : undefined, hasCard: state.hasCard, jump }
}
