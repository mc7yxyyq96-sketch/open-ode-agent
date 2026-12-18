// Connections page: pick a provider preset, set the endpoint, keep the key in the OS keychain,
// choose models and test. Keys are handed to the main process and never come back to the renderer.
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary } from '@ode/server'
import { Check, Cpu, Plug, Plus, Search, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { connMonogram, connStatus, customURLError, keyFileSetAsideNote, filterPresets, modelCount, orderPresets, presetById, presetGroups, PROTOCOL_LABELS, PROVIDER_PRESETS, type ProviderPreset } from '../lib/connections'
import { getLocale, t } from '../i18n'
import { ConnectionDetail } from './ConnectionDetail'
import { ConnectionBook, FoldDirectory, type LinkDestination } from './FoldLinks'
import { maskText } from '../lib/mask'
import { serverError } from '../lib/core-text'
import { CONNECTION_PROTOCOLS, type ConnectionProtocol } from '../../../../../../packages/core/src/provider/presets'

export interface ConnectionsProps {
  fold?: boolean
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

export function ConnectionsPage({ client, onClose, onChanged, fold = false }: ConnectionsProps) {
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState('')
  const [query, setQuery] = useState('')
  const [route, setRoute] = useState<LinkDestination>()
  const lock = useRef(false)
  const request = useRef(0)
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
    const seq = ++request.current
    try {
      const own = r0(await client.connections())
      if (seq !== request.current) return
      setList(own)
      return own
    } catch (e: any) {
      if (seq === request.current) fail(maskText(serverError(e.message)))
      return undefined
    } finally {
      if (seq === request.current) setLoading(false)
    }
  }, [client])
  const reload = useCallback(() => {
    setLoading(true)
    setError(undefined)
    void load().then((l) => {
      if (!l) return
      setAdding(!l.length)
      setOpen((cur) => l.some((c) => c.id === cur) ? cur : l[0]?.id ?? null)
    })
  }, [load])
  useEffect(() => {
    reload()
    const missing = { available: false, strength: 'weak' as const }
    if (window.agent?.keys) void window.agent.keys.status().then(setVault, () => setVault(missing))
    else setVault(missing)
    return () => { request.current++ }
  }, [reload])
  useEffect(() => {
    if (fold) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [fold, onClose])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(t)
  }, [note])

  async function create(p: ProviderPreset, extra?: { baseURL: string; protocol: ConnectionProtocol }): Promise<boolean> {
    // Custom has no URL to start from: open the inline form instead of a create that can only fail
    if (!extra && !p.baseURL) return (setError(undefined), setDraft(true), true)
    if (lock.current) return false
    lock.current = true
    setCreating(p.id)
    setError(undefined)
    setNote(undefined)
    try {
      const r = await client.addConnection({ preset: p.id, ...extra })
      const latest = await load()
      if (!latest?.some((c) => c.id === r.connection.id)) {
        setList((prev) => [...(prev ?? []).filter((c) => c.id !== r.connection.id), r.connection])
      }
      setQuery('')
      setDirty(false)
      setAdding(false)
      setDraft(false)
      setOpen(r.connection.id)
      setNote(r.connection.key !== 'missing' ? t('{name} added', { name: r.connection.name }) : t('{name} added — paste a key to finish', { name: r.connection.name }))
      onChanged()
      return true
    } catch (e: any) {
      fail(maskText(serverError(e.message)))
      return false
    } finally {
      lock.current = false
      setCreating('')
    }
  }
  const changed = async (msg?: string) => {
    await load()
    if (msg) setNote(msg)
    onChanged()
  }
  const current = list?.find((c) => c.id === open)
  const locked = !!creating || saving
  function go(dest: LinkDestination, confirmed = false) {
    if (locked || (!confirmed && route)) return
    if (dest.kind === 'provider' && current?.id === dest.id && !adding) return
    if (dirty && !confirmed) return setRoute(dest)
    setRoute(undefined)
    if (dest.kind === 'close') return onClose()
    setDirty(false)
    setNote(undefined)
    setError(undefined)
    setDraft(false)
    setAdding(dest.kind === 'add')
    setOpen(dest.kind === 'provider' ? dest.id : null)
    if (dest.kind !== 'add') setQuery('')
  }
  useLayoutEffect(() => {
    if (fold) mainRef.current?.scrollTo?.({ top: 0 })
  }, [fold, draft, adding, open])
  if (fold) return (
    <ConnectionBook list={list} current={current?.id} adding={adding} draft={draft} locked={locked}
      onNavigate={go} route={route} stay={() => setRoute(undefined)} vault={vault}
      mainRef={mainRef} pageKey={draft ? 'draft' : adding ? 'gallery' : current?.id ?? 'loading'}>
      {keysKept && <div className="ext-banner warn" role="status" data-testid="key-file-set-aside"><TriangleAlert size={15} />{keysKept}</div>}
      {note && <div className="fl-success" role="status"><Check size={15} />{maskText(note)}</div>}
      {error && <div className="fl-error" role="alert"><TriangleAlert size={16} /><span>{maskText(error)}</span>
        <button type="button" className="icon-btn" onClick={() => setError(undefined)} aria-label={t('Dismiss')}><X size={15} /></button>
      </div>}
      {!list ?
        <div className="fl-loading" role="status">{loading ? (getLocale() === 'zh-CN' ? '正在读取连接…' : 'Loading connections…')
          : <button type="button" className="btn" onClick={reload}>{t('Retry')}</button>}</div>
        : draft ?
          <CustomDraft fold onDirty={setDirty} onCancel={() => go({ kind: 'add' })} onCreate={(x) => create(presetById('custom')!, x)} />
          : adding || !current ?
            <FoldDirectory query={query} setQuery={setQuery} creating={creating} onPick={(p) => void create(p)} />
            : <ConnectionDetail key={current.id} fold suspended={!!route} client={client} conn={current} vault={vault} onChanged={changed}
                onBusy={setSaving} onDirty={setDirty} onError={setError}
                onRemoved={(msg) => {
                  setError(undefined)
                  setNote(msg)
                  const remaining = list.filter((c) => c.id !== current.id)
                  setList(remaining)
                  setAdding(!remaining.length)
                  setOpen(remaining[0]?.id ?? null)
                  onChanged()
                  void load()
                }} />}
    </ConnectionBook>
  )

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
      {!groups.length && <div className="faint small conn-none">{t('No provider matches “{q}”. Try Custom for any compatible endpoint.', { q: maskText(q) })}</div>}
    </div>
  )
}

