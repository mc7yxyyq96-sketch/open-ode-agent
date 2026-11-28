import { Check } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useOutside } from './hooks'

export type MenuItem = {
  id: string
  label: ReactNode
  hint?: ReactNode
  icon?: ReactNode
  section?: string
  disabled?: boolean
  checked?: boolean
  description?: ReactNode
}

/**
 * Custom dropdown (no native <select>): a trigger plus a keyboard-navigable listbox.
 * ↑/↓ move, Enter/Space choose, Esc closes and returns focus to the trigger.
 */
export function Menu({
  items,
  onSelect,
  trigger,
  placement = 'bottom',
  align = 'start',
  width = 260,
  label,
  className = '',
  onOpenChange,
}: {
  items: MenuItem[]
  onSelect: (id: string) => void
  trigger: (p: { open: boolean; toggle: () => void; ref: React.RefObject<HTMLButtonElement | null>; 'aria-haspopup': 'listbox'; 'aria-expanded': boolean; 'aria-controls': string }) => ReactNode
  placement?: 'top' | 'bottom'
  align?: 'start' | 'end'
  width?: number
  label: string
  className?: string
  /** Told when the list opens/closes (e.g. so the browser panel can swap the native page for a still frame). */
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    onOpenChange?.(open)
    return () => void (open && onOpenChange?.(false))
  }, [open, onOpenChange])
  const [active, setActive] = useState(0)
  const wrap = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const byPointer = useRef(false)
  const id = useId()
  const close = useCallback(() => setOpen(false), [])
  useOutside(wrap, open, close)
  const enabled = items.map((x, i) => (x.disabled ? -1 : i)).filter((i) => i >= 0)
  useEffect(() => {
    if (!open) return
    const cur = items.findIndex((x) => x.checked && !x.disabled)
    byPointer.current = false
    setActive(cur >= 0 ? cur : (enabled[0] ?? 0))
    requestAnimationFrame(() => list.current?.focus())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  useEffect(() => {
    if (byPointer.current) {
      byPointer.current = false
      return
    }
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const move = (d: number) => {
    const pos = enabled.indexOf(active)
    setActive(enabled[(pos + d + enabled.length) % enabled.length] ?? active)
  }
  const choose = (i: number) => {
    const it = items[i]
    if (!it || it.disabled) return
    setOpen(false)
    btn.current?.focus()
    onSelect(it.id)
  }
  let lastSection: string | undefined
  return (
    <div className={`menu-wrap ${className}`} ref={wrap}>
      {trigger({ open, toggle: () => setOpen((o) => !o), ref: btn, 'aria-haspopup': 'listbox', 'aria-expanded': open, 'aria-controls': id })}
      {open && (
        <div
          id={id}
          ref={list}
          role="listbox"
          aria-label={label}
          tabIndex={-1}
          aria-activedescendant={`${id}-${active}`}
          className={`menu pop ${placement} ${align}`}
          style={{ width }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), move(1))
            else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1))
            else if (e.key === 'Home') (e.preventDefault(), setActive(enabled[0] ?? 0))
            else if (e.key === 'End') (e.preventDefault(), setActive(enabled[enabled.length - 1] ?? 0))
            else if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), choose(active))
            else if (e.key === 'Escape' || e.key === 'Tab') {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
              btn.current?.focus()
            }
          }}
        >
          {items.map((it, i) => {
            const head = it.section && it.section !== lastSection ? it.section : undefined
            lastSection = it.section
            return (
              <div key={it.id}>
                {head && <div className="menu-section">{head}</div>}
                <div
                  id={`${id}-${i}`}
                  data-i={i}
                  data-id={it.id}
                  role="option"
                  aria-selected={!!it.checked}
                  aria-disabled={it.disabled || undefined}
                  className={`menu-item ${i === active ? 'active' : ''} ${it.disabled ? 'disabled' : ''}`}
                  onPointerMove={() => {
                    if (it.disabled || i === active) return
                    byPointer.current = true
                    setActive(i)
                  }}
                  onClick={() => choose(i)}
                >
                  {it.icon !== undefined && <span className="mi-icon">{it.icon}</span>}
                  <span className="mi-body">
                    <span className="mi-label">{it.label}</span>
                    {it.description && <span className="mi-desc">{it.description}</span>}
                  </span>
                  {it.hint && <span className="mi-hint">{it.hint}</span>}
                  <span className="mi-check">{it.checked && <Check size={14} />}</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Off macOS, chorded shortcuts read better spelled out: "Ctrl+⇧L" → "Ctrl+Shift+L". */
export const keyLabel = (s: string) => (s.startsWith('Ctrl') && s.length > 4 && s[4] !== '+' ? 'Ctrl+' + s.slice(4).replace(/^⇧/, 'Shift+') : s)
export const Kbd = ({ children }: { children: ReactNode }) => <kbd className="kbd">{typeof children === 'string' ? keyLabel(children) : children}</kbd>
