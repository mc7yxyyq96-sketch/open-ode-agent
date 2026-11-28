// BL-070c: Settings → Code index. What the RepoMap / code tools know about this folder, the disk cache behind it,
// the background threads, and Rebuild / Clear. Clearing only deletes index cache files, never code.
import type { AgentClient } from '@ode/client'
import type { CodeIndexResponse } from '@ode/server'
import { Check, CircleAlert, CircleCheck, Cpu, Eye, FileCode2, HardDrive, Network, RefreshCw, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { buildSource, clearedNote, diskText, indexHeadline, indexNotes, indexTiles, langShares, parserView, rebuiltNote, watchView, workerText } from '../lib/code-index'
import { serverError } from '../lib/core-text'
import { Spinner } from './Tool'
import { t } from '../i18n'
import { tj } from '../i18n/react'

type Props = {
  client: AgentClient
  cwd: string
  home?: string
  onClose(): void
  /** screenshots/tests: start from this status instead of asking the server */
  initial?: CodeIndexResponse
}

const short = (p: string, home?: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p)

export function CodeIndexPage({ client, cwd, home, onClose, initial }: Props) {
  const [data, setData] = useState<CodeIndexResponse | undefined>(initial)
  const [busy, setBusy] = useState<null | 'rebuild' | 'clear' | 'clearAll'>(null)
  const [confirmAll, setConfirmAll] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    if (!cwd) return
    try {
      setData(await client.codeIndex(cwd))
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, cwd])
  useEffect(() => {
    if (!initial) void load()
  }, [load, initial])
  // BL-070c watch: the index refreshes itself in the background, so keep the numbers live while the page is open
  useEffect(() => {
    if (initial || !cwd) return
    const id = setInterval(() => void load(), 5000)
    return () => clearInterval(id)
  }, [load, initial, cwd])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    if (!note) return
    const id = setTimeout(() => setNote(undefined), 4000)
    return () => clearTimeout(id)
  }, [note])

  async function act(kind: 'rebuild' | 'clear' | 'clearAll') {
    setBusy(kind)
    setError(undefined)
    setConfirmAll(false)
    if (kind === 'rebuild' && data) setData({ ...data, rebuilding: true })
    try {
      if (kind === 'rebuild') {
        const s = await client.rebuildCodeIndex(cwd)
        setData(s)
        setNote(rebuiltNote(s))
      } else {
        const r = await client.clearCodeIndex(kind === 'clearAll' ? 'all' : cwd)
        setNote(clearedNote(r, kind === 'clearAll'))
        if (r.status) setData(r.status)
        else await load()
      }
    } catch (e: any) {
      setError(serverError(e.message))
      await load()
    } finally {
      setBusy(null)
    }
  }

  const head = data && indexHeadline(data)
  const shares = langShares(data?.memory.build?.languages)
  const src = data && buildSource(data)
  const notes = data ? indexNotes(data) : []
  const disk = data && diskText(data)
  const workers = data && workerText(data.workers)
  const parser = data && parserView(data)
  const watch = data ? watchView(data) : null

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page ci-page pop-in" role="dialog" aria-label={t('Code index')} aria-modal="true" data-testid="code-index">
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <Network size={16} />
            </span>
            <div>
              <h2>{t('Code index')}</h2>
              <div className="faint xsmall">{t('The map of files and declarations behind the agent’s code tools (repo map, outline, symbols, impact, call tree). It builds itself on first use and only re-reads files that changed.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close code index')}>
            <X size={15} />
          </button>
        </header>
        <div className="rm-body ci-body" aria-live="polite">
          {note && (
            <div className="ext-note" role="status" data-testid="ci-note">
              <Check size={13} /> {note}
            </div>
          )}
          {error && (
            <div className="ag-error" role="alert">
              <CircleAlert size={13} /> {error}
            </div>
          )}
          {!cwd && <div className="panel-empty">{t('Open a folder first')}</div>}
          {cwd && !data && !error && (
            <div className="panel-empty">
              <Spinner /> {t('Checking the code index…')}
            </div>
          )}
          {data && head && (
            <>
              <section className={`ci-card tone-${head.tone}`} data-testid="ci-card" data-tone={head.tone}>
                <div className="ci-card-head">
                  <span className="ci-card-icon">{data.rebuilding ? <Spinner /> : head.tone === 'ok' ? <CircleCheck size={16} /> : head.tone === 'warn' ? <CircleAlert size={16} /> : <Network size={16} />}</span>
                  <div className="ci-card-text">
                    <div className="ci-card-title">{head.title}</div>
                    <div className="mono xsmall faint ci-root" title={data.root}>
                      {short(data.root, home)}
                    </div>
                  </div>
                  <span className="grow" />
                  <button className="btn sm primary" disabled={!!busy || data.rebuilding} onClick={() => void act('rebuild')} data-testid="ci-rebuild">
                    {busy === 'rebuild' ? <Spinner /> : <RefreshCw size={13} />} {busy === 'rebuild' ? t('Rebuilding…') : t('Rebuild index')}
                  </button>
                </div>
                <div className="small ci-detail">{head.detail}</div>
                <div className="ci-tiles">
                  {indexTiles(data).map((x) => (
                    <div key={x.key} className="ci-tile" data-tile={x.key}>
                      <div className="ci-tile-value">{x.value}</div>
                      <div className="ci-tile-label faint xsmall">{x.label}</div>
                    </div>
                  ))}
                </div>
                {shares.length > 0 && (
                  <div className="ci-langs" data-testid="ci-langs">
                    <div className="ci-langbar" aria-hidden>
                      {shares.map((l) => (
                        <span key={l.lang} className={`ci-seg lang-${l.lang}`} style={{ width: `${l.pct}%` }} />
                      ))}
                    </div>
                    <div className="ci-legend">
                      {shares.map((l) => (
                        <span key={l.lang} className="ci-legend-item xsmall">
                          <span className={`ci-dot lang-${l.lang}`} />
                          {l.label} <span className="faint">{l.n.toLocaleString('en-US')}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {src && <div className="faint xsmall ci-src">{src}</div>}
                {notes.map((n) => (
                  <div key={n} className="small ci-warn-note">
                    <CircleAlert size={12} /> {n}
                  </div>
                ))}
              </section>

              <h3 className="rm-section faint xsmall">{t('Saved on disk')}</h3>
              <div className="ci-rows">
                <div className="ci-row" data-testid="ci-disk-folder">
                  <span className="ci-row-icon">
                    <HardDrive size={15} />
                  </span>
                  <div className="ci-row-text">
                    <div className="ci-row-title">{t('This folder')}</div>
                    <div className="faint xsmall">{disk!.folder}</div>
                  </div>
                  <span className="grow" />
                  <button className="btn sm" disabled={!!busy || (!data.disk.exists && !data.memory.loaded)} onClick={() => void act('clear')} data-testid="ci-clear">
                    {busy === 'clear' ? <Spinner /> : <Trash2 size={13} />} {t('Clear')}
                  </button>
                </div>
                {data.disk.on && (
                  <div className="ci-row" data-testid="ci-disk-all">
                    <span className="ci-row-icon">
                      <HardDrive size={15} />
                    </span>
                    <div className="ci-row-text">
                      <div className="ci-row-title">{t('All cached folders')}</div>
                      <div className="faint xsmall">{disk!.all}</div>
                    </div>
                    <span className="grow" />
                    {confirmAll ? (
                      <span className="ci-confirm">
                        <span className="small">{t('Clear all?')}</span>
                        <button className="btn sm danger" disabled={!!busy} onClick={() => void act('clearAll')} data-testid="ci-clear-all-yes">
                          {t('Clear all')}
                        </button>
                        <button className="btn sm ghost" onClick={() => setConfirmAll(false)}>
                          {t('Cancel')}
                        </button>
                      </span>
                    ) : (
                      <button className="btn sm" disabled={!!busy || !data.cache.folders} onClick={() => setConfirmAll(true)} data-testid="ci-clear-all">
                        {busy === 'clearAll' ? <Spinner /> : <Trash2 size={13} />} {t('Clear all…')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <h3 className="rm-section faint xsmall">{t('Background reading')}</h3>
              <div className="ci-rows">
              {watch && (
                <div className={`ci-row tone-${watch.tone}`} data-testid="ci-watch" data-busy={watch.busy || undefined}>
                  <span className="ci-row-icon">{watch.busy ? <Spinner /> : <Eye size={15} />}</span>
                  <div className="ci-row-text">
                    <div className="ci-row-title">{t('Kept up to date')}</div>
                    {watch.text.map((l) => (
                      <div key={l} className="faint xsmall">
                        {l}
                      </div>
                    ))}
                    {watch.last && (
                      <div className="xsmall ci-watch-last" data-testid="ci-watch-last">
                        {watch.last}
                        {watch.changed.length > 0 && (
                          <span className="ci-watch-files">
                            {watch.changed.map((f) => (
                              <span key={f} className="ci-watch-file mono" title={f}>
                                {f.slice(f.lastIndexOf('/') + 1)}
                              </span>
                            ))}
                            {watch.more > 0 && <span className="faint">{t('+{n} more', { n: watch.more })}</span>}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div className={`ci-row tone-${workers!.tone}`} data-testid="ci-workers">
                <span className="ci-row-icon">
                  <Cpu size={15} />
                </span>
                <div className="ci-row-text">
                  <div className="ci-row-title">{t('Worker threads')}</div>
                  <div className="faint xsmall">{workers!.text}</div>
                </div>
              </div>
              {parser && (
                <div className={`ci-row tone-${parser.tone}`} data-testid="ci-parser">
                  <span className="ci-row-icon">
                    <FileCode2 size={15} />
                  </span>
                  <div className="ci-row-text">
                    <div className="ci-row-title">
                      {t('Reading declarations')} <span className="ci-parser-name mono xsmall">{parser.title}</span>
                    </div>
                    <div className="faint xsmall">{parser.text}</div>
                    {parser.note && (
                      <div className="xsmall ci-watch-last" data-testid="ci-parser-note">
                        {parser.note}
                      </div>
                    )}
                  </div>
                </div>
              )}
              </div>

              <div className="rm-foot faint xsmall">
                {tj('Clearing only deletes index files in {dir}; your code is never touched. A cleared folder is indexed again the next time the agent uses a code tool there.', {
                  dir: <span className="mono">{data.cache.dir ? short(data.cache.dir, home) : '~/.ode/cache/repo-map'}</span>,
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
