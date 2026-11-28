import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { clampMenu } from '../lib/sessions'
import { useOutside } from './hooks'

export interface ContextItem {
  id: string
  label: ReactNode
  icon?: ReactNode
  hint?: ReactNode
  section?: string
  danger?: boolean
  disabled?: boolean
  title?: string
}

/**
 * A menu opened at a point (right-click or a "⋯" button): kept inside the window, ↑/↓/Home/End move,
 * Enter chooses, Esc / Tab / an outside click / scrolling closes it. Focus returns to `returnFocus`.
 */
export function ContextMenu({
  x,
  y,
  items,
  label,
  onSelect,
  onClose,
  returnFocus,
}: {
  x: number
  y: number
  items: ContextItem[]
  label: string
  onSelect(id: string): void
  onClose(): void
  returnFocus?: HTMLElement | null
}) {
  const ref = useRef<HTMLDivElement>(null)
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0)
  const [active, setActive] = useState(enabled[0] ?? 0)
  const [pos, setPos] = useState({ left: x, top: y })
  const close = () => {
    onClose()
    returnFocus?.focus()
  }
  useOutside(ref, true, onClose)
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos(clampMenu(x, y, r.width, r.height, window.innerWidth, window.innerHeight))
    ref.current?.focus()
  }, [x, y])
  useEffect(() => {
    const h = () => onClose()
    const opened = performance.now()
    // the page moving under the menu closes it; scrolling the menu itself, or the scroll-into-view
    // that can land right after opening (keyboard / automation), does not
    const sc = (e: Event) => {
      if (ref.current?.contains(e.target as Node) || performance.now() - opened < 150) return
      onClose()
    }
    window.addEventListener('blur', h)
    window.addEventListener('resize', h)
    document.addEventListener('scroll', sc, true)
    return () => {
      window.removeEventListener('blur', h)
      window.removeEventListener('resize', h)
      document.removeEventListener('scroll', sc, true)
    }
  }, [onClose])
  const move = (d: number) => {
    const p = enabled.indexOf(active)
    setActive(enabled[(p + d + enabled.length) % enabled.length] ?? active)
  }
  const choose = (i: number) => {
    const it = items[i]
    if (!it || it.disabled) return
    close()
    onSelect(it.id)
  }
  let last: string | undefined
  return (
    <div
      ref={ref}
      className="menu ctx-menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') (e.preventDefault(), move(1))
        else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1))
        else if (e.key === 'Home') (e.preventDefault(), setActive(enabled[0] ?? 0))
        else if (e.key === 'End') (e.preventDefault(), setActive(enabled[enabled.length - 1] ?? 0))
        else if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), choose(active))
        else if (e.key === 'Escape' || e.key === 'Tab') (e.preventDefault(), e.stopPropagation(), close())
      }}
    >
      {items.map((it, i) => {
        const sep = last !== undefined && it.section !== last
        last = it.section
        return (
          <div key={it.id}>
            {sep && <div className="ctx-sep" role="separator" />}
            <div
              role="menuitem"
              data-id={it.id}
              aria-disabled={it.disabled || undefined}
              title={it.title}
              className={`menu-item ${i === active ? 'active' : ''} ${it.disabled ? 'disabled' : ''} ${it.danger ? 'danger' : ''}`}
              onPointerMove={() => !it.disabled && i !== active && setActive(i)}
              onClick={() => choose(i)}
            >
              {it.icon !== undefined && <span className="mi-icon">{it.icon}</span>}
              <span className="mi-body">
                <span className="mi-label">{it.label}</span>
              </span>
              {it.hint && <span className="mi-hint">{it.hint}</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
