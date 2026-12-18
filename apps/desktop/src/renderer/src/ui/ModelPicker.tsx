/**
 * Codex-style two-stage model & thinking-effort menu for the composer:
 * 1. `control` view (opened first when the current model has >= 2 effort levels): compact card with top-right Reset (`↻`),
 *    centered vivid-blue effort title (live-updated during drag), centered clickable `<model> >` button, and a clean 24px
 *    blue capsule slider (`FluidSlider`). While `control` is open, the trigger pill displays `Select effort ⌄`.
 * 2. `models` view (opened from `<model> >` or directly when the current model has < 2 effort levels): clean `Select model`
 *    card with two-line `Default / Recommended set of models` row, single-line model rows with `✓` checkmarks, hidden
 *    scrollbars, and instant close on model selection.
 */
import { ChevronRight, RotateCw } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { MediaGroup, PickerItem } from '../lib/model-picker'
import { THINKING_INFO, type Thinking } from '../lib/thinking'
import { t } from '../i18n'
import { useFold } from '../lib/fold-mode'
import { FoldSprite } from './FoldSprite'
import { FluidSlider, restStopIndex } from './FluidSlider'
import { ModelPickerList } from './ModelPickerList'
import { useOutside } from './hooks'
import './model-picker.css'
import './fold-model-sheets.css'

export type PickerView = 'control' | 'models'

export interface ModelPickerTriggerProps {
  open: boolean
  openView: PickerView | null
  toggle: () => void
  ref: React.RefObject<HTMLButtonElement | null>
  'aria-haspopup': 'dialog'
  'aria-expanded': boolean
  'aria-controls': string
  'aria-describedby'?: string
}

export interface ModelPickerProps {
  items: PickerItem[]
  /** levels the current model takes, in order; < 2 = no effort control */
  levels?: Thinking[]
  /** the picked level (null = provider default) */
  thinking?: Thinking | null
  /** the level the provider uses when none is picked */
  defaultLevel?: Thinking | null
  onModel(id: string): void
  onThinking?(level: Thinking | null): void
  onManage(): void
  trigger: (p: ModelPickerTriggerProps) => ReactNode
  /** pill hover card (model, then thinking); hidden while open */
  hint?: string[]
  onOpenChange?(open: boolean): void
  /** turns the slider's motion off (tests); default follows prefers-reduced-motion */
  reducedMotion?: boolean
  /** the "Default" row on top of the list (the recommended model); omitted = no such row */
  defaultId?: string
  /** where recently used models are remembered (default localStorage) */
  storage?: Pick<Storage, 'getItem' | 'setItem'>
}

/** Segments of the effort control (used by EffortPopover): the model's levels, plus "Auto" first when default is unknown. */
export function effortSegments(levels: Thinking[], defaultLevel?: Thinking | null): (Thinking | null)[] {
  if (!levels.length) return []
  return defaultLevel && levels.includes(defaultLevel) ? levels : [null, ...levels]
}

/** Stops on the Codex capsule slider: all supported levels (including `'off'` at index 0 when >= 2 levels exist). */
export function sliderStops(levels: Thinking[]): Thinking[] {
  return levels.length >= 2 ? [...levels] : []
}

/** The segment shown as selected: the pick, else the known default, else Auto. */
export function selectedSegment(levels: Thinking[], thinking: Thinking | null, defaultLevel?: Thinking | null): Thinking | null {
  if (thinking && levels.includes(thinking)) return thinking
  return defaultLevel && levels.includes(defaultLevel) ? defaultLevel : null
}

export const RECENT_KEY = 'agent.modelRecent'
export const RECENT_MAX = 3
/** show the search box (and Recent group) only on long lists so normal lists stay clean like Codex */
export const FILTER_FROM = 16

export function loadRecent(s: Pick<Storage, 'getItem'> | undefined): string[] {
  try {
    const v = JSON.parse(s?.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 10) : []
  } catch {
    return []
  }
}
export function pushRecent(s: Pick<Storage, 'getItem' | 'setItem'> | undefined, id: string): void {
  try {
    s?.setItem(RECENT_KEY, JSON.stringify([id, ...loadRecent(s).filter((x) => x !== id)].slice(0, 10)))
  } catch {
    /* storage full / off */
  }
}

