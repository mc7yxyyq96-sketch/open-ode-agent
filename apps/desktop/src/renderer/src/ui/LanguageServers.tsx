// BL-072c: Settings → Language servers. Which servers the agent can use in this folder (and where each was found),
// what runs right now with its open files and problems, Start / Restart / Stop, recent start failures and the
// "check every edit" (auto-diagnostics) switch with where its value comes from.
import type { AgentClient } from '@ode/client'
import type { LspStatusResponse } from '@ode/server'
import { Braces, Check, ChevronRight, CircleAlert, CircleCheck, CircleX, Copy, Play, Power, RefreshCw, Square, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import {
  actionNote,
  autoDiagText,
  autoNote,
  commandLine,
  failureText,
  idleText,
  levelText,
  logToggleText,
  openFilesText,
  problemsText,
  runningTimes,
  runningTitle,
  serversSummary,
  serverStateText,
  sortServers,
  switchOn,
  type AutoDiagLevel,
} from '../lib/language-servers'
import { whenText } from '../lib/code-index'
import { serverError } from '../lib/core-text'
import { Spinner } from './Tool'
import { t } from '../i18n'

type Props = {
  client: AgentClient
  cwd: string
  home?: string
  onClose(): void
  /** screenshots/tests: start from this status instead of asking the server */
  initial?: LspStatusResponse
}

const homeShortLog = (log: string, home?: string) => (home && home.length > 1 ? log.split(home + '/').join('~/') : log)
const short = (p: string, home?: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p)
type Busy = null | 'auto' | 'level' | 'stopAll' | `${'start' | 'restart' | 'stop'}:${string}`

export function LanguageServersPage({ client, cwd, home, onClose, initial }: Props) {
  const [data, setData] = useState<LspStatusResponse | undefined>(initial)
  const [busy, setBusy] = useState<Busy>(null)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState<string>()
  // BL-256: failed starts whose stderr is unfolded (key `id\0root`)
  const [openLogs, setOpenLogs] = useState<ReadonlySet<string>>(new Set())
  const toggleLog = (key: string) =>
    setOpenLogs((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  const load = useCallback(async () => {
    try {
      setData(await client.lspStatus(cwd || undefined))
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, cwd])
  useEffect(() => {
    if (!initial) void load()
  }, [load, initial])
  // keep "used 2m ago" and running servers fresh while the page is open
  useEffect(() => {
    if (initial) return
    const id = setInterval(() => void load(), 5000)
    return () => clearInterval(id)
  }, [load, initial])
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

  async function act(kind: 'start' | 'restart' | 'stop' | 'stopAll', id?: string, root?: string, name = '') {
    setBusy(kind === 'stopAll' ? 'stopAll' : `${kind}:${id}\0${root}`)
    setError(undefined)
    try {
      const r =
        kind === 'stopAll'
          ? await client.lspAction('stop', { ...(cwd ? { cwd } : {}) })
          : kind === 'stop'
            ? await client.lspAction('stop', {
                id,
                root,
                ...(cwd ? { cwd } : {}),
              })
            : await client.lspAction(kind, {
                id: id!,
                root: root!,
                ...(cwd ? { cwd } : {}),
              })
      setData(r.status)
      if (r.ok) setNote(actionNote(kind, name, r))
      // a failed start is listed under "Couldn't start" already; only say it here when it isn't
      else if (!r.status.failed.some((f) => f.id === id && f.root === root)) setError(actionNote(kind, name, r))
    } catch (e: any) {
      setError(serverError(e.message))
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function toggleAuto(on: boolean) {
    setBusy('auto')
    setError(undefined)
    try {
      setData(await client.setAutoDiagnostics(on, cwd || undefined))
      setNote(autoNote(on))
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(null)
    }
  }

  async function setLevel(level: AutoDiagLevel) {
    setBusy('level')
    setError(undefined)
    try {
      setData(await client.setAutoDiagnosticsLevel(level, cwd || undefined))
      setNote(level === 'warnings' ? t('Edits now report new warnings too.') : t('Edits now report errors only.'))
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(null)
    }
  }

  function copy(text: string) {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(text)
        setTimeout(() => setCopied(undefined), 1500)
      },
      () => {},
    )
  }

  const auto = data && autoDiagText(data.autoDiagnostics, home)
  const on = data ? switchOn(data.autoDiagnostics) : false
  const level = data && levelText(data.autoDiagnostics, home)
  const isRunning = (id: string) => !!data?.running.some((r) => r.id === id && cwd && r.root === cwd)
  const isStarting = (id: string, root: string) => !!data?.starting.some((r) => r.id === id && r.root === root)

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="ext-page ci-page ls-page pop-in"
        role="dialog"
        aria-label={t('Language servers')}
        aria-modal="true"
        data-testid="language-servers"
      >
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <Braces size={16} />
            </span>
            <div>
              <h2>{t('Language servers')}</h2>
              <div className="faint xsmall">
                {t(
                  'The same servers your editor uses. They give the agent real type errors, go to definition, find references and safe renames.',
                )}
              </div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close language servers')}>
            <X size={15} />
          </button>
        </header>
        <div className="rm-body ci-body" aria-live="polite">
          {note && (
            <div className="ext-note" role="status" data-testid="ls-note">
              <Check size={13} /> {note}
            </div>
          )}
          {error && (
            <div className="ag-error" role="alert" data-testid="ls-error">
              <CircleAlert size={13} /> {error}
            </div>
          )}
          {!data && !error && (
            <div className="panel-empty">
              <Spinner /> {t('Looking for language servers…')}
            </div>
          )}
          {data && auto && (
            <>
              {data.allOff && (
                <div className="small ci-warn-note" data-testid="ls-all-off">
                  <CircleAlert size={12} /> {t('All language servers are turned off by ODE_LSP=off in the environment.')}
                </div>
              )}
              <section className={`ci-card ${on || data.autoDiagnostics.on ? 'tone-ok' : ''}`} data-testid="ls-auto">
                <div className="ci-card-head">
                  <span className="ci-card-icon">{data.autoDiagnostics.on ? <CircleCheck size={16} /> : <Power size={16} />}</span>
                  <div className="ci-card-text">
                    <div className="ci-card-title">{auto.title}</div>
                  </div>
                  <span className="grow" />
                  {busy === 'auto' && <Spinner />}
                  <button
                    className={`switch ${(auto.locked ? data.autoDiagnostics.on : on) ? 'on' : ''}`}
                    role="switch"
                    aria-checked={auto.locked ? data.autoDiagnostics.on : on}
                    aria-label={auto.title}
                    disabled={auto.locked || busy === 'auto'}
                    onClick={() => void toggleAuto(!on)}
                    data-testid="ls-auto-switch"
                  >
                    <span className="knob" />
                  </button>
                </div>
                <div className="small ci-detail">{auto.detail}</div>
                <div
                  className={`xsmall ${data.autoDiagnostics.source === 'env' || data.autoDiagnostics.source === 'project' ? 'ls-source-strong' : 'faint'}`}
                  data-testid="ls-auto-source"
                  data-source={data.autoDiagnostics.source}
                >
                  {auto.source}
                </div>
                {level && (
                  <div className={`ls-level ${data.autoDiagnostics.on ? '' : 'is-off'}`} data-testid="ls-level">
                    <span className="small ls-level-label" id="ls-level-label">
                      {level.label}
                    </span>
                    <div className="seg ls-level-seg" role="radiogroup" aria-labelledby="ls-level-label">
                      {level.options.map((o) => (
                        <button
                          key={o.value}
                          role="radio"
                          aria-checked={(level.locked ? data.autoDiagnostics.level : level.value) === o.value}
                          className={(level.locked ? data.autoDiagnostics.level : level.value) === o.value ? 'on' : ''}
                          disabled={level.locked || busy === 'level'}
                          title={o.hint}
                          onClick={() => (o.value === level.value ? undefined : void setLevel(o.value))}
                          data-testid={`ls-level-${o.value}`}
                        >
                          {o.value === 'warnings' ? <TriangleAlert size={12} aria-hidden /> : <CircleX size={12} aria-hidden />} {o.label}
                        </button>
                      ))}
                    </div>
                    {busy === 'level' && <Spinner />}
                    {level.source && (
                      <div className="xsmall ls-source-strong ls-level-source" data-testid="ls-level-source">
                        {level.source}
                      </div>
                    )}
                  </div>
                )}
              </section>

              <div className="ls-section-head">
                <h3 className="rm-section faint xsmall">{runningTitle(data)}</h3>
                <span className="grow" />
                {data.running.length > 1 && (
                  <button className="btn sm ghost" disabled={!!busy} onClick={() => void act('stopAll')} data-testid="ls-stop-all">
                    {busy === 'stopAll' ? <Spinner /> : <Square size={12} />} {t('Stop all')}
                  </button>
                )}
              </div>
              {data.running.length === 0 && data.starting.length === 0 && (
                <div className="ci-row ls-empty faint small" data-testid="ls-none-running">
                  {idleText(data.idleMs)}
                </div>
              )}
              {data.running.length + data.starting.length > 0 && (
                <div className="ci-rows">
                  {data.starting.map((s) => (
                    <div key={`s:${s.id}:${s.root}`} className="ci-row" data-testid="ls-starting">
                      <span className="ci-row-icon">
                        <Spinner />
                      </span>
                      <div className="ci-row-text">
                        <div className="ci-row-title">{s.name}</div>
                        <div className="faint xsmall mono ci-root">{short(s.root, home)}</div>
                      </div>
                      <span className="grow" />
                      <span className="faint xsmall">{t('Starting…')}</span>
                    </div>
                  ))}
                  {data.running.map((r) => {
                    const p = problemsText(r)
                    const key = `${r.id}\0${r.root}`
                    const here = !!cwd && r.root === cwd
                    return (
                      <div
                        key={key}
                        className={`ci-row ls-run tone-${p.tone === 'bad' ? 'warn' : 'ok'}`}
                        data-testid="ls-running"
                        data-id={r.id}
                      >
                        <span className="ci-row-icon">
                          <span className="ls-live" aria-hidden />
                        </span>
                        <div className="ci-row-text">
                          <div className="ci-row-title">
                            {r.name} {here && <span className="ls-chip">{t('this folder')}</span>}
                          </div>
                          <div className="faint xsmall mono ci-root" title={r.root}>
                            {short(r.root, home)}
                          </div>
                          <div className="xsmall ls-meta">
                            <span className="faint">{runningTimes(r)}</span>
                            <span className="faint">{openFilesText(r.openFiles)}</span>
                            <span className={`ls-problems tone-${p.tone}`}>{p.text}</span>
                            {r.pid ? <span className="faint mono">pid {r.pid}</span> : null}
                          </div>
                        </div>
                        <span className="grow" />
                        <button
                          className="btn sm"
                          disabled={!!busy}
                          onClick={() => void act('restart', r.id, r.root, r.name)}
                          title={t('Stop and start again, e.g. after installing packages')}
                          data-testid="ls-restart"
                        >
                          {busy === `restart:${key}` ? <Spinner /> : <RefreshCw size={12} />} {t('Restart')}
                        </button>
                        <button
                          className="btn sm ghost"
                          disabled={!!busy}
                          onClick={() => void act('stop', r.id, r.root, r.name)}
                          data-testid="ls-stop"
                        >
                          {busy === `stop:${key}` ? <Spinner /> : <Square size={12} />} {t('Stop')}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}

              {data.failed.length > 0 && (
                <>
                  <div className="ls-section-head">
                    <h3 className="rm-section faint xsmall">{t('Couldn’t start')}</h3>
                  </div>
                  <div className="ci-rows">
                    {data.failed.map((f) => {
                      const key = `${f.id}\0${f.root}`
                      const why = failureText(f, home)
                      const open = openLogs.has(key)
                      return (
                        <div key={`f:${key}`} className="ci-row tone-warn ls-failed" data-testid="ls-failed" data-id={f.id}>
                          <span className="ci-row-icon">
                            <CircleAlert size={15} />
                          </span>
                          <div className="ci-row-text">
                            <div className="ci-row-title">
                              {f.name}{' '}
                              <span className="faint xsmall">
                                · {whenText(f.at)}
                                {why.exit ? ` · ${why.exit}` : ''}
                              </span>
                            </div>
                            {cwd && f.root !== cwd && (
                              <div className="faint xsmall mono ci-root" title={f.root}>
                                {short(f.root, home)}
                              </div>
                            )}
                            <div className="xsmall mono ls-err" title={f.error} data-testid="ls-failed-reason">
                              {why.reason}
                            </div>
                            {f.log && (
                              <button
                                className={`ls-log-toggle xsmall ${open ? 'open' : ''}`}
                                aria-expanded={open}
                                onClick={() => toggleLog(key)}
                                data-testid="ls-log-toggle"
                              >
                                <ChevronRight size={12} /> {logToggleText(open, f.log)}
                              </button>
                            )}
                            {f.log && open && (
                              <div className="ls-log" data-testid="ls-log">
                                <pre className="mono xsmall" tabIndex={0} aria-label={t('What {name} printed before it stopped', { name: f.name })}>
                                  {homeShortLog(f.log, home)}
                                </pre>
                                <button
                                  className="icon-btn xs ls-log-copy"
                                  onClick={() => copy(f.log!)}
                                  title={t('Copy output')}
                                  aria-label={t('Copy output')}
                                >
                                  {copied === f.log ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                              </div>
                            )}
                          </div>
                          <span className="grow" />
                          <button
                            className="btn sm"
                            disabled={!!busy}
                            onClick={() => void act('start', f.id, f.root, f.name)}
                            data-testid="ls-retry"
                          >
                            {busy === `start:${key}` ? <Spinner /> : <RefreshCw size={12} />} {t('Try again')}
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </>
              )}

              <div className="ls-section-head">
                <h3 className="rm-section faint xsmall">{t('Known servers')}</h3>
                <span className="grow" />
                <span className="faint xsmall">{serversSummary(data.servers)}</span>
              </div>
              <div className="ci-rows">
                {sortServers(data.servers).map((s) => {
                  const key = `${s.id}\0${cwd}`
                  const running = isRunning(s.id)
                  // a failed start already has Try again above
                  const failedHere = !!data.failed.some((f) => f.id === s.id && f.root === cwd)
                  const st = serverStateText(s, failedHere && !running)
                  return (
                    <div
                      key={s.id}
                      className={`ci-row ls-server state-${s.state}`}
                      data-testid="ls-server"
                      data-id={s.id}
                      data-state={s.state}
                    >
                      <span className="ci-row-icon ls-ext mono xsmall">{s.extensions[0]?.replace('.', '') ?? '?'}</span>
                      <div className="ci-row-text">
                        <div className="ci-row-title">
                          {s.name} <span className={`ls-chip tone-${st.tone}`}>{st.label}</span>
                        </div>
                        <div className="faint xsmall">
                          <span className="mono">{s.extensions.join(' ')}</span> · {st.detail}
                        </div>
                        {s.state === 'found' && s.command && (
                          <div className="faint xsmall mono ci-root" title={commandLine(s)} data-testid="ls-command">
                            {commandLine(s, home)}
                          </div>
                        )}
                        {s.state === 'missing' && (
                          <div className="ls-install">
                            <code className="xsmall">{s.install}</code>
                            <button
                              className="icon-btn xs"
                              onClick={() => copy(s.install)}
                              title={t('Copy install command')}
                              aria-label={t('Copy install command')}
                            >
                              {copied === s.install ? <Check size={12} /> : <Copy size={12} />}
                            </button>
                          </div>
                        )}
                      </div>
                      <span className="grow" />
                      {s.state === 'found' && cwd && !running && !failedHere && (
                        <button
                          className="btn sm"
                          disabled={!!busy || isStarting(s.id, cwd)}
                          onClick={() => void act('start', s.id, cwd, s.name)}
                          title={t('Start it for this folder now instead of on first use')}
                          data-testid="ls-start"
                        >
                          {busy === `start:${key}` || isStarting(s.id, cwd) ? <Spinner /> : <Play size={12} />} {t('Start')}
                        </button>
                      )}
                      {running && <span className="ls-chip tone-ok">{t('Running')}</span>}
                    </div>
                  )
                })}
              </div>

              <div className="rm-foot faint xsmall">
                {t(
                  'Ode Agent looks in the folder’s node_modules/.bin first, then on PATH. Set ODE_LSP_<ID> to a command to use another server, or to off to skip one.',
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
