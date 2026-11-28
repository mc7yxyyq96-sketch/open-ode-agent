// BL-080d: header chip + popover to pick which installed plugins this session loads.
import { Blocks, Check, Puzzle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { monogram, tintOf } from '../lib/extensions'
import { pickChip, togglePick, type PickRow, type PluginPick } from '../lib/session-plugins'
import { useOutside } from './hooks'

export function SessionPlugins({
  rows,
  pick,
  busy,
  saving,
  compact,
  isDefault,
  onChange,
  onDefault,
  onManage,
  variant = 'header',
}: {
  rows: PickRow[]
  pick: PluginPick
  /** a turn is running: the pick can't change until it ends */
  busy: boolean
  saving?: boolean
  /** icon + count only (narrow header) */
  compact?: boolean
  /** the current pick is this folder's default for new sessions */
  isDefault: boolean
  onChange(p: PluginPick): void
  onDefault(on: boolean): void
  onManage(): void
  /** 'header' chip, or the quieter chip in the new-session "Runs in" line */
  variant?: 'header' | 'start'
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const wrap = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useOutside(wrap, open, close)
  useEffect(() => {
    if (!open) return
    setActive(Math.max(0, rows.findIndex((r) => r.available)))
    requestAnimationFrame(() => list.current?.focus())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const chip = pickChip(rows, pick)
  if (!chip) return null
  const avail = rows.filter((r) => r.available)
  const locked = busy || !!saving
  const toggle = (r: PickRow) => !locked && r.available && onChange(togglePick(rows, pick, r.name))
  const move = (d: number) => {
    const idx = rows.map((r, i) => (r.available ? i : -1)).filter((i) => i >= 0)
    if (!idx.length) return
    const pos = idx.indexOf(active)
    setActive(idx[(pos + d + idx.length) % idx.length]!)
  }
  const allOn = pick === null
  const noneOn = avail.length > 0 && avail.every((r) => !r.on)
  return (
    <div className={`menu-wrap plugpick-wrap ${variant}`} ref={wrap}>
      <button
        ref={btn}
        className={`chip plugin-chip ${variant === 'header' ? 'static' : ''} ${chip.narrowed ? 'narrowed' : ''} ${open ? 'on' : ''} ${compact ? 'compact' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('Plugins: {label}', { label: chip.label })}
        title={`${chip.title} · ${t('click to choose')}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Puzzle size={12} />
        <span className="plugin-chip-label">{compact ? chip.short : chip.label}</span>
      </button>
      {open && (
        <div
          className={`menu pop bottom ${variant === 'header' ? 'end' : 'start'} plugpick`}
          role="dialog"
          aria-label={t('Plugins in this session')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
              btn.current?.focus()
            }
          }}
        >
          <div className="plugpick-head">
            <div className="plugpick-title">{t('Plugins in this session')}</div>
            <div className={`plugpick-sub ${busy ? 'warn' : ''}`} role="status">
              {busy ? t('Wait for the turn to finish to change this') : saving ? t('Saving…') : t('Skills, commands, agents and MCP tools · applies from the next message')}
            </div>
            <div className="plugpick-quick" role="group" aria-label={t('Quick pick')}>
              <button className={`plugpick-q ${allOn ? 'on' : ''}`} disabled={locked || allOn} onClick={() => onChange(null)} title={t('Every enabled plugin, including ones you install later')}>
                {t('All enabled')}
              </button>
              <button className={`plugpick-q ${noneOn ? 'on' : ''}`} disabled={locked || noneOn || !avail.length} onClick={() => onChange([])}>
                {t('None')}
              </button>
            </div>
          </div>
          <div
            className="plugpick-list"
            ref={list}
            role="group"
            aria-label={t('Installed plugins')}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), move(1))
              else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1))
              else if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                const r = rows[active]
                if (r) toggle(r)
              }
            }}
          >
            {rows.map((r, i) => (
              <div
                key={r.name}
                data-name={r.name}
                role="menuitemcheckbox"
                aria-checked={r.on}
                aria-disabled={!r.available || locked || undefined}
                className={`plugpick-row ${r.on ? 'on' : ''} ${r.available ? '' : 'unavailable'} ${i === active ? 'active' : ''}`}
                onPointerMove={() => r.available && i !== active && setActive(i)}
                onClick={() => toggle(r)}
              >
                <span className={`ext-avatar sm t-${tintOf(r.name)}`} aria-hidden>
                  {monogram(r.name)}
                </span>
                <span className="plugpick-body">
                  <span className="plugpick-name">
                    {r.name} <span className="faint mono xsmall">v{r.version}</span>
                  </span>
                  <span className="plugpick-facts">{r.reason ?? r.facts}</span>
                </span>
                <span className={`plugpick-box ${r.on ? 'on' : ''}`} aria-hidden>
                  {r.on && <Check size={12} strokeWidth={3} />}
                </span>
              </div>
            ))}
          </div>
          <div className="plugpick-foot">
            <label className="plugpick-default" title={t('New sessions in this folder start with this pick')}>
              <input type="checkbox" checked={isDefault} onChange={(e) => onDefault(e.target.checked)} />
              <span>{t('Use for new sessions in this folder')}</span>
            </label>
            <button
              className="link plugpick-manage"
              onClick={() => {
                setOpen(false)
                onManage()
              }}
            >
              <Blocks size={12} /> {t('Manage in Extensions')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
