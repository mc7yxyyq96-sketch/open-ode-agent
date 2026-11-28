// BL-050a: Connections page: pick a provider preset, set the endpoint, keep the key in the OS keychain,
// choose models and test. Keys are handed to the main process and never come back to the renderer.
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary } from '@ode/server'
import { Check, Cpu, Plug, Plus, Search, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { connMonogram, connStatus, customURLError, keyFileSetAsideNote, filterPresets, modelCount, orderPresets, presetById, presetGroups, PROTOCOL_LABELS, PROVIDER_PRESETS, type ProviderPreset } from '../lib/connections'
import { getLocale, t } from '../i18n'
import { ConnectionDetail } from './ConnectionDetail'
import { serverError } from '../lib/core-text'
import { CONNECTION_PROTOCOLS, type ConnectionProtocol } from '../../../../../../packages/core/src/provider/presets'

export interface ConnectionsProps {
  client: AgentClient
  onClose(): void
  /** something changed that may affect provider availability (reload the config) */
  onChanged(): void
}

const r0 = (r: { connections: ConnectionSummary[] }) => r.connections

export function Mono({ name, tint, size = 'md' }: { name: string; tint: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`conn-mono ${size}`} style={{ ['--tint' as string]: tint }} aria-hidden>
      {connMonogram(name)}
    </span>
  )
}

