import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { collapseFrames, collapseMs, prefersReducedMotion } from '../lib/motion'

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'

/**
 * Height-animated disclosure body (BL-016). Children mount when `open` turns true and animate from 0 to
 * their natural height; on close they animate back to 0 and unmount. Content that is open on first render
 * shows without animation. Honors prefers-reduced-motion (instant). Re-toggling mid-animation reverses
 * from the current height instead of jumping.
 */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const [shown, setShown] = useState(open)
  const ref = useRef<HTMLDivElement>(null)
  const anim = useRef<Animation | null>(null)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    if (open && !shown) setShown(true)
  }, [open, shown])

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    const el = ref.current
    if (!el) return
    const reduced = prefersReducedMotion()
    const current = el.getBoundingClientRect().height
    anim.current?.cancel()
    anim.current = null
    if (open) {
      const target = el.scrollHeight
      const ms = collapseMs(target, reduced)
      if (!ms || typeof el.animate !== 'function') return
      // started while a close was running: continue from where it is
      const from = current > 0 && current < target ? current : 0
      el.style.overflow = 'hidden'
      const a = el.animate(collapseFrames(from, target), { duration: ms, easing: EASE })
      anim.current = a
      a.onfinish = a.oncancel = () => {
        el.style.overflow = ''
        if (anim.current === a) anim.current = null
      }
    } else if (shown) {
      const ms = collapseMs(current, reduced)
      if (!ms || typeof el.animate !== 'function') {
        setShown(false)
        return
      }
      el.style.overflow = 'hidden'
      const a = el.animate(collapseFrames(current, 0), { duration: ms, easing: EASE, fill: 'forwards' })
      anim.current = a
      a.onfinish = () => {
        if (anim.current === a) {
          anim.current = null
          setShown(false)
        }
      }
      a.oncancel = () => {
        el.style.overflow = ''
      }
    }
    // shown is intentionally read but not a trigger for close; it is for the open-after-mount path
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown && open])

  if (!shown) return null
  return (
    <div ref={ref} className={`collapse ${className ?? ''}`} data-state={open ? 'open' : 'closing'}>
      {children}
    </div>
  )
}
