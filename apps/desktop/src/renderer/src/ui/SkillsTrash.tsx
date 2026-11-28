// BL-395j: the skills library's "Recently removed" section — removed / replaced skills come back with one click
import type { SkillTrashEntry } from '@ode/server'
import { ChevronDown, ChevronRight, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { t } from '../i18n'
import { Spinner } from './Tool'

/** local "YYYY-MM-DD HH:MM" */
export function trashTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function trashLine(x: SkillTrashEntry): string {
  const where = x.scope === 'project' ? t('This project') : t('Your skills')
  const what = x.reason === 'replaced' ? t('Replaced {time}', { time: trashTime(x.removedAt) }) : t('Removed {time}', { time: trashTime(x.removedAt) })
  return `${where} · ${what}`
}

export interface SkillsTrashProps {
  items: SkillTrashEntry[]
  days: number
  busy: string | null
  /** open on its own right after a removal */
  open: boolean
  onToggle(): void
  onRestore(x: SkillTrashEntry): void
  onPurge(x: SkillTrashEntry): void
}

export function SkillsTrashSection(p: SkillsTrashProps) {
  const [confirm, setConfirm] = useState<string | null>(null)
  if (!p.items.length) return null
  return (
    <section className="skl-group skl-trash" data-layer="trash" data-testid="skl-trash">
      <header className="skl-group-h">
        <button type="button" className="link skl-trash-toggle" aria-expanded={p.open} data-testid="skl-trash-toggle" onClick={p.onToggle}>
          {p.open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <h4>{t('Recently removed')}</h4>
        </button>
        <span className="faint xsmall">{t('Removed or replaced skills, kept {days} days — put one back where it was', { days: p.days })}</span>
        <span className="skl-count">{p.items.length}</span>
      </header>
      {p.open && (
        <ul className="skl-list">
          {p.items.map((x) => (
            <li key={x.id} className="skl-row off" data-skill={x.name} data-trash-id={x.id}>
              <span className={`ext-avatar sm k-skill t-${(x.name.charCodeAt(0) % 6) + 1}`} aria-hidden>
                <Trash2 size={14} />
              </span>
              <div className="ext-row-main">
                <div className="skl-title">
                  {x.name} <span className="skl-tag muted">{x.reason === 'replaced' ? t('Replaced') : t('Removed')}</span>
                </div>
                <div className="faint xsmall ellipsis" title={x.description}>
                  {x.description || t('(no description)')}
                </div>
                <div className="faint xsmall skl-meta">{trashLine(x)}</div>
              </div>
              <div className="skl-acts">
                <button type="button" className="btn sm" data-act="restore-skill" disabled={!!p.busy} onClick={() => p.onRestore(x)}>
                  {p.busy === `rs:${x.id}` ? <Spinner /> : <RotateCcw size={13} />} {t('Restore')}
                </button>
                {confirm === x.id ? (
                  <button type="button" className="btn sm danger" data-act="purge-skill-sure" disabled={!!p.busy} onClick={() => (setConfirm(null), p.onPurge(x))}>
                    {t('Delete for good?')}
                  </button>
                ) : (
                  <button type="button" className="icon-btn danger" data-act="purge-skill" title={t('Delete for good')} aria-label={t('Delete {name} for good', { name: x.name })} disabled={!!p.busy} onClick={() => setConfirm(x.id)}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