/** does an item match the filter (name, id, provider, tag; every word) */
export function matchesFilter(it: PickerItem, q: string): boolean {
  const hay = `${it.name ?? ''} ${it.label} ${it.section} ${it.badge ?? ''} ${it.group ?? ''}`.toLowerCase()
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w))
}

interface Row {
  it: PickerItem
  key: string
  group?: string
  section?: string
}

/** the rows in display order with their headers (pure; tested) */
export function pickerRows(items: PickerItem[], q: string, recent: string[], groupTitle: (g: MediaGroup) => string, recentTitle: string): Row[] {
  const shown = q ? items.filter((it) => matchesFilter(it, q)) : items
  const rows: Row[] = []
  const usable = new Map(items.filter((x) => !x.disabled).map((x) => [x.id, x]))
  const rec = q ? [] : recent.map((id) => usable.get(id)).filter((x): x is PickerItem => !!x).slice(0, RECENT_MAX)
  if (rec.length && items.length > 4) rec.forEach((it, i) => rows.push({ it, key: `recent:${it.id}`, ...(i === 0 ? { group: recentTitle } : {}) }))
  const groups = new Set(shown.map((x) => x.group ?? 'chat'))
  const sections = new Set(shown.map((x) => x.section))
  let lastGroup: string | undefined
  let lastSection: string | undefined
  for (const it of shown) {
    const g = it.group ?? 'chat'
    const groupHead = (groups.size > 1 || rec.length) && g !== lastGroup ? groupTitle(g) : undefined
    if (groupHead) lastSection = undefined
    lastGroup = g
    const sectionHead = sections.size > 1 && it.section !== lastSection ? it.section : undefined
    lastSection = it.section
    rows.push({ it, key: it.id, ...(groupHead ? { group: groupHead } : {}), ...(sectionHead ? { section: sectionHead } : {}) })
  }
  return rows
}

/** the level's display name for the effort header and the pill */
export const levelName = (l: Thinking | null): string => (l === 'off' ? t('No thinking') : l ? t(THINKING_INFO[l].label) : t('Auto'))

