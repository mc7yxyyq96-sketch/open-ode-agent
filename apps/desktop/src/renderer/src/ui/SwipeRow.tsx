// BL-154: a list row you can drag left with the mouse (or pen/touch) to remove; Delete/Backspace removes it too.
import { Trash2 } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { swipeAxis, swipeOffset, swipeOutcome, swipeThreshold } from '../lib/swipe-remove'
import { t } from '../i18n'

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

export function SwipeRow({ id, className = '', onRemove, children, extra }: { id: string; className?: string; onRemove(how: 'swipe' | 'key'): void; children: ReactNode; extra?: ReactNode }) {
  const row = useRef<HTMLLIElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; id: number; axis?: 'x' | 'y'; dx: number } | undefined>(undefined)
  const eatClick = useRef(false)
  const set = (x: number) => body.current?.style.setProperty('--swipe-x', `${x}px`)
  const width = () => body.current?.getBoundingClientRect().width || 360
  const reset = () => {
    drag.current = undefined
    row.current?.classList.remove('dragging', 'armed')
    set(0)
  }
  return (
    <li
      ref={row}
      className={`swipe-row ${className}`}
      data-swipe-id={id}
      onKeyDown={(e) => {
        if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.altKey || e.ctrlKey || e.metaKey) return
        const tag = (e.target as HTMLElement).tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        e.preventDefault()
        onRemove('key')
      }}
    >
      <span className="swipe-back" aria-hidden>
        <Trash2 size={14} /> {t('Remove')}
      </span>
      <div
        ref={body}
        className="swipe-body"
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return
          eatClick.current = false // a new press: its click is a real one
          drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dx: 0 }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          const dx = e.clientX - d.x
          d.axis ??= swipeAxis(dx, e.clientY - d.y)
          if (d.axis === 'y') return (drag.current = undefined)
          if (d.axis !== 'x') return
          if (!row.current?.classList.contains('dragging')) {
            row.current?.classList.add('dragging')
            body.current?.setPointerCapture?.(e.pointerId)
            getSelection?.()?.removeAllRanges()
          }
          d.dx = dx
          const w = width()
          set(swipeOffset(dx, w))
          row.current?.classList.toggle('armed', -dx >= swipeThreshold(w))
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          if (d.axis !== 'x') return void (drag.current = undefined)
          eatClick.current = true
          // the click that ends this drag comes right after; forget it soon in case it never does (released outside)
          setTimeout(() => (eatClick.current = false), 250)
          const w = width()
          if (swipeOutcome(d.dx, w) === 'remove') {
            drag.current = undefined
            row.current?.classList.remove('dragging')
            row.current?.classList.add('leaving')
            set(-w)
            if (reduced()) onRemove('swipe')
            else setTimeout(() => onRemove('swipe'), 160)
          } else reset()
        }}
        onPointerCancel={reset}
        onLostPointerCapture={() => drag.current && reset()}
        onClickCapture={(e) => {
          if (!eatClick.current) return
          eatClick.current = false
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        {children}
      </div>
      {extra}
    </li>
  )
}
