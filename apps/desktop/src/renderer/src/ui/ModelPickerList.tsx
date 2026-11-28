/**
 * Codex-style `Select model` list view of the composer's model menu (ModelPicker.tsx):
 * subtle `Select model` header, two-line `Default / Recommended set of models` row, compact single-line model rows
 * with `✓` on the active model, hidden scrollbars (smooth wheel/trackpad scrolling with zero horizontal overflow),
 * non-overlapping hover marquee, and type-to-filter.
 */
import { Check, Search, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CODING_PICK, LOCAL_BADGE, MEDIA_BADGE, type MediaGroup, type PickerItem } from '../lib/model-picker'
import { t } from '../i18n'
import { FILTER_FROM, pickerRows } from './ModelPicker'

export interface ModelPickerListProps {
  id: string
  items: PickerItem[]
  recent: string[]
  defaultId?: string
  /** there is a control view to go back to (else ← / Esc close) */
  canGoBack: boolean
  onBack(): void
  onClose(): void
  onPick(it: PickerItem): void
  onManage(): void
}

export const badgeText = (b: string) => (b === CODING_PICK ? t('Coding pick') : b === MEDIA_BADGE.image ? t('Image') : b === MEDIA_BADGE.video ? t('Video') : b === LOCAL_BADGE ? t('Local') : b)
const badgeClass = (it: PickerItem) => (it.badge === CODING_PICK ? ' coding' : it.group === 'image' || it.group === 'video' ? ` media ${it.group}` : it.badge === LOCAL_BADGE ? ' local' : '')

/** hover marquee: how far a clipped name has to travel to show its end (0 = it fits) */
export const overflowPx = (el: HTMLElement | null): number => (el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0)

