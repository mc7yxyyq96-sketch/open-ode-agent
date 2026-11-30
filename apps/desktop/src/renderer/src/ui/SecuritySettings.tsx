// Settings → Security & privacy: intranet (enterprise) mode, the outbound allowlist, masking (脱敏) before text leaves
// the computer, and the state of local data encryption. Reads and saves GET/PUT /api/enterprise.
import type { AgentClient } from '@ode/client'
import type { EnterprisePutBody, EnterpriseResponse, ProxyPutBody, ProxyResponse, RefineSettingsResponse } from '@ode/server'
import { Check, CircleAlert, Copy, Lock, ShieldAlert, ShieldCheck, ShieldOff, X } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { t } from '../i18n'
import { dataKeyText } from './About'
import { serverError } from '../lib/core-text'
import { badAllowEntry, editableBody, egressSummary, isLocked, listText, MASK_KIND_LABEL, MASK_KINDS, maskedTotal, parseList, storageSummary, type MaskKind, type Tone } from '../lib/security-settings'
import { Spinner } from './Tool'
import './security.css'

const TONE_ICON: Record<Tone, ReactNode> = { ok: <ShieldCheck size={16} />, warn: <ShieldAlert size={16} />, off: <ShieldOff size={16} /> }

export function Switch({ on, disabled, label, onChange, testid }: { on: boolean; disabled?: boolean; label: string; onChange(v: boolean): void; testid?: string }) {
  return (
    <label className="xa-switch">
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} data-testid={testid} />
      <span className="xa-track" aria-hidden>
        <span className="xa-thumb" />
      </span>
    </label>
  )
}

export function Row({ title, sub, locked, children }: { title: string; sub?: string; locked?: boolean; children: ReactNode }) {
  return (
    <div className="sec-row">
      <div className="sec-row-text">
        <div className="sec-row-title">
          {title}
          {locked && (
            <span className="sec-locked" title={t('Set by your administrator')}>
              <Lock size={11} /> {t('Managed')}
            </span>
          )}
        </div>
        {sub && <div className="faint xsmall">{sub}</div>}
      </div>
      {children}
    </div>
  )
}

/** a list edited as text (one entry per line), saved when the field loses focus */
function ListField({ value, disabled, label, placeholder, warn, onSave, testid }: { value: string[]; disabled?: boolean; label: string; placeholder: string; warn?: (x: string) => boolean; onSave(v: string[]): void; testid?: string }) {
  const [text, setText] = useState(listText(value))
  useEffect(() => setText(listText(value)), [value.join('\n')])
  const bad = warn ? parseList(text).filter(warn) : []
  return (
    <div className="sec-list">
      <textarea
        className="sec-textarea mono"
        aria-label={label}
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        rows={Math.min(8, Math.max(3, parseList(text).length + 1))}
        spellCheck={false}
        data-testid={testid}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const next = parseList(text)
          if (next.join('\n') !== value.join('\n')) onSave(next)
        }}
      />
      {bad.length > 0 && (
        <div className="small sec-warn">
          <CircleAlert size={12} /> {t('These don’t look like a host, *.domain, IP or CIDR: {list}', { list: bad.join(', ') })}
        </div>
      )}
    </div>
  )
}