export function ModelPicker(p: ModelPickerProps) {
  const fold = useFold()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<PickerView>('control')
  const [preview, setPreview] = useState<Thinking | undefined>(undefined)
  const wrap = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const route = useRef<HTMLButtonElement>(null)
  const id = useId()
  const storage = p.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  const close = useCallback(() => {
    setPreview(undefined)
    setOpen(false)
  }, [])
  useOutside(wrap, open, close)
  const { onOpenChange } = p
  useEffect(() => {
    onOpenChange?.(open)
    if (!open) setPreview(undefined)
    return () => void (open && onOpenChange?.(false))
  }, [open, onOpenChange])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const recent = useMemo(() => loadRecent(storage), [open])
  const levels = p.levels ?? []
  const stops = sliderStops(levels)
  const current = p.items.find((x) => x.checked)
  const hasControl = !!p.onThinking && p.items.length > 0 && !!current && stops.length >= 2
  const selSeg = selectedSegment(levels, p.thinking ?? null, p.defaultLevel)
  const restLevel = stops.length ? (stops[restStopIndex(stops, selSeg, p.defaultLevel)] ?? null) : selSeg
  const shownLevel = preview !== undefined ? preview : (selSeg ?? restLevel)

  const finish = () => {
    setPreview(undefined)
    setOpen(false)
    btn.current?.focus()
  }
  const toggle = () => {
    if (open) return close()
    const nextView: PickerView = hasControl ? 'control' : 'models'
    setPreview(undefined)
    setView(nextView)
    setOpen(true)
    if (nextView === 'control') requestAnimationFrame(() => route.current?.focus())
  }
  useEffect(() => {
    if (open && view === 'control' && !hasControl) setView('models')
  }, [open, view, hasControl])

  const toControl = () => {
    if (!hasControl) return finish()
    setPreview(undefined)
    setView('control')
    requestAnimationFrame(() => route.current?.focus())
  }
  const chooseEffort = (l: Thinking | null) => {
    if (l === null) {
      if (p.thinking != null) p.onThinking?.(null)
      return
    }
    if (l !== p.thinking) p.onThinking?.(l)
  }
  const pick = (it: PickerItem) => {
    pushRecent(storage, it.id)
    if (!it.checked) p.onModel(it.id)
    finish()
  }
  const controlKeys = (e: React.KeyboardEvent) => {
    const focusables = [...(wrap.current?.querySelectorAll<HTMLElement>('.ym-control [data-nav], .ym-control [role="slider"]') ?? [])]
    const i = focusables.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!focusables.length) return
      e.preventDefault()
      const d = e.key === 'ArrowDown' ? 1 : -1
      focusables[(i + d + focusables.length) % focusables.length]?.focus()
    } else if (e.key === 'ArrowRight' && e.target === route.current) {
      e.preventDefault()
      setView('models')
    }
  }
  const routeName = current ? (current.name ?? current.label) : t('Choose model')
  return (
    <div className="menu-wrap model-picker ym" ref={wrap}>
      {p.trigger({
        open,
        openView: open ? view : null,
        toggle,
        ref: btn,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': id,
        ...(p.hint?.length ? { 'aria-describedby': `${id}-tip` } : {}),
      })}
      {!open && !!p.hint?.length && (
        <span className="ym-pill-tip" role="tooltip" id={`${id}-tip`} data-testid="model-chip-tip">
          {p.hint.map((h, i) => (
            <span key={i} className={i ? 'ym-pill-tip-sub' : 'ym-pill-tip-main'}>
              {h}
            </span>
          ))}
        </span>
      )}
      {open && (
        <div
          id={id}
          className={`ym-pop ${view}${fold ? ' ym-fold' : ''}`}
          role="dialog"
          aria-label={t('Model and thinking')}
          data-testid="model-picker"
          data-view={view}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return
            e.preventDefault()
            e.stopPropagation()
            finish()
          }}
        >
          {view === 'control' && hasControl ? (
            <div className="ym-control" onKeyDown={controlKeys}>
              {p.thinking != null && (
                <button
                  type="button"
                  className="ym-reset"
                  data-nav
                  data-testid="effort-reset"
                  title={t('Reset to default')}
                  aria-label={t('Reset to default')}
                  onClick={() => chooseEffort(null)}
                >
                  <RotateCw size={13} />
                </button>
              )}
              <div className="ym-head-stack">
                {fold && <div className="ym-effort-label">{t('Thinking effort')}</div>}
                <div className="ym-effort-title" data-testid="effort-level">
                  {levelName(shownLevel)}
                </div>
                <button
                  ref={route}
                  type="button"
                  className="ym-route"
                  data-nav
                  data-testid="model-route"
                  aria-label={t('Select model')}
                  title={current ? `${current.section} · ${routeName}` : routeName}
                  onClick={() => setView('models')}
                >
                  {fold && <FoldSprite size={26} />}
                  <span className="ym-route-name">{routeName}</span>
                  <ChevronRight size={12} className="ym-route-chev" aria-hidden />
                </button>
              </div>
              <div className="ym-effort" data-testid="model-effort-rows">
                {fold && shownLevel && <div className="ym-effort-description">{t(THINKING_INFO[shownLevel].description)}</div>}
                <div className="ym-track-wrap">
                  <FluidSlider
                    stops={stops}
                    value={selSeg}
                    onChange={chooseEffort}
                    onPreview={setPreview}
                    label={t('Thinking effort')}
                    defaultStop={p.defaultLevel ?? null}
                    {...(p.reducedMotion !== undefined ? { reducedMotion: p.reducedMotion } : {})}
                  />
                </div>
              </div>
            </div>
          ) : (
            <ModelPickerList
              fold={fold}
              id={id}
              items={p.items}
              recent={p.items.length >= FILTER_FROM ? recent : []}
              {...(p.defaultId ? { defaultId: p.defaultId } : {})}
              canGoBack={hasControl}
              onBack={toControl}
              onClose={finish}
              onPick={pick}
              onManage={() => (finish(), p.onManage())}
            />
          )}
        </div>
      )}
    </div>
  )
}
