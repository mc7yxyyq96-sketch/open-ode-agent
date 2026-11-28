// BL-091b: Settings → Sandbox. Mode, network, backend status (with the fix), and the paths a sandboxed command can write.
import type { AgentClient } from '@ode/client'
import type { SandboxResponse } from '@ode/server'
import { Check, CircleAlert, Globe, Lock, PencilLine, Shield, ShieldAlert, ShieldCheck, ShieldOff, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { BACKEND_LABEL, backendStatus, chosenMode, defaultOff, modeTag, modeUnusable, recommendedMode, SANDBOX_MODE_INFO, SANDBOX_MODE_ORDER, sandboxFallback, sandboxText, savedNote, workspacePath, workspaceTightened, type SandboxMode } from '../lib/sandbox'
import { CopyButton } from './Code'
import { Spinner } from './Tool'
import { t as tr } from '../i18n'
import { tj } from '../i18n/react'
import { serverError } from '../lib/core-text'

const MODE_ICON: Record<SandboxMode, React.ReactNode> = {
  'workspace-write': <ShieldCheck size={16} />,
  'read-only': <Shield size={16} />,
  full: <ShieldOff size={16} />,
}

type Props = {
  client: AgentClient
  cwd: string
  home?: string
  /** the page loaded or saved: keep the composer chip in step */
  onChange?: (s: SandboxResponse) => void
  onClose(): void
}

export function SandboxPage({ client, cwd, home, onChange, onClose }: Props) {
  const [data, setData] = useState<SandboxResponse>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    try {
      const r = await client.sandbox(cwd || undefined)
      setData(r)
      onChange?.(r)
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, cwd, onChange])
  useEffect(() => void load(), [load])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(t)
  }, [note])

  async function save(patch: { mode?: SandboxMode | null; network?: boolean }) {
    setBusy(true)
    setError(undefined)
    try {
      const after = await client.setSandbox(patch)
      setNote(savedNote(patch, after))
      await load()
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(false)
    }
  }

  const mine: SandboxMode = data ? chosenMode(data) : 'full'
  const offByDefault = data && defaultOff(data)
  const effective = data?.policy.mode
  const off = effective === 'full'
  const status = data && backendStatus(data.support)
  const broken = !!data && !data.support.available
  const tighter = data && workspaceTightened(data)
  const file = data?.settingsFile && workspacePath(data.settingsFile, undefined, home)
  // BL-209: the saved mode can't start here (Windows): commands run unsandboxed and ask first; one click fixes it
  const fallback = data && sandboxFallback(data)
  const recommended = data && recommendedMode(data)
  const netOn = off ? !!data?.user.network : !!data?.policy.network

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page sbx-page pop-in" role="dialog" aria-label={tr('Sandbox')} aria-modal="true">
        <header className="ext-head">
          <div className="ext-title">
            <span className={`ext-title-icon sbx-title-icon ${off ? 'off' : broken ? 'bad' : 'on'}`}>{off ? <ShieldOff size={16} /> : broken ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}</span>
            <div>
              <h2>{tr('Sandbox')}</h2>
              <div className="faint xsmall">{tr('Run the agent’s shell commands in an OS sandbox, so a bad command can’t touch files outside this folder or reach the network. Approvals still apply on top.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={tr('Close (Esc)')} aria-label={tr('Close sandbox settings')}>
            <X size={15} />
          </button>
        </header>
        <div className="rm-body sbx-body" aria-live="polite">
          {note && (
            <div className="ext-note" role="status">
              <Check size={13} /> {note}
            </div>
          )}
          {error && (
            <div className="ag-error" role="alert">
              <CircleAlert size={13} /> {error}
            </div>
          )}
          {!data && !error && (
            <div className="panel-empty">
              <Spinner /> {tr('Checking the sandbox…')}
            </div>
          )}
          {data && status && (
            <>
              {fallback && (
                <div className="sbx-default-off sbx-fallback" role="alert" data-testid="sandbox-fallback">
                  <span className="sbx-default-off-icon">
                    <ShieldAlert size={16} />
                  </span>
                  <div>
                    <div className="sbx-default-off-title">{tr('The sandbox you picked can’t start on this machine')}</div>
                    <div className="small">
                      {tr('You saved “{mode}”, but {reason}. So commands don’t all fail, they run without the sandbox for now, and the agent asks before every command, even in Auto mode.', {
                        mode: SANDBOX_MODE_INFO[fallback.from].label,
                        reason: fallback.reason,
                      })}
                    </div>
                    <button className="btn sm primary sbx-fallback-fix" disabled={busy} data-testid="sandbox-fallback-fix" onClick={() => void save({ mode: 'full', ...(data.user.network ? { network: false } : {}) })}>
                      {tr('Use Off (ask me every time)')}
                    </button>
                  </div>
                </div>
              )}
              {offByDefault && (
                <div className="sbx-default-off" role="note" data-testid="sandbox-default-off">
                  <span className="sbx-default-off-icon">
                    <ShieldAlert size={16} />
                  </span>
                  <div>
                    <div className="sbx-default-off-title">{tr('The sandbox is off on this machine')}</div>
                    <div className="small">
                      {tr('It’s on by default (workspace write, network off) wherever it works, but here {reason}. Until that’s fixed, the agent’s commands run with your full access and approvals are the only guard.', { reason: offByDefault.reason })}
                    </div>
                  </div>
                </div>
              )}
              <div className={`sbx-status tone-${status.tone}`} data-tone={status.tone}>
                <span className="sbx-status-icon">{status.tone === 'ok' ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}</span>
                <div className="sbx-status-text">
                  <div className="sbx-status-title">{status.title}</div>
                  {status.detail && <div className="faint xsmall mono sbx-status-detail">{status.detail}</div>}
                  {status.fix && <div className="small sbx-fix">{status.fix}</div>}
                  {status.command && (
                    <div className="sbx-cmd">
                      <code className="mono">{status.command}</code>
                      <CopyButton text={status.command} label={tr('Copy command')} />
                    </div>
                  )}
                  {status.tone === 'bad' && mine !== 'full' && !fallback && (
                    <div className="small sbx-blocking">
                      <CircleAlert size={12} /> {tr('The sandbox is on but can’t start, so the agent’s commands will fail until you fix this or turn it off.')}
                    </div>
                  )}
                </div>
                <span className="grow" />
                <span className="sbx-backend faint xsmall">{BACKEND_LABEL[data.support.backend]}</span>
              </div>

              <h3 className="rm-section faint xsmall">{tr('Mode')}</h3>
              <div className="sbx-modes" role="radiogroup" aria-label={tr('Sandbox mode')}>
                {SANDBOX_MODE_ORDER.map((m) => {
                  const info = SANDBOX_MODE_INFO[m]
                  const on = mine === m
                  const tag = modeTag(data, m)
                  const unusable = modeUnusable(data, m)
                  return (
                    <button
                      key={m}
                      role="radio"
                      aria-checked={on}
                      className={`sbx-mode ${m} ${on ? 'on' : ''} ${unusable ? 'unusable' : ''}`}
                      data-mode={m}
                      disabled={busy || unusable}
                      title={unusable ? tr('Can’t run on this system') : undefined}
                      onClick={() => !on && void save({ mode: m })}
                    >
                      <span className="sbx-mode-icon">{MODE_ICON[m]}</span>
                      <span className="sbx-mode-text">
                        <span className="sbx-mode-label">
                          {info.label}
                          {m === recommended && <span className="sbx-rec">{tr('Recommended')}</span>}
                          {unusable && <span className="sbx-unusable">{tr('Can’t run here')}</span>}
                          {tag && (
                            <span className={`sbx-origin ${tag}`} title={tag === 'default' ? tr('Nothing picked in settings: this machine’s default') : tr('Saved in your settings')}>
                              {tag === 'default' ? tr('Default') : tr('Your choice')}
                            </span>
                          )}
                        </span>
                        <span className="faint xsmall">{m === 'full' && recommended === 'full' ? tr('Commands run with your full access, and the agent asks before each one unless you allowed it. The safe choice on this system.') : info.description}</span>
                      </span>
                      <span className={`sbx-radio ${on ? 'on' : ''}`} aria-hidden />
                    </button>
                  )
                })}
              </div>
              {data.user.mode && (
                <div className="sbx-reset faint xsmall">
                  <span>
                    {tj('Saved as your choice. The default here is {mode}', { mode: <b>{SANDBOX_MODE_INFO[data.default.mode].label.toLowerCase()}</b> })}
                    {data.default.mode === 'full' && data.default.reason ? tr(' ({reason})', { reason: sandboxText(data.default.reason).replace(/[.。\s]+$/, '') }) : ''}{tr('.')}
                  </span>
                  <button className="link-btn" disabled={busy} onClick={() => void save({ mode: null })}>
                    {tr('Use the default')}
                  </button>
                </div>
              )}
              {tighter && (
                <div className="sbx-tight small" role="note">
                  <Lock size={12} /> {tighter}
                </div>
              )}

              <div className={`sbx-net ${off ? 'disabled' : ''}`}>
                <span className="sbx-net-icon">
                  <Globe size={15} />
                </span>
                <div className="sbx-net-text">
                  <div className="sbx-net-title">{tr('Network inside the sandbox')}</div>
                  <div className="faint xsmall">
                    {off ? tr('Only applies while the sandbox is on.') : data.policy.network ? tr('Commands can reach the internet (npm install, git fetch, curl).') : tr('Commands are offline. The agent can ask to run one command outside the sandbox when it needs the network.')}
                  </div>
                </div>
                <span className="grow" />
                <label className="xa-switch" title={netOn ? tr('Turn network off') : tr('Turn network on')}>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={netOn}
                    disabled={busy || off}
                    onChange={(e) => void save({ network: e.target.checked })}
                    aria-label={tr('Network inside the sandbox')}
                  />
                  <span className="xa-track" aria-hidden>
                    <span className="xa-thumb" />
                  </span>
                </label>
              </div>

              {!off && data.layout && (
                <>
                  <h3 className="rm-section faint xsmall">{tr('What commands can touch here')}</h3>
                  <div className="sbx-paths">
                    <div className="sbx-path-col">
                      <div className="sbx-path-head">
                        <PencilLine size={13} /> {tr('Writable')}
                      </div>
                      {data.layout.writable.length ? (
                        <ul>
                          {data.layout.writable.map((p) => {
                            const shown = workspacePath(p, cwd, home)
                            return (
                              <li key={p} className="mono" title={p}>
                                {shown}
                                {shown === '.' && <span className="faint sbx-this"> {tr('this folder')}</span>}
                              </li>
                            )
                          })}
                        </ul>
                      ) : (
                        <div className="faint xsmall">{tr('Nothing: read-only everywhere.')}</div>
                      )}
                    </div>
                    <div className="sbx-path-col">
                      <div className="sbx-path-head locked">
                        <Lock size={13} /> {tr('Locked, even inside writable folders')}
                      </div>
                      {data.layout.protect.length ? (
                        <ul>
                          {data.layout.protect.map((p) => (
                            <li key={p} className="mono" title={p}>
                              {workspacePath(p, cwd, home)}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="faint xsmall">{tr('Nothing extra.')}</div>
                      )}
                    </div>
                  </div>
                  <div className="faint xsmall sbx-everything">{tr('Everything else on the disk is read-only.')}</div>
                </>
              )}
              <div className="rm-foot faint xsmall">
                {tj('Saved in {file} under {key}, for every workspace. A workspace’s own {local} can only make it stricter. Applies from the next message; a running turn keeps its sandbox.', {
                  file: <span className="mono">{file ?? '~/.ode/settings.json'}</span>,
                  key: <span className="mono">sandbox</span>,
                  local: <span className="mono">.agent/settings.json</span>,
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