export function SecuritySettingsPage({ client, onClose }: { client: AgentClient; onClose(): void }) {
  const [data, setData] = useState<EnterpriseResponse>()
  const [keyNote, setKeyNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()

  const load = useCallback(async () => {
    try {
      setData(await client.enterprise())
    } catch (e: any) {
      setError(serverError(e?.message ?? String(e)))
    }
  }, [client])
  useEffect(() => {
    void load()
    void window.agent?.dataKeyNote?.().then(setKeyNote, () => {})
  }, [load])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    if (!note) return
    const id = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(id)
  }, [note])

  async function save(b: EnterprisePutBody) {
    if (!data) return
    const body = editableBody(data.locked, b)
    if (!Object.keys(body).length) return
    setBusy(true)
    setError(undefined)
    try {
      const r = await client.setEnterprise(body)
      setData(r)
      setNote(r.restartNeeded ? t('Saved. Restart Open Ode Agent for this to take effect.') : t('Saved'))
    } catch (e: any) {
      setError(serverError(e?.message ?? String(e)))
    } finally {
      setBusy(false)
    }
  }

  const p = data?.policy
  const lk = (f: string) => !!data && isLocked(data.locked, f)
  const eg = data && egressSummary(data)
  const st = data && storageSummary(data.storage)
  const off = !p?.enabled

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page sec-page pop-in" role="dialog" aria-label={t('Security & privacy')} aria-modal="true" data-testid="security-page">
        <header className="ext-head">
          <div className="ext-title">
            <span className={`ext-title-icon sec-title-icon tone-${eg?.tone ?? 'off'}`}>{TONE_ICON[eg?.tone ?? 'off']}</span>
            <div>
              <h2>{t('Security & privacy')}</h2>
              <div className="faint xsmall">{t('Open Ode Agent sends no telemetry and never updates itself. These settings decide what may leave this computer when the agent talks to a model or a tool reaches the network.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close security settings')}>
            <X size={15} />
          </button>
        </header>
        <div className="rm-body sec-body" aria-live="polite">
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
              <Spinner /> {t('Loading…')}
            </div>
          )}
          {data && p && eg && st && (
            <>
              <div className={`sec-status tone-${eg.tone}`} data-testid="security-status">
                <span className="sec-status-icon">{TONE_ICON[eg.tone]}</span>
                <div className="small">{t(eg.text, eg.vars)}</div>
              </div>
              {!data.applied && <div className="small sec-warn">{t('This app started without the policy; changes apply after a restart.')}</div>}

              <h3 className="rm-section faint xsmall">{t('Intranet mode')}</h3>
              <Row title={t('Enterprise intranet mode')} sub={t('Limits outbound connections to the allowlist below and masks sensitive text before it reaches a model. Use local or intranet models for zero egress.')} locked={lk('enabled')}>
                <Switch on={p.enabled} disabled={busy || lk('enabled')} label={t('Enterprise intranet mode')} onChange={(v) => void save({ enabled: v })} testid="sec-enabled" />
              </Row>

              <h3 className="rm-section faint xsmall">{t('Outbound allowlist')}</h3>
              <Row title={t('Only allow listed destinations')} sub={t('Off: any address. On: everything else is refused in the agent core and in the app’s own network layer.')} locked={lk('egress.mode')}>
                <Switch on={p.egress.mode === 'allowlist'} disabled={busy || off || lk('egress.mode')} label={t('Only allow listed destinations')} onChange={(v) => void save({ egress: { mode: v ? 'allowlist' : 'open' } })} testid="sec-allowlist" />
              </Row>
              <ListField
                value={p.egress.allow}
                disabled={busy || off || lk('egress.allow')}
                label={t('Allowed destinations')}
                placeholder={t('One per line: host, host:port, *.example.internal, 10.0.0.0/8')}
                warn={badAllowEntry}
                onSave={(allow) => void save({ egress: { allow } })}
                testid="sec-allow-list"
              />
              <Row title={t('Allow private networks')} sub={t('Loopback, 10.x, 172.16–31.x, 192.168.x and other private ranges.')} locked={lk('egress.allowPrivateNetworks')}>
                <Switch on={p.egress.allowPrivateNetworks} disabled={busy || off || lk('egress.allowPrivateNetworks')} label={t('Allow private networks')} onChange={(v) => void save({ egress: { allowPrivateNetworks: v } })} />
              </Row>
              <Row title={t('Allow configured model hosts')} sub={t('The base URLs of the model connections you set up.')} locked={lk('egress.allowModelHosts')}>
                <Switch on={p.egress.allowModelHosts} disabled={busy || off || lk('egress.allowModelHosts')} label={t('Allow configured model hosts')} onChange={(v) => void save({ egress: { allowModelHosts: v } })} />
              </Row>
              {data.blocked.length > 0 && (
                <details className="sec-blocked">
                  <summary className="small">{t('Recently refused connections ({n})', { n: data.blocked.length })}</summary>
                  <ul className="mono xsmall">
                    {data.blocked.map((b, i) => (
                      <li key={i}>
                        {b.host}
                        {b.port ? `:${b.port}` : ''} <span className="faint">{new Date(b.at).toLocaleString()}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              <h3 className="rm-section faint xsmall">{t('Masking')}</h3>
              <Row title={t('Mask sensitive text before it leaves')} sub={t('Replaces matches with stable placeholders such as <EMAIL_1> in what is sent to the model; answers and tool arguments get the real values back. The mapping stays in memory only. Masking is not encryption.')} locked={lk('redaction.enabled')}>
                <Switch on={p.redaction.enabled} disabled={busy || lk('redaction.enabled')} label={t('Mask sensitive text before it leaves')} onChange={(v) => void save({ redaction: { enabled: v } })} testid="sec-masking" />
              </Row>
              <div className="sec-kinds" role="group" aria-label={t('What to mask')}>
                {MASK_KINDS.map((k: MaskKind) => {
                  const on = p.redaction.kinds.includes(k)
                  return (
                    <button
                      key={k}
                      className={`sec-chip ${on ? 'on' : ''}`}
                      aria-pressed={on}
                      disabled={busy || !p.redaction.enabled || lk('redaction.kinds')}
                      onClick={() => void save({ redaction: { kinds: on ? p.redaction.kinds.filter((x) => x !== k) : [...p.redaction.kinds, k] } })}
                    >
                      {t(MASK_KIND_LABEL[k])}
                      {data.redacted?.[k] ? <span className="faint"> · {data.redacted[k]}</span> : null}
                    </button>
                  )
                })}
              </div>
              <ListField
                value={p.redaction.internalDomains}
                disabled={busy || !p.redaction.enabled || lk('redaction.internalDomains')}
                label={t('Internal domains')}
                placeholder={t('Internal domains to mask, one per line (subdomains included)')}
                onSave={(internalDomains) => void save({ redaction: { internalDomains } })}
              />
              <ListField
                value={p.redaction.terms}
                disabled={busy || !p.redaction.enabled || lk('redaction.terms')}
                label={t('Custom terms')}
                placeholder={t('Project code names, customer names… one per line')}
                onSave={(terms) => void save({ redaction: { terms } })}
              />
              <Row title={t('Skip masking for local and intranet models')} sub={t('When the model endpoint is on this computer or a private network, send text as is.')} locked={lk('redaction.skipForLocalModels')}>
                <Switch on={p.redaction.skipForLocalModels} disabled={busy || !p.redaction.enabled || lk('redaction.skipForLocalModels')} label={t('Skip masking for local and intranet models')} onChange={(v) => void save({ redaction: { skipForLocalModels: v } })} />
              </Row>
              {maskedTotal(data) > 0 && <div className="faint xsmall">{t('{n} placeholders made since the app started.', { n: maskedTotal(data) })}</div>}

              <RefineProxySection client={client} onError={setError} onNote={setNote} />

              <h3 className="rm-section faint xsmall">{t('Local data')}</h3>
              <div className={`sec-status tone-${st.tone}`} data-testid="security-storage">
                <span className="sec-status-icon">{TONE_ICON[st.tone]}</span>
                <div className="small">
                  {t(st.text, st.vars)}
                  {keyNote && <div className="faint xsmall">{dataKeyText(keyNote)}</div>}
                </div>
              </div>
              <Row title={t('Encrypt chats, memory and audit lines on disk')} sub={t('Settings, logs and files in your projects are not encrypted. Takes effect after a restart.')} locked={lk('storage.encrypt')}>
                <Switch on={p.storage.encrypt} disabled={busy || lk('storage.encrypt')} label={t('Encrypt chats, memory and audit lines on disk')} onChange={(v) => void save({ storage: { encrypt: v } })} />
              </Row>

              <div className="faint xsmall sec-files">
                {t('Saved to {file}', { file: data.userFile })}
                {data.locked.length > 0 && <> · {t('{n} settings are managed by your administrator', { n: data.locked.length })}</>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Settings → Security & privacy: the /refine hint and the local masking model proxy for tools on this computer */
function RefineProxySection({ client, onError, onNote }: { client: AgentClient; onError(e?: string): void; onNote(n: string): void }) {
  const [refine, setRefine] = useState<RefineSettingsResponse>()
  const [proxy, setProxy] = useState<ProxyResponse>()
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    void client.refineSettings().then(setRefine, () => {})
    void client.proxy().then(setProxy, () => {})
  }, [client])
  const run = async <T,>(f: () => Promise<T>, set: (v: T) => void) => {
    setBusy(true)
    onError(undefined)
    try {
      set(await f())
      onNote(t('Saved'))
    } catch (e: any) {
      onError(serverError(e?.message ?? String(e)))
    } finally {
      setBusy(false)
    }
  }
  const saveProxy = (b: ProxyPutBody) => run(() => client.setProxy(b), setProxy)
  const copy = (s: string) => void navigator.clipboard?.writeText(s).then(() => onNote(t('Copied')), () => {})
  return (
    <>
      <h3 className="rm-section faint xsmall">{t('Lesson review (/refine)')}</h3>
      {refine && (
        <>
          <Row title={t('Offer /refine')} sub={t('Type /refine in a chat to review it: the chat is masked first, then the model suggests up to 3 lessons. They wait as candidates until they held in 2 chats and you approve them.')}>
            <Switch on={refine.enabled} disabled={busy} label={t('Offer /refine')} onChange={(v) => void run(() => client.setRefineSettings({ enabled: v }), setRefine)} testid="refine-enabled" />
          </Row>
          <Row title={t('Hint after compaction')} sub={t('After a long chat is compacted, remind me that /refine exists. It never runs on its own.')} locked={refine.autoSuggestLocked}>
            <Switch on={refine.autoSuggest} disabled={busy || !refine.enabled || refine.autoSuggestLocked} label={t('Hint after compaction')} onChange={(v) => void run(() => client.setRefineSettings({ autoSuggest: v }), setRefine)} testid="refine-hint" />
          </Row>
        </>
      )}

      <h3 className="rm-section faint xsmall">{t('Local masking model proxy')}</h3>
      {proxy && (
        <div data-testid="proxy-section">
          <Row title={t('OpenAI-compatible proxy on 127.0.0.1')} sub={t('For tools on this computer such as GEPA or OpenEvolve. Prompts are masked before they go to your configured model, the outbound allowlist applies, and every request needs a random token. Request contents are never logged.')} locked={proxy.locked}>
            <Switch on={proxy.enabled} disabled={busy || (!proxy.allowed && !proxy.enabled)} label={t('OpenAI-compatible proxy on 127.0.0.1')} onChange={(v) => void saveProxy({ enabled: v })} testid="proxy-enabled" />
          </Row>
          {!proxy.allowed && <div className="small sec-warn">{t('Your administrator does not allow the local proxy.')}</div>}
          {proxy.error && (
            <div className="small sec-warn">
              <CircleAlert size={12} /> {serverError(proxy.error)}
            </div>
          )}
          {proxy.running && proxy.url && proxy.token && (
            <div className="sec-status tone-ok" data-testid="proxy-status">
              <span className="sec-status-icon">{TONE_ICON.ok}</span>
              <div className="small">
                <div>
                  {t('Base URL')}: <span className="mono">{proxy.url}</span>{' '}
                  <button className="icon-btn sm" title={t('Copy')} aria-label={t('Copy the base URL')} onClick={() => copy(proxy.url!)}>
                    <Copy size={12} />
                  </button>
                </div>
                <div>
                  {t('Token')}: <span className="mono">{shown ? proxy.token : '•'.repeat(16)}</span>{' '}
                  <button className="btn ghost sm" onClick={() => setShown(!shown)}>{shown ? t('Hide') : t('Show')}</button>
                  <button className="icon-btn sm" title={t('Copy')} aria-label={t('Copy the token')} onClick={() => copy(proxy.token!)}>
                    <Copy size={12} />
                  </button>
                </div>
                <div className="faint xsmall">{t('A new token is made each time the proxy starts.')}</div>
              </div>
            </div>
          )}
          <Row title={t('Put masked values back in answers')} sub={t('Off: answers keep placeholders such as <SECRET_1>.')}>
            <Switch on={proxy.restorePlaceholders} disabled={busy || !proxy.allowed} label={t('Put masked values back in answers')} onChange={(v) => void saveProxy({ restorePlaceholders: v })} />
          </Row>
          <Row title={t('Also serve the Anthropic Messages API')} sub={t('POST /v1/messages next to /v1/chat/completions.')}>
            <Switch on={proxy.anthropic} disabled={busy || !proxy.allowed} label={t('Also serve the Anthropic Messages API')} onChange={(v) => void saveProxy({ anthropic: v })} />
          </Row>
          <div className="faint xsmall">{t('Port {port}. From a terminal: ode proxy status', { port: proxy.port })}</div>
        </div>
      )}
    </>
  )
}