export function ConnectionsPage({ client, onClose, onChanged }: ConnectionsProps) {
  const [list, setList] = useState<ConnectionSummary[]>()
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()
  const [draft, setDraft] = useState(false)
  const mainRef = useRef<HTMLElement>(null)
  // a failed action shows a banner at the top of the panel; scroll there so it is never off screen
  const fail = (msg: string) => (setError(msg), mainRef.current?.scrollTo?.({ top: 0 }))
  const [vault, setVault] = useState<{
    available: boolean
    strength: 'keychain' | 'weak'
    setAside?: string
  }>()
  const keysKept = keyFileSetAsideNote(vault)

  const load = useCallback(async () => {
    try {
      const own = r0(await client.connections())
      setList(own)
      return own
    } catch (e: any) {
      fail(serverError(e.message))
      return undefined
    }
  }, [client])
  useEffect(() => {
    void load().then((l) => l && (l.length ? setOpen((cur) => cur ?? l[0]!.id) : setAdding(true)))
    void window.agent?.keys?.status().then(setVault, () => setVault({ available: false, strength: 'weak' }))
  }, [load])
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

  async function create(p: ProviderPreset, extra?: { baseURL: string; protocol: ConnectionProtocol }): Promise<boolean> {
    // Custom has no URL to start from: open the inline form instead of a create that can only fail
    if (!extra && !p.baseURL) return (setError(undefined), setDraft(true), true)
    try {
      const r = await client.addConnection({ preset: p.id, ...extra })
      await load()
      setAdding(false)
      setDraft(false)
      setOpen(r.connection.id)
      setNote(p.local ? t('{name} added', { name: r.connection.name }) : t('{name} added — paste a key to finish', { name: r.connection.name }))
      onChanged()
      return true
    } catch (e: any) {
      fail(serverError(e.message))
      return false
    }
  }
  const changed = async (msg?: string) => {
    await load()
    if (msg) setNote(msg)
    onChanged()
  }
  const current = list?.find((c) => c.id === open)

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page conn-page pop-in" role="dialog" aria-label={t('Connections')} aria-modal="true">
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <Plug size={16} />
            </span>
            <div>
              <h2>{t('Connections')}</h2>
              <div className="faint xsmall">{t('Model providers this app can talk to. Keys stay in your OS keychain.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className={`btn sm primary conn-add-btn ${adding ? 'on' : ''}`} onClick={() => (setAdding(true), setDraft(false), setOpen(null))} aria-pressed={adding}>
            <Plus size={14} /> {t('Add connection')}
          </button>
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close connections')}>
            <X size={15} />
          </button>
        </header>
        <div className="ext-body">
          <nav className="ext-nav conn-nav" aria-label={t('Connections')}>
            <div className="conn-nav-label faint xsmall">{t('Your connections')}</div>
            {list?.length === 0 && <div className="conn-nav-empty faint xsmall">{t('None yet. Pick a provider on the right.')}</div>}
            {list?.map((c) => {
              const st = connStatus(c)
              const p = presetById(c.preset)
              return (
                <button key={c.id} data-conn={c.id} className={`conn-nav-item ${open === c.id && !adding ? 'on' : ''}`} aria-current={open === c.id && !adding} onClick={() => (setAdding(false), setDraft(false), setOpen(c.id))}>
                  <Mono name={p?.label ?? c.name} tint={p?.tint ?? '#888'} size="sm" />
                  <span className="conn-nav-text">
                    <span className="ellipsis">{c.name}</span>
                    <span className={`conn-nav-sub faint xsmall tone-${st.tone}`}>
                      <i className={`conn-dot tone-${st.tone}`} aria-hidden /> {st.label}
                    </span>
                  </span>
                  <span className="grow" />
                  <span className="ext-count" title={t('Models turned on')}>
                    {modelCount(c)}
                  </span>
                </button>
              )
            })}
            <button className={`ext-install conn-install ${adding ? 'on' : ''}`} onClick={() => (setAdding(true), setDraft(false), setOpen(null))}>
              <span className="ext-install-icon">
                <Plus size={14} />
              </span>
              <span>
                <span className="ext-install-title">{t('Add a provider')}</span>
                <span className="faint xsmall">{t('{n} presets, local servers or any compatible endpoint.', { n: PROVIDER_PRESETS.length })}</span>
              </span>
            </button>
          </nav>
          <main ref={mainRef} className="ext-main conn-main" aria-live="polite">
            {note && (
              <div className="ext-note" role="status">
                <Check size={13} /> {note}
              </div>
            )}
            {keysKept && (
              <div className="ext-banner warn" role="status" data-testid="key-file-set-aside">
                <TriangleAlert size={13} /> {keysKept}
              </div>
            )}
            {error && (
              <div className="ext-banner err" role="alert">
                {error}
                <span className="grow" />
                <button className="icon-btn xs" onClick={() => setError(undefined)} aria-label={t('Dismiss')}>
                  <X size={12} />
                </button>
              </div>
            )}
            {draft ? (
              <CustomDraft onCancel={() => setDraft(false)} onCreate={(x) => create(presetById('custom')!, x)} />
            ) : adding || !current ? (
              list && <Gallery first={list.length === 0} onPick={(p) => void create(p)} />
            ) : (
              <ConnectionDetail
                key={current.id}
                client={client}
                conn={current}
                vault={vault}
                onChanged={changed}
                onRemoved={(msg) => (setOpen(null), void changed(msg).then(() => setAdding((list?.length ?? 1) <= 1)))}
                onError={setError}
              />
            )}
          </main>
        </div>
      </div>
    </div>
  )
}

function Gallery({ first, onPick }: { first: boolean; onPick(p: ProviderPreset): void }) {
  const [q, setQ] = useState('')
  const groups = presetGroups(orderPresets(filterPresets(q), getLocale()))
  return (
    <div className="conn-gallery">
      <div className="conn-gallery-head">
        <div>
          <h3>{first ? t('Connect your first model provider') : t('Add a connection')}</h3>
          <p className="faint small">{t('Pick a provider. You can change the URL, protocol and models afterwards.')}</p>
        </div>
        <span className="grow" />
        <label className="search-field conn-preset-search">
          <Search size={13} />
          <input autoFocus placeholder={t('Search providers')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Search providers')} />
        </label>
      </div>
      {groups.map((g) => (
        <section key={g.id} className="conn-group" aria-label={t(g.label)}>
          <div className="conn-group-label faint xsmall">{t(g.label)}</div>
          <div className="conn-grid">
            {g.presets.map((p) => (
              <button key={p.id} className="conn-preset" data-preset={p.id} onClick={() => onPick(p)}>
                <Mono name={p.label} tint={p.tint} />
                <span className="conn-preset-text">
                  <span className="conn-preset-title">{p.label}</span>
                  <span className="faint xsmall">{t(p.blurb)}</span>
                  <span className="conn-preset-tags">
                    {p.builtin && <span className="pill connected">{t('Chat ready')}</span>}
                    {p.local && (
                      <span className="pill">
                        <Cpu size={10} /> {t('No key')}
                      </span>
                    )}
                    <span className="pill">{PROTOCOL_LABELS[p.protocol]}</span>
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {!groups.length && <div className="faint small conn-none">No provider matches “{q}”. Try Custom for any compatible endpoint.</div>}
    </div>
  )
}

/** Inline form for a Custom (OpenAI- or Anthropic-compatible) endpoint, e.g. a New API or Sub2API relay. */
function CustomDraft({ onCancel, onCreate }: { onCancel(): void; onCreate(x: { baseURL: string; protocol: ConnectionProtocol }): Promise<boolean> }) {
  const [url, setURL] = useState('')
  const [protocol, setProtocol] = useState<ConnectionProtocol>('openai-chat')
  const [err, setErr] = useState<string>()
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    const e = customURLError(url)
    if (e) return setErr(t(e))
    setBusy(true)
    await onCreate({ baseURL: url.trim(), protocol })
    setBusy(false)
  }
  return (
    <section className="conn-card conn-custom" aria-label={t('Custom endpoint')}>
      <div className="conn-card-head">
        <h4>{t('Custom endpoint')}</h4>
      </div>
      <p className="faint small">{t('Any OpenAI- or Anthropic-compatible endpoint, such as a New API or Sub2API relay. You add the key and models next.')}</p>
      <div className="conn-form">
        <label>
          <span className="faint xsmall">{t('Protocol')}</span>
          <select className="field conn-custom-protocol" value={protocol} onChange={(e) => setProtocol(e.target.value as ConnectionProtocol)}>
            {CONNECTION_PROTOCOLS.map((x) => (
              <option key={x} value={x}>
                {PROTOCOL_LABELS[x]}
              </option>
            ))}
          </select>
        </label>
        <label className="wide">
          <span className="faint xsmall">{t('Base URL')}</span>
          <input
            autoFocus
            className={`field mono conn-custom-url ${err ? 'invalid' : ''}`}
            value={url}
            onChange={(e) => (setURL(e.target.value), setErr(undefined))}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
            spellCheck={false}
            placeholder="https://relay.example.com/v1"
            aria-invalid={!!err}
          />
          {err && (
            <span className="conn-custom-err xsmall" role="alert">
              {err}
            </span>
          )}
        </label>
      </div>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn sm ghost" onClick={onCancel}>
          {t('Back')}
        </button>
        <button className="btn sm primary conn-custom-create" disabled={busy} onClick={() => void submit()}>
          {t('Create connection')}
        </button>
      </div>
    </section>
  )
}
