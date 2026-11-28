/**
 * Thinking-effort slider, after the Codex desktop "Select effort" / Power control
 * (public UI + official docs CodexModelSwitcher styles on learn.chatgpt.com/docs/models).
 * A thick pill track fills solid blue to a white thumb; 4px dots sit on the track. Labels under
 * the track are large hit targets (Chinese names). No purple glow; no particle field at normal
 * levels (Codex only shows particles on Ultra / Fast). Click or drag the track, or click a label;
 * ←/→/Home/End change the level. ↑/↓ are left for the parent menu.
 */
import { useCallback, useRef, useState } from 'react'
import { prefersReducedMotion } from '../lib/motion'
import { THINKING_INFO, THINKING_ORDER, type Thinking } from '../lib/thinking'
import { t } from '../i18n'

/** 0..1 visual intensity of a stop: Off = 0 … Max = 1; Auto sits low-middle. Kept for callers/tests. */
export function stopIntensity(l: Thinking | null): number {
  if (l === null) return 0.4
  return [0, 0.3, 0.55, 0.78, 0.9, 1][THINKING_ORDER.indexOf(l)] ?? 0
}

export const stopLabel = (l: Thinking | null): string => (l ? t(THINKING_INFO[l].label) : t('Auto'))

export interface EffortSliderProps {
  stops: (Thinking | null)[]
  value: Thinking | null
  onChange(level: Thinking | null): void
  /** the stop under the pointer while dragging (undefined when the drag ends) */
  onPreview?(level: Thinking | null | undefined): void
  label: string
  /** overrides prefers-reduced-motion (tests) */
  reducedMotion?: boolean
  /** the provider default; that stop gets a small "Default" marker */
  defaultStop?: Thinking | null
}

export function EffortSlider(p: EffortSliderProps) {
  const n = p.stops.length
  const idx = Math.max(0, p.stops.indexOf(p.value))
  const [preview, setPreview] = useState<number | null>(null)
  const shown = preview ?? idx
  const reduced = p.reducedMotion ?? prefersReducedMotion()
  const root = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const rect = useRef<DOMRect | undefined>(undefined)
  const previewRef = useRef<number | null>(null)
  const frac = useCallback((i: number) => (n > 1 ? i / (n - 1) : 0), [n])
  const x = frac(shown)

  const nearest = (f: number) => Math.round(f * Math.max(0, n - 1))
  const fromPointer = (clientX: number) => {
    const r = rect.current
    if (!r || r.width <= 0) return
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width))
    const i = nearest(f)
    previewRef.current = i
    setPreview((old) => (old === i ? old : i))
    p.onPreview?.(p.stops[i] ?? null)
  }
  const commit = (i: number) => {
    const l = p.stops[i]
    if (l !== undefined && l !== p.value) p.onChange(l)
  }
  const endDrag = (e: React.PointerEvent) => {
    if (!dragging.current) return
    dragging.current = false
    track.current?.releasePointerCapture?.(e.pointerId)
    const i = previewRef.current ?? idx
    previewRef.current = null
    setPreview(null)
    p.onPreview?.(undefined)
    root.current?.removeAttribute('data-dragging')
    commit(i)
  }
  const step = (d: number | 'home' | 'end') => {
    const i = d === 'home' ? 0 : d === 'end' ? n - 1 : Math.max(0, Math.min(n - 1, idx + d))
    commit(i)
  }

  const level = p.stops[shown] ?? null
  return (
    <div
      ref={root}
      className={`mp-slider${reduced ? ' still' : ''}`}
      data-fx="static"
      data-level={level ?? 'default'}
      style={{ '--x': x.toFixed(4), '--stops': String(n) } as React.CSSProperties}
    >
      <div
        ref={track}
        className="mps-track"
        role="slider"
        tabIndex={0}
        aria-label={p.label}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, n - 1)}
        aria-valuenow={shown}
        aria-valuetext={stopLabel(level)}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          dragging.current = true
          rect.current = track.current?.getBoundingClientRect()
          track.current?.setPointerCapture?.(e.pointerId)
          track.current?.focus()
          root.current?.setAttribute('data-dragging', 'true')
          fromPointer(e.clientX)
        }}
        onPointerMove={(e) => dragging.current && fromPointer(e.clientX)}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={(e) => {
          // ←/→/Home/End change the level; ↑/↓ are left for the parent menu to move between rows and the slider
          const k = e.key
          const d = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : k === 'Home' ? 'home' : k === 'End' ? 'end' : 0
          if (!d) return
          e.preventDefault()
          e.stopPropagation()
          step(d)
        }}
      >
        <div className="mps-rail">
          <div className="mps-fill" />
          {p.stops.map((l, i) => (
            <span key={l ?? 'auto'} className={`mps-tick${i <= shown ? ' lit' : ''}`} style={{ '--at': frac(i).toFixed(4) } as React.CSSProperties} />
          ))}
        </div>
        <div className="mps-thumb-at">
          <div className={`mps-thumb${preview !== null ? ' drag' : ''}`} />
        </div>
      </div>
      <div className="mps-labels">
        {p.stops.map((l, i) => {
          const isDefault = l != null && l === p.defaultStop
          return (
            <button
              key={l ?? 'auto'}
              type="button"
              tabIndex={-1}
              data-effort={l ?? 'default'}
              data-default={isDefault || undefined}
              aria-hidden
              className={`mps-label${i === shown ? ' on' : ''}${i === 0 ? ' first' : i === n - 1 ? ' last' : ''}${isDefault ? ' def' : ''}`}
              style={{ '--at': frac(i).toFixed(4) } as React.CSSProperties}
              onClick={() => commit(i)}
            >
              <span className="mps-label-t">{stopLabel(l)}</span>
              {isDefault && <span className="mps-default">{t('Default')}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
