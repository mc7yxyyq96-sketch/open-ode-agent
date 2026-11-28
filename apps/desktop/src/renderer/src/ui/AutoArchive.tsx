// AR-a 自动归档: the panel (switch + days, a preview before it is turned on, the archived list with one-click restore and
// "undo this tidy-up", and the idle chats it will never touch, with the reason). Opened from the palette or the sidebar's
// Archived header; mounted by the always-on RiskSwitchesHost so App.tsx gets no new lines. Nothing here deletes a chat.
import type { AgentClient } from '@ode/client'
import type { AutoArchivePreview, AutoArchiveResponse, SessionSummary } from '@ode/server'
import { Archive, ArchiveRestore, Eye, ShieldCheck, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { t, tn } from '../i18n'
import { serverError } from '../lib/core-text'
import { archivedRows, autoArchiveUi, closeAutoArchive, DAY_CHOICES, folderOf, idleLabel, lastSweepLine, previewLine, reasonChips, reasonLabel, setAutoArchiveTab, shortDate, statusLine, type AutoArchiveTab } from '../lib/auto-archive'
import { Spinner } from './Tool'
import './auto-archive.css'

export type AutoArchiveClient = Pick<AgentClient, 'autoArchive' | 'setAutoArchive' | 'autoArchivePreview' | 'runAutoArchive' | 'undoAutoArchive' | 'restoreArchived' | 'keepFromAutoArchive' | 'listSessions'>

const SHOW = 200

export function AutoArchiveHost({ client }: { client: AutoArchiveClient | undefined }) {
  const ui = useSyncExternalStore(autoArchiveUi.subscribe, autoArchiveUi.get)
  if (!ui.open || !client) return null
  return <AutoArchivePanel client={client} tab={ui.tab} onTab={setAutoArchiveTab} onClose={closeAutoArchive} />
}

export function AutoArchivePanel(props: { client: AutoArchiveClient; tab: AutoArchiveTab; onTab(t: AutoArchiveTab): void; onClose(): void }) {
  const { client, tab } = props
  const [info, setInfo] = useState<AutoArchiveResponse>()
  const [days, setDays] = useState<number>()
  const [preview, setPreview] = useState<AutoArchivePreview>()
  const [sessions, setSessions] = useState<SessionSummary[]>()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const want = days ?? info?.settings.days
  const run = useCallback(async (f: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await f()
      setError(undefined)
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(false)
    }
  }, [])
  const reload = useCallback(async () => {
    const [a, s] = await Promise.all([client.autoArchive(), client.listSessions()])
    setInfo(a)
    setSessions(s)
    return a
  }, [client])
  useEffect(() => void run(reload), [run, reload])
  // the preview follows the days field (nothing changes until you turn it on)
  useEffect(() => {
    if (want === undefined) return
    let live = true
    client.autoArchivePreview(want).then((p) => live && setPreview(p), (e) => live && setError(serverError(e.message)))
    return () => void (live = false)
  }, [client, want, info])
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [props.onClose])

  const on = !!info?.settings.enabled
  const limits = info?.limits ?? { min: 1, max: 365, default: 30 }
  const pickDays = (n: number) => {
    if (!Number.isInteger(n) || n < limits.min || n > limits.max) return
    setDays(n)
    if (on) void run(async () => (setInfo(await client.setAutoArchive({ days: n })), await reload()))
  }
  const toggle = (next: boolean) => {
    if (!next) return void run(async () => (setInfo(await client.setAutoArchive({ enabled: false })), setConfirming(false), setNote(undefined)))
    // turning on: the preview comes first, and its button turns it on
    props.onTab('preview')
    setConfirming(true)
  }
  const turnOn = () =>
    run(async () => {
      const r = await client.setAutoArchive({ enabled: true, ...(want !== undefined ? { days: want } : {}) })
      setConfirming(false)
      setNote(r.swept ? t('Turned on. {n} chats moved to Archived — nothing was deleted.', { n: r.swept.archived }) : t('Turned on.'))
      await reload()
    })
  const restore = (ids: string[]) =>
    run(async () => {
      const r = await client.restoreArchived(ids)
      setNote(tn(r.restored ?? 0, 'Restored {n} chat.', 'Restored {n} chats.'))
      await reload()
    })
  const undo = () =>
    run(async () => {
      const r = await client.undoAutoArchive()
      setNote(tn(r.restored ?? 0, 'Put back {n} chat from the last tidy-up.', 'Put back {n} chats from the last tidy-up.'))
      await reload()
    })
  const keep = (id: string, k: boolean) => run(async () => (await client.keepFromAutoArchive(id, k), await reload()))
  const tidy = () =>
    run(async () => {
      const r = await client.runAutoArchive()
      setNote(t('Tidied up: {n} archived, {k} kept.', { n: r.swept?.archived ?? 0, k: r.swept?.kept ?? 0 }))
      await reload()
    })

  const archived = sessions ? archivedRows(sessions) : []
  const chips = reasonChips(preview)
  const undoable = info?.lastSweep?.undoable ?? 0
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && props.onClose()} data-testid="auto-archive">
      <div className="sheet aa-panel pop-in" role="dialog" aria-labelledby="aa-title" aria-modal="true">
        <h2 id="aa-title">
          <Archive size={16} /> {t('Auto-archive')}
          <button className="btn ghost icon aa-close" onClick={props.onClose} aria-label={t('Close')}>
            <X size={14} />
          </button>
        </h2>
        <p className="aa-lead">{t('Chats nobody has touched for a while move to Archived by themselves. Nothing is deleted: archived chats stay searchable, come back in one click, and come back by themselves when something new happens in them.')}</p>

        <div className={`aa-switch-row ${on ? 'on' : ''}`}>
          <div className="aa-switch-text">
            <div className="aa-switch-title">{t('Archive idle chats automatically')}</div>
            <div className="aa-sub" data-testid="aa-status">
              {statusLine(info)}
            </div>
          </div>
          <label className="xa-switch" title={on ? t('Turn auto-archive off') : t('Turn auto-archive on (shows the preview first)')}>
            <input type="checkbox" role="switch" checked={on} disabled={!info || busy} onChange={(e) => toggle(e.target.checked)} aria-label={t('Auto-archive')} data-testid="aa-switch" />
            <span className="xa-track" aria-hidden>
              <span className="xa-thumb" />
            </span>
          </label>
        </div>

        <div className="aa-days" role="group" aria-label={t('Days without activity')}>
          <span className="aa-days-label">{t('Days without activity')}</span>
          {DAY_CHOICES.map((n) => (
            <button key={n} className={`aa-chip ${want === n ? 'on' : ''}`} onClick={() => pickDays(n)} disabled={busy} aria-pressed={want === n} data-testid={`aa-days-${n}`}>
              {t('{n} days', { n })}
            </button>
          ))}
          <input className="aa-days-input" type="number" min={limits.min} max={limits.max} value={want ?? ''} onChange={(e) => pickDays(Number(e.target.value))} aria-label={t('Days (custom)')} data-testid="aa-days-input" />
        </div>

        <div className="aa-tabs" role="tablist">
          {(
            [
              ['preview', t('Preview'), preview?.archiveCount],
              ['archived', t('Archived'), archived.length],
              ['kept', t('Never archived'), preview?.keptCount],
            ] as const
          ).map(([id, label, n]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`aa-tab ${tab === id ? 'on' : ''}`} onClick={() => props.onTab(id)} data-testid={`aa-tab-${id}`}>
              {label}
              {n !== undefined && <span className="aa-count">{n}</span>}
            </button>
          ))}
        </div>

        {note && (
          <div className="aa-note ok" role="status" data-testid="aa-note">
            {note}
          </div>
        )}
        {error && (
          <div className="aa-note err" role="alert">
            {error}
          </div>
        )}

        <div className="aa-body">
          {tab === 'preview' && (
            <>
              {!preview ? (
                <div className="aa-empty">
                  <Spinner size={14} />
                </div>
              ) : (
                <>
                  <div className="aa-summary" data-testid="aa-summary">
                    <Eye size={13} /> {previewLine(preview)}
                  </div>
                  {preview.archive.length ? (
                    <ul className="aa-list" data-testid="aa-preview-list">
                      {preview.archive.slice(0, SHOW).map((x) => (
                        <li key={x.id} className="aa-row">
                          <div className="aa-row-main">
                            <div className="aa-row-title">{x.title || t('New chat')}</div>
                            <div className="aa-sub">
                              {folderOf(x.cwd)} · {idleLabel(x.idleDays)}
                            </div>
                          </div>
                          <button className="btn ghost sm" onClick={() => keep(x.id, true)} disabled={busy} title={t('Never auto-archive this chat')} data-testid="aa-keep">
                            <ShieldCheck size={13} /> {t('Keep')}
                          </button>
                        </li>
                      ))}
                      {preview.archiveCount > SHOW && <li className="aa-more">{t('…and {n} more', { n: preview.archiveCount - SHOW })}</li>}
                    </ul>
                  ) : (
                    <div className="aa-empty">{t('No chat has been idle that long. Nothing would move.')}</div>
                  )}
                </>
              )}
            </>
          )}

          {tab === 'archived' && (
            <>
              {info?.lastSweep && (
                <div className="aa-summary" data-testid="aa-last">
                  <span>{lastSweepLine(info)}</span>
                  {undoable > 0 && (
                    <button className="btn ghost sm" onClick={undo} disabled={busy} data-testid="aa-undo">
                      <Undo2 size={13} /> {tn(undoable, 'Undo this tidy-up ({n})', 'Undo this tidy-up ({n})')}
                    </button>
                  )}
                </div>
              )}
              {archived.length ? (
                <ul className="aa-list" data-testid="aa-archived-list">
                  {archived.slice(0, SHOW).map((x) => (
                    <li key={x.id} className="aa-row">
                      <div className="aa-row-main">
                        <div className="aa-row-title">
                          {x.title}
                          <span className={`aa-tag ${x.auto ? 'auto' : ''}`}>{x.auto ? t('Auto') : t('By you')}</span>
                        </div>
                        <div className="aa-sub">
                          {x.folder} · {t('archived {when}', { when: shortDate(x.at) })}
                        </div>
                      </div>
                      <button className="btn sm" onClick={() => restore([x.id])} disabled={busy} data-testid="aa-restore">
                        <ArchiveRestore size={13} /> {t('Restore')}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="aa-empty">{t('No archived chats.')}</div>
              )}
            </>
          )}

          {tab === 'kept' && (
            <>
              <div className="aa-summary">
                <ShieldCheck size={13} /> {t('Idle, but never archived automatically:')}
              </div>
              {chips.length > 0 && (
                <div className="aa-chips" data-testid="aa-reasons">
                  {chips.map((c) => (
                    <span key={c.reason} className="aa-reason">
                      {reasonLabel(c.reason)} <b>{c.n}</b>
                    </span>
                  ))}
                </div>
              )}
              {preview?.kept.length ? (
                <ul className="aa-list" data-testid="aa-kept-list">
                  {preview.kept.slice(0, SHOW).map((x) => (
                    <li key={x.id} className="aa-row">
                      <div className="aa-row-main">
                        <div className="aa-row-title">{x.title || t('New chat')}</div>
                        <div className="aa-sub">
                          {folderOf(x.cwd)} · {idleLabel(x.idleDays)}
                        </div>
                        <div className="aa-chips">
                          {(x.reasons ?? []).map((r) => (
                            <span key={r} className={`aa-reason ${r}`}>
                              {reasonLabel(r)}
                            </span>
                          ))}
                        </div>
                      </div>
                      {x.reasons?.includes('kept') && (
                        <button className="btn ghost sm" onClick={() => keep(x.id, false)} disabled={busy} data-testid="aa-unkeep">
                          {t('Allow archiving')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="aa-empty">{t('None right now.')}</div>
              )}
            </>
          )}
        </div>

        <div className="aa-foot">
          {confirming && !on ? (
            <>
              <span className="aa-sub" data-testid="aa-confirm-text">
                {preview ? tn(preview.archiveCount, 'Turning it on moves {n} chat to Archived now, then checks once a day.', 'Turning it on moves {n} chats to Archived now, then checks once a day.') : ''}
              </span>
              <span className="grow" />
              <button className="btn ghost" onClick={() => setConfirming(false)} disabled={busy}>
                {t('Cancel')}
              </button>
              <button className="btn primary" onClick={() => void turnOn()} disabled={busy || !preview} data-testid="aa-turn-on">
                {busy && <Spinner size={12} />} {t('Turn on')}
              </button>
            </>
          ) : (
            <>
              <span className="aa-sub">{info ? tn(info.archived, '{n} archived chat in total', '{n} archived chats in total') : ''}</span>
              <span className="grow" />
              {on && (
                <button className="btn" onClick={() => void tidy()} disabled={busy} data-testid="aa-run">
                  {t('Tidy up now')}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
