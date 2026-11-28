/**
 * Codex-style capsule thinking-effort slider for the composer's model menu.
 * A 24px borderless rounded groove (`--surface-3`) with a solid blue (`--effort-fill`) capsule fill wrapping
 * seamlessly around a crisp 20px white circular thumb, plus subtle centered stop dots inside the track.
 * No text labels or extra button rows under the capsule: the active/previewed level is shown in the card header.
 */
import { useRef, useState } from 'react'
import { prefersReducedMotion } from '../lib/motion'
import type { Thinking } from '../lib/thinking'
import { stopLabel } from './EffortSlider'
import { t } from '../i18n'

export interface FluidSliderProps {
  stops: Thinking[]
  /** the level in use; `null` rests on `defaultStop` (else the sensible active default stop) */
  value: Thinking | null
  onChange(level: Thinking): void
  /** the level under the pointer while dragging (undefined when the drag ends) */
  onPreview?(level: Thinking | undefined): void
  label: string
  /** the provider default; its dot carries `data-default` */
  defaultStop?: Thinking | null
  reducedMotion?: boolean
}

/** 0..1 position of stop `i` of `n` */
export const stopAt = (i: number, n: number) => (n > 1 ? i / (n - 1) : 0)
/** px from either end of the 24px track to the 20px thumb centre at the first/last stop (CSS --edge: 2px inset + 10px) */
export const TRACK_EDGE = 12
/** nearest stop for a 0..1 position */
export const nearestStop = (f: number, n: number) => Math.round(Math.max(0, Math.min(1, f)) * Math.max(0, n - 1))

/** Resting stop index when `value` is explicit or `null` (Auto rests on `defaultStop`, `'medium'`, or active middle stop). */
export function restStopIndex(stops: Thinking[], value: Thinking | null, defaultStop?: Thinking | null): number {
  const n = stops.length
  if (n <= 1) return 0
  if (value !== null && stops.includes(value)) return stops.indexOf(value)
  if (defaultStop && stops.includes(defaultStop)) return stops.indexOf(defaultStop)
  const med = stops.indexOf('medium')
  if (med >= 0) return med
  const active = stops.filter((s) => s !== 'off')
  if (active.length > 0) {
    const pick = active[Math.floor((active.length - 1) / 2)]!
    return stops.indexOf(pick)
  }
  return 0
}

export function FluidSlider(p: FluidSliderProps) {
  const n = p.stops.length
  const explicit = p.value !== null && p.stops.includes(p.value)
  const rest = restStopIndex(p.stops, p.value, p.defaultStop)
  const [preview, setPreview] = useState<number | null>(null)
  const shown = preview ?? rest
  const level = p.stops[shown] ?? null
  const isOff = level === 'off'
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<{ rect: DOMRect; at: number } | null>(null)
  const reduced = p.reducedMotion ?? prefersReducedMotion()

  const commit = (i: number) => {
    const l = p.stops[i]
    if (l && (l !== p.value || !explicit)) p.onChange(l)
  }
  const at = (clientX: number) => {
    const d = drag.current
    if (!d || d.rect.width <= 0) return
    const i = nearestStop((clientX - d.rect.left - TRACK_EDGE) / Math.max(1, d.rect.width - 2 * TRACK_EDGE), n)
    d.at = i
    setPreview((o) => (o === i ? o : i))
    p.onPreview?.(p.stops[i])
  }
  const end = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    track.current?.releasePointerCapture?.(e.pointerId)
    setPreview(null)
    p.onPreview?.(undefined)
    commit(d.at)
  }
  return (
    <div
      ref={track}
      className={`ym-track${isOff ? ' off' : ''}${preview !== null ? ' dragging' : ''}${reduced ? ' still' : ''}`}
      style={{ '--x': stopAt(shown, n).toFixed(4) } as React.CSSProperties}
      role="slider"
      tabIndex={0}
      aria-label={p.label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, n - 1)}
      aria-valuenow={shown}
      aria-valuetext={stopLabel(level)}
      data-testid="effort-track"
      onPointerDown={(e) => {
        if (e.button !== 0 || !track.current) return
        e.preventDefault()
        track.current.focus()
        track.current.setPointerCapture?.(e.pointerId)
        drag.current = { rect: track.current.getBoundingClientRect(), at: rest }
        at(e.clientX)
      }}
      onPointerMove={(e) => drag.current && at(e.clientX)}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={(e) => {
        const k = e.key
        const i = k === 'ArrowLeft' ? shown - 1 : k === 'ArrowRight' ? shown + 1 : k === 'Home' ? 0 : k === 'End' ? n - 1 : null
        if (i === null) return
        e.preventDefault()
        e.stopPropagation()
        commit(Math.max(0, Math.min(n - 1, i)))
      }}
    >
      <span className="ym-rail" aria-hidden>
        <span className="ym-fill" />
      </span>
      {p.stops.map((l, i) => (
        <button
          key={l}
          type="button"
          tabIndex={-1}
          aria-hidden
          data-effort={l}
          data-default={(l === p.defaultStop) || undefined}
          title={l === p.defaultStop ? `${stopLabel(l)} · ${t('Default')}` : stopLabel(l)}
          className={`ym-dot${!isOff && i <= shown ? ' lit' : ''}${i === shown ? ' on' : ''}${l === p.defaultStop ? ' def' : ''}`}
          style={{ '--at': stopAt(i, n).toFixed(4) } as React.CSSProperties}
          onClick={() => commit(i)}
        />
      ))}
      <span className="ym-thumb" aria-hidden />
    </div>
  )
}