export function ModelPickerList(p: ModelPickerListProps) {
  const [active, setActive] = useState(0)
  const [q, setQ] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const byPointer = useRef(false)
  const GROUP_TITLE: Record<MediaGroup, string> = { chat: t('Chat models'), image: t('Image models'), video: t('Video models') }
  const rows = pickerRows(p.items, q, p.recent, (g) => GROUP_TITLE[g], t('Recent'))
  const enabled = rows.map((r, i) => (r.it.disabled ? -1 : i)).filter((i) => i >= 0)
  const filterable = p.items.length >= FILTER_FROM
  const showDefault = !!p.defaultId && p.items.length > 0 && !q
  useEffect(() => {
    const cur = rows.findIndex((r) => r.it.checked && !r.it.disabled && !r.key.startsWith('recent:'))
    byPointer.current = false
    setActive(cur >= 0 ? cur : (enabled[0] ?? 0))
    requestAnimationFrame(() => list.current?.focus())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (q) {
      byPointer.current = false
      setActive(enabled[0] ?? 0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  useEffect(() => {
    if (byPointer.current) {
      byPointer.current = false
      return
    }
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  const choose = (i: number) => {
    const it = rows[i]?.it
    if (it && !it.disabled) p.onPick(it)
  }
  const move = (d: number) => {
    if (!enabled.length) return
    const pos = enabled.indexOf(active)
    setActive(enabled[(pos + d + enabled.length) % enabled.length] ?? active)
  }
  const back = () => (p.canGoBack ? p.onBack() : p.onClose())
  const keys = (e: React.KeyboardEvent) => {
    const inList = e.target === list.current
    if (e.key === 'ArrowDown') (e.preventDefault(), move(1))
    else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1))
    else if (e.key === 'Home' && inList) (e.preventDefault(), setActive(enabled[0] ?? 0))
    else if (e.key === 'End' && inList) (e.preventDefault(), setActive(enabled[enabled.length - 1] ?? 0))
    else if (e.key === 'Enter' || (e.key === ' ' && inList)) (e.preventDefault(), choose(active))
    else if (e.key === 'ArrowLeft' && inList && p.canGoBack) (e.preventDefault(), p.onBack())
    else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (q) {
        setQ('')
        list.current?.focus()
      } else back()
    } else if (inList && e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      setQ((x) => x + e.key)
      requestAnimationFrame(() => search.current?.focus())
    } else if (e.key === 'Backspace' && inList && q) (e.preventDefault(), setQ((x) => x.slice(0, -1)))
  }
  return (
    <div className="ym-models" onKeyDown={keys}>
      <div className="ym-subhead">
        {p.canGoBack ? (
          <button type="button" className="ym-back" data-testid="model-back" onClick={back} aria-label={t('Back')}>
            {t('Select model')}
          </button>
        ) : (
          <span className="ym-subhead-title" data-testid="model-back">
            {t('Select model')}
          </span>
        )}
      </div>
      {(filterable || q) && (
        <label className="ym-search">
          <Search size={12} aria-hidden />
          <input ref={search} value={q} placeholder={t('Filter models')} aria-label={t('Filter models')} data-testid="model-filter" onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      <div ref={list} className="ym-list" role="listbox" tabIndex={-1} aria-label={t('Model')} aria-activedescendant={rows.length && active < rows.length ? `${p.id}-${active}` : undefined}>
        {showDefault && (
          <button
            type="button"
            className="ym-default"
            data-testid="model-default"
            tabIndex={-1}
            title={t('Recommended set of models')}
            onClick={() => {
              const it = p.items.find((x) => x.id === p.defaultId) ?? ({ id: p.defaultId!, label: p.defaultId!, section: '', disabled: false, checked: false } as PickerItem)
              p.onPick(it)
            }}
          >
            <span className="ym-default-t">{t('Default')}</span>
            <span className="ym-default-s">{t('Recommended set of models')}</span>
          </button>
        )}
        {rows.map((r, i) => {
          const it = r.it
          const isRecent = r.key.startsWith('recent:')
          return (
            <div key={r.key} className="ym-row-wrap">
              {r.group && (
                <div className="ym-group" data-testid={`mp-group-${isRecent ? 'recent' : (it.group ?? 'chat')}`}>
                  {r.group}
                </div>
              )}
              {r.section && (
                <div className="ym-section">
                  {it.tint && <span className="ym-dot-tint" style={{ background: it.tint }} />}
                  {r.section}
                </div>
              )}
              <div
                id={`${p.id}-${i}`}
                data-i={i}
                data-id={it.id}
                role="option"
                aria-selected={!!it.checked}
                aria-disabled={it.disabled || undefined}
                title={`${it.section} · ${it.name ?? it.label}`}
                className={`ym-row${i === active ? ' active' : ''}${it.disabled ? ' disabled' : ''}${it.checked ? ' on' : ''}${isRecent ? ' recent' : ''}`}
                onPointerMove={() => {
                  if (it.disabled || i === active) return
                  byPointer.current = true
                  setActive(i)
                }}
                onPointerEnter={(e) => {
                  const name = e.currentTarget.querySelector<HTMLElement>('.ym-name')
                  const inner = e.currentTarget.querySelector<HTMLElement>('.ym-name-t')
                  const ov = name && inner ? Math.max(0, inner.scrollWidth - name.clientWidth) : overflowPx(name)
                  name?.style.setProperty('--ov', `${ov}px`)
                  name?.classList.toggle('scroll', ov > 0)
                }}
                onClick={() => choose(i)}
              >
                <span className="ym-name">
                  <span className="ym-name-t">{it.name ?? it.label}</span>
                </span>
                {isRecent && <span className="ym-from">{it.section}</span>}
                {it.badge && <span className={`ym-tag${badgeClass(it)}`}>{badgeText(it.badge)}</span>}
                <span className="ym-check" aria-hidden>
                  {it.checked && <Check size={14} strokeWidth={2.2} />}
                </span>
              </div>
            </div>
          )
        })}
        {!rows.length && q && <div className="ym-empty">{t('No model matches “{q}”', { q })}</div>}
        {!p.items.length && (
          <div className="ym-empty none" data-testid="model-empty">
            <span>{t('No models yet. Add an API key or start a local model server.')}</span>
            <button type="button" className="btn primary sm" data-testid="model-add-empty" onClick={p.onManage}>
              <Settings2 size={13} />
              {t('Manage models and connections…')}
            </button>
          </div>
        )}
      </div>
      {p.items.length > 0 && (
        <button type="button" className="ym-manage" data-testid="model-manage" onClick={p.onManage}>
          <Settings2 size={12} />
          {t('Manage models and connections…')}
        </button>
      )}
    </div>
  )
}