/** Inline form for a Custom (OpenAI- or Anthropic-compatible) endpoint, e.g. a New API or Sub2API relay. */
function CustomDraft({ fold, onDirty, onCancel, onCreate }: { fold?: boolean; onDirty?(dirty: boolean): void; onCancel(): void; onCreate(x: { baseURL: string; protocol: ConnectionProtocol }): Promise<boolean> }) {
  const [url, setURL] = useState('')
  const [protocol, setProtocol] = useState<ConnectionProtocol>('openai-chat')
  const [err, setErr] = useState<string>()
  const [busy, setBusy] = useState(false)
  const zh = getLocale() === 'zh-CN'
  useLayoutEffect(() => {
    onDirty?.(!!url.trim() || protocol !== 'openai-chat')
    return () => onDirty?.(false)
  }, [url, protocol, onDirty])
  const submit = async () => {
    if (busy) return
    const e = customURLError(url)
    if (e) return setErr(t(e))
    setBusy(true)
    await onCreate({ baseURL: url.trim(), protocol })
    setBusy(false)
  }
  return (
    <section className="conn-card conn-custom" aria-label={t('Custom endpoint')}>
      <div className="conn-card-head">
        <h4 tabIndex={-1}>{t('Custom endpoint')}</h4>
      </div>
      <p className="faint small">{fold ? (zh ? '填写服务地址并选择对应协议。创建后可以设置密钥和模型。' : 'Enter the server address and choose its protocol. Add keys and models after creation.') : t('Any OpenAI- or Anthropic-compatible endpoint, such as a New API or Sub2API relay. You add the key and models next.')}</p>
      <div className="conn-form">
        <label>
          <span className="faint xsmall">{t('Protocol')}</span>
          <select disabled={busy} className="field conn-custom-protocol" value={protocol} onChange={(e) => setProtocol(e.target.value as ConnectionProtocol)}>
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
            autoComplete="off"
            disabled={busy}
            aria-describedby={err ? 'custom-url-error' : undefined}
            className={`field mono conn-custom-url ${err ? 'invalid' : ''}`}
            value={url}
            onChange={(e) => (setURL(e.target.value), setErr(undefined))}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
            spellCheck={false}
            placeholder="https://relay.example.com/v1"
            aria-invalid={!!err}
          />
          {err && (
            <span id="custom-url-error" className="conn-custom-err xsmall" role="alert">
              {err}
            </span>
          )}
        </label>
      </div>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn sm ghost" disabled={busy} onClick={onCancel}>
          {t('Back')}
        </button>
        <button className="btn sm primary conn-custom-create" disabled={busy} onClick={() => void submit()}>
          {busy && fold ? (zh ? '正在创建…' : 'Creating…') : t('Create connection')}
        </button>
      </div>
    </section>
  )
}
