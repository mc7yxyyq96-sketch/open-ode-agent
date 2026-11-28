// BL-050a: one connection: endpoint, key (write-only), models, test, remove.
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary, LocalModelsResponse, ServerInfoResponse } from '@ode/server'
import { CircleAlert, CircleCheck, Info, KeyRound, Plus, RefreshCw, Search, ShieldCheck, Trash2, TriangleAlert, Zap } from 'lucide-react'
import { useEffect, useState } from 'react'
import { keyCheckLine, useKeyAutoCheck, type KeyCheck } from '../lib/key-autocheck'
import { addModelId, connStatus, filterModels, keyLine, keyProblem, presetById, PROTOCOL_LABELS, refreshNote, setAll, testNote, toggleModel } from '../lib/connections'
import { CONNECTION_PROTOCOLS } from '../../../../../../packages/core/src/provider/presets'
import { Mono } from './Connections'
import { ConnectionPrices } from './ConnectionPrices'
import { Spinner } from './Tool'
import { t } from '../i18n'

interface Props {
  client: AgentClient
  conn: ConnectionSummary
  vault?: { available: boolean; strength: 'keychain' | 'weak' }
  onChanged(msg?: string): Promise<void>
  onRemoved(msg: string): void
  onError(msg: string): void
}

export function ConnectionDetail({ client, conn: c, vault, onChanged, onRemoved, onError }: Props) {
  const p = presetById(c.preset)
  const st = connStatus(c)
  const [name, setName] = useState(c.name)
  const [baseURL, setBaseURL] = useState(c.baseURL)
  const [protocol, setProtocol] = useState(c.protocol)
  const [key, setKey] = useState('')
  const [keyErr, setKeyErr] = useState<string>()
  const [busy, setBusy] = useState<string | null>(null)
  const [test, setTest] = useState<ReturnType<typeof testNote>>()
  const [mq, setMq] = useState('')
  const [newModel, setNewModel] = useState('')
  const [modelErr, setModelErr] = useState<string>()
  const [confirm, setConfirm] = useState(false)
  const [affinityOn, setAffinityOn] = useState(c.sessionAffinity !== false)
  useEffect(() => {
    setName(c.name)
    setBaseURL(c.baseURL)
    setProtocol(c.protocol)
  }, [c.id, c.name, c.baseURL, c.protocol])
  useEffect(() => {
    setAffinityOn(c.sessionAffinity !== false)
  }, [c.id, c.sessionAffinity])
  useEffect(() => {
    setTest(undefined)
    setConfirm(false)
    setKey('')
    setKeyErr(undefined)
    setNewModel('')
    setModelErr(undefined)
  }, [c.id])
  const dirty = name.trim() !== c.name || baseURL.trim() !== c.baseURL || protocol !== c.protocol
  const canStore = !!window.agent?.keys && vault?.available !== false

  async function run(tag: string, f: () => Promise<void>) {
    setBusy(tag)
    try {
      await f()
    } catch (e: any) {
      onError(e.message)
    } finally {
      setBusy(null)
    }
  }
  const flushEndpoint = async () => {
    if (!dirty) return false
    await client.updateConnection(c.id, {
      name: name.trim(),
      baseURL: baseURL.trim(),
      protocol,
    })
    return true
  }
  const saveEndpoint = () =>
    run(
      'save',
      async () => (
        await client.updateConnection(c.id, {
          name: name.trim(),
          baseURL: baseURL.trim(),
          protocol,
        }),
        setTest(undefined),
        await onChanged(t('Saved'))
      ),
    )
  // t180u: store the key, then list the models with it right away (a manual save and an accepted typed key alike)
  const storeAndRefresh = async (k: string) => {
    await flushEndpoint()
    await window.agent!.keys!.set(c.id, k)
    setKey('')
    await new Promise((r) => setTimeout(r, 120)) // the server gets the key over the main process's port
    const r = await client.refreshConnectionModels(c.id).catch(() => null)
    await onChanged(r?.ok ? `${t('Key saved to the OS keychain')} · ${refreshNote(r)}` : t('Key saved to the OS keychain'))
  }
  const saveKey = () => {
    const prob = keyProblem(key)
    if (prob) return setKeyErr(prob)
    setKeyErr(undefined)
    void run('key', () => storeAndRefresh(key))
  }
  const autoCheck = useKeyAutoCheck(key, (k) => client.probeConnectionKey(c.id, k), (k) => run('key', () => storeAndRefresh(k)), { enabled: canStore, valid: (k) => !keyProblem(k) })
  const clearKey = () => run('key', async () => (await window.agent!.keys!.clear(c.id), await new Promise((r) => setTimeout(r, 120)), await onChanged(t('Key removed'))))
  const doTest = () =>
    run('test', async () => {
      const saved = await flushEndpoint()
      setTest(testNote(await client.testConnection(c.id)))
      if (saved) await onChanged()
    })
  const refresh = () =>
    run('refresh', async () => {
      await flushEndpoint()
      const r = await client.refreshConnectionModels(c.id)
      setTest(testNote(r))
      await onChanged(refreshNote(r))
    })
  const setModels = (models: ConnectionSummary['models']) => run('models', async () => (await client.updateConnection(c.id, { models }), await onChanged()))
  const addModel = () => {
    const r = addModelId(c.models, newModel)
    if ('error' in r) return setModelErr(r.error)
    setModelErr(undefined)
    setNewModel('')
    void setModels(r.models)
  }
  const shown = filterModels(c.models, mq)
  const on = c.models.filter((m) => m.enabled).length

  return (
    <div className="conn-detail" data-conn={c.id}>
      <div className="conn-hero">
        <Mono name={p?.label ?? c.name} tint={p?.tint ?? '#888'} size="lg" />
        <div className="conn-hero-id">
          <div className="conn-hero-title">
            <h3 className="ellipsis">{c.name}</h3>
            <span className={`conn-pill tone-${st.tone}`} data-state={st.tone}>
              <i className={`conn-dot tone-${st.tone}`} aria-hidden /> {st.label}
            </span>
          </div>
          <div className="faint xsmall">
            {p?.label ?? t('Custom')} · {PROTOCOL_LABELS[c.protocol]} · {st.detail}
          </div>
        </div>
        <span className="grow" />
        <button className="btn sm conn-test-btn" onClick={doTest} disabled={!!busy} title={t('List the endpoint\'s models with the saved settings')}>
          {busy === 'test' ? <Spinner /> : <Zap size={13} />} {t('Test')}
        </button>
        <label className="conn-enable faint small">
          <button
            role="switch"
            aria-checked={c.enabled}
            aria-label={t('Use this connection')}
            className={`switch ${c.enabled ? 'on' : ''}`}
            disabled={!!busy}
            onClick={() => void run('enable', async () => (await client.updateConnection(c.id, { enabled: !c.enabled }), await onChanged(c.enabled ? t('Turned off') : t('Turned on'))))}
          >
            <span className="knob" />
          </button>
          {c.enabled ? t('On') : t('Off')}
        </label>
      </div>
      {test && (
        <div className={`conn-test ${test.ok ? (test.warn ? 'warn' : 'ok') : 'bad'}`} role="status">
          {test.ok && !test.warn ? <CircleCheck size={14} /> : test.ok ? <TriangleAlert size={14} /> : <CircleAlert size={14} />}
          <span className="conn-test-text">{test.text}</span>
        </div>
      )}

      <section className="conn-card" aria-label={t('Endpoint')}>
        <div className="conn-card-head">
          <h4>{t('Endpoint')}</h4>
          <span className="grow" />
          {dirty && (
            <>
              <button className="btn sm ghost" onClick={() => (setName(c.name), setBaseURL(c.baseURL), setProtocol(c.protocol))}>
                {t('Reset')}
              </button>
              <button className="btn sm primary conn-save" onClick={() => void saveEndpoint()} disabled={!!busy}>
                {busy === 'save' ? <Spinner /> : null} {t('Save')}
              </button>
            </>
          )}
        </div>
        <div className="conn-form">
          <label>
            <span className="faint xsmall">{t('Name')}</span>
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </label>
          <label>
            <span className="faint xsmall">{t('Protocol')}</span>
            <select className="field" value={protocol} onChange={(e) => setProtocol(e.target.value as typeof protocol)}>
              {CONNECTION_PROTOCOLS.map((x) => (
                <option key={x} value={x}>
                  {PROTOCOL_LABELS[x]}
                </option>
              ))}
            </select>
          </label>
          <label className="wide">
            <span className="faint xsmall">{t('Base URL')}</span>
            <input className="field mono" value={baseURL} onChange={(e) => setBaseURL(e.target.value)} spellCheck={false} placeholder="https://api.example.com/v1" />
          </label>
          {!c.builtin && (
            <label className="wide conn-deploy">
              <span className="faint xsmall">{t('Model deployment')}</span>
              <select
                className="field"
                value={c.deploy ?? 'auto'}
                disabled={!!busy}
                aria-label={t('Model deployment')}
                onChange={(e) => void run('deploy', async () => (await client.updateConnection(c.id, { deploy: e.target.value as 'auto' | 'self-hosted' | 'cloud' }), await onChanged(t('Saved'))))}
              >
                <option value="auto">{t('Automatic — {kind}', { kind: c.deploy ? t('decided from the URL and models') : c.selfHosted ? t('self-hosted model') : t('official cloud API') })}</option>
                <option value="self-hosted">{t('Self-hosted model (vLLM, SGLang, Ollama, LM Studio, llama.cpp, relay…)')}</option>
                <option value="cloud">{t('Official cloud API')}</option>
              </select>
              <span className="faint xsmall conn-deploy-why">{deployNote(c)}</span>
            </label>
          )}
        </div>
        <ul className="conn-models conn-local-list conn-affinity-list" style={{ marginTop: 10 }}>
          <li className={affinityOn ? 'on' : ''}>
            <span className="conn-local-text">
              <span className="small">{t('Session affinity (sticky cache)')}</span>
              <span className="faint xsmall">
                {t('Sends a hashed per-chat affinity key so relays keep your conversation and sub-agents on the same upstream cache pool; automatically strips unsupported body fields on 400.')}
              </span>
            </span>
            <span className="grow" />
            <button
              role="switch"
              aria-checked={affinityOn}
              aria-label={t('Session affinity (sticky cache)')}
              className={`switch conn-affinity-switch ${affinityOn ? 'on' : ''}`}
              disabled={!!busy}
              onClick={() =>
                void run('affinity', async () => {
                  const next = !affinityOn
                  await client.updateConnection(c.id, { sessionAffinity: next })
                  setAffinityOn(next)
                  await onChanged(next ? t('Session affinity turned on') : t('Session affinity turned off'))
                })
              }
            >
              <span className="knob" />
            </button>
          </li>
        </ul>
      </section>
      {/* second half: key + models */}
      <KeySection c={c} p={p} canStore={canStore} vault={vault} keyVal={key} setKey={(v) => (setKey(v), setKeyErr(undefined))} keyErr={keyErr} check={autoCheck} busy={busy} onSave={saveKey} onClear={() => void clearKey()} />
      <section className="conn-card" aria-label={t('Models')}>
        <div className="conn-card-head">
          <h4>{t('Models')}</h4>
          <span className="faint xsmall">
            {t('{on} of {n} on', { on, n: c.models.length })}
            {c.refreshedAt ? t(' · refreshed from the endpoint') : ''}
          </span>
          <span className="grow" />
          {c.models.length > 6 && (
            <label className="search-field conn-model-search">
              <Search size={12} />
              <input placeholder={t('Filter models')} value={mq} onChange={(e) => setMq(e.target.value)} aria-label={t('Filter models')} />
            </label>
          )}
          <button
            className="btn sm ghost"
            disabled={!!busy || !shown.length}
            onClick={() =>
              void setModels(
                setAll(
                  c.models,
                  shown.map((m) => m.id),
                  on < c.models.length,
                ),
              )
            }
          >
            {on < c.models.length ? t('All on') : t('All off')}
          </button>
          <button className="btn sm conn-refresh" onClick={refresh} disabled={!!busy}>
            {busy === 'refresh' ? <Spinner /> : <RefreshCw size={13} />} {t('Refresh list')}
          </button>
        </div>
        {c.models.length === 0 ? (
          <div className="conn-empty faint small">{t('No models yet. Refresh the list from the endpoint, or add an id below.')}</div>
        ) : (
          <ul className="conn-models">
            {shown.map((m) => (
              <li key={m.id} className={m.enabled ? 'on' : ''}>
                <span className="mono ellipsis">{m.id}</span>
                <span className="grow" />
                <button
                  role="switch"
                  aria-checked={m.enabled}
                  aria-label={`Use ${m.id}`}
                  className={`switch ${m.enabled ? 'on' : ''}`}
                  disabled={busy === 'models'}
                  onClick={() => void setModels(toggleModel(c.models, m.id))}
                >
                  <span className="knob" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="conn-add-model">
          <input
            className="field mono"
            placeholder={t('Add a model id, e.g. qwen3.8-max')}
            value={newModel}
            onChange={(e) => (setNewModel(e.target.value), setModelErr(undefined))}
            onKeyDown={(e) => e.key === 'Enter' && addModel()}
            aria-label={t('Model id')}
          />
          <button className="btn sm" onClick={addModel} disabled={!newModel.trim() || !!busy}>
            <Plus size={13} /> {t('Add')}
          </button>
          {modelErr && <span className="conn-err xsmall">{modelErr}</span>}
        </div>
      </section>

      <ConnectionPrices client={client} conn={c} onChanged={onChanged} />
      {c.selfHosted && <LocalSpeedSection client={client} conn={c} onError={onError} />}

      <div className="conn-danger">
        {confirm ? (
          <>
            <span className="small">{t('Remove {name}? Its stored key is deleted too.', { name: c.name })}</span>
            <button
              className="btn sm danger conn-remove-yes"
              onClick={() => void run('remove', async () => (window.agent?.keys && c.key === 'stored' && (await window.agent.keys.clear(c.id)), await client.removeConnection(c.id), onRemoved(t('{name} removed', { name: c.name }))))}
            >
              {t('Remove')}
            </button>
            <button className="btn sm ghost" onClick={() => setConfirm(false)}>
              {t('Cancel')}
            </button>
          </>
        ) : (
          <button className="btn sm ghost conn-remove" onClick={() => setConfirm(true)}>
            <Trash2 size={13} /> {t('Remove connection')}
          </button>
        )}
      </div>
    </div>
  )
}

function KeySection(x: {
  c: ConnectionSummary
  p: ReturnType<typeof presetById>
  canStore: boolean
  vault?: { available: boolean; strength: 'keychain' | 'weak' }
  keyVal: string
  setKey(v: string): void
  keyErr?: string
  check?: KeyCheck
  busy: string | null
  onSave(): void
  onClear(): void
}) {
  const { c, p } = x
  const local = c.key === 'none'
  return (
    <section className="conn-card" aria-label={t('API key')}>
      <div className="conn-card-head">
        <h4>{t('API key')}</h4>
        <span className={`conn-key-state xsmall key-${c.key}`}>
          {c.key === 'stored' ? <ShieldCheck size={12} /> : <KeyRound size={12} />} {keyLine(c, x.vault?.strength === 'weak')}
        </span>
        <span className="grow" />
        {c.key === 'stored' && (
          <button className="btn sm ghost conn-key-clear" onClick={x.onClear} disabled={!!x.busy}>
            {t('Remove key')}
          </button>
        )}
      </div>
      <div className="conn-key-row">
        <input
          className="field mono conn-key-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={c.key === 'stored' ? t('Paste a new key to replace it') : local ? t('Optional; local servers usually need no key') : t('Paste your API key')}
          value={x.keyVal}
          onChange={(e) => x.setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && x.onSave()}
          disabled={!x.canStore}
          aria-label={t('API key')}
        />
        <button className="btn sm primary conn-key-save" onClick={x.onSave} disabled={!x.canStore || !x.keyVal || !!x.busy}>
          {x.busy === 'key' ? <Spinner /> : null} {t('Save key')}
        </button>
      </div>
      {x.keyErr && <div className="conn-err xsmall">{x.keyErr}</div>}
      {!x.keyErr && x.check && keyCheckLine(x.check) && (
        <div className={`conn-key-check xsmall tone-${keyCheckLine(x.check)!.tone}`} data-testid="key-check" data-phase={x.check.phase} role="status">
          {x.check.phase === 'checking' && <Spinner />} {t(keyCheckLine(x.check)!.text, keyCheckLine(x.check)!.vars)}
        </div>
      )}
      <div className="conn-key-foot faint xsmall">
        {!x.canStore
          ? t('Storing keys needs the desktop app with an OS keychain. You can still use an environment variable.')
          : x.vault?.strength === 'weak'
            ? t('No system keyring was found, so the key is kept unencrypted in a file only your user can read. Install gnome-keyring or KWallet for real encryption.')
            : t('Encrypted with your OS keychain. The app never shows it again; only the local agent server gets it.')}
        {p?.keyURL && !local && (
          <>
            {' '}
            {t('Get a key at')}{' '}<span className="mono">{new URL(p.keyURL).host}</span>.
          </>
        )}
      </div>
    </section>
  )
}

/** BL-282: image-size choices (pixels; 0 = send as is) */
export const IMAGE_SIZE_CHOICES: Array<{ px: number; label: string }> = [
  { px: 1920 * 1080, label: '1920×1080' },
  { px: 2560 * 1440, label: '2560×1440' },
  { px: 0, label: 'original' },
]

/** BL-282: "8k", "32k", "128k" */
export const ctxLabel = (n: number) => (n % 1024 === 0 ? `${n / 1024}k` : String(n))

/** BL-282b: why a connection is (not) treated as self-hosted */
export function deployNote(c: Pick<ConnectionSummary, 'deploy' | 'selfHosted' | 'deployReason'>): string {
  if (c.deploy) return c.selfHosted ? t('Set by you: self-hosted speed-ups are on.') : t('Set by you: treated as an official cloud API.')
  switch (c.deployReason) {
    case 'local-preset':
    case 'lan':
      return t('On this machine or the local network: self-hosted speed-ups are on.')
    case 'custom-endpoint':
      return t('A custom OpenAI-compatible URL: treated as a self-hosted model. Pick "Official cloud API" if it forwards to a vendor\'s cloud.')
    case 'cloud-model':
      return t('The model is only offered by an official cloud API, so it is treated as cloud.')
    case 'native-protocol':
    case 'cloud-preset':
    case 'cloud-host':
    default:
      return t('An official cloud API: no self-hosted speed-ups.')
  }
}

const SERVER_LABELS: Record<ServerInfoResponse['kind'], string> = {
  ollama: 'Ollama',
  vllm: 'vLLM',
  sglang: 'SGLang',
  lmstudio: 'LM Studio',
  llamacpp: 'llama.cpp',
  xinference: 'Xinference',
  unknown: '',
}

/** BL-282/282b: speed switches for self-hosted models (one setting for all of them) + what this server reports */
function LocalSpeedSection({ client, conn, onError }: { client: AgentClient; conn: ConnectionSummary; onError(msg: string): void }) {
  const [s, setS] = useState<LocalModelsResponse>()
  const [info, setInfo] = useState<ServerInfoResponse>()
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    client.localModels().then((r) => live && setS(r), (e) => onError(e?.message ?? String(e)))
    return () => {
      live = false
    }
  }, [client])
  useEffect(() => {
    let live = true
    setInfo(undefined)
    if (conn.protocol === 'openai-chat') client.connectionServerInfo(conn.id).then((r) => live && setInfo(r), () => {})
    return () => {
      live = false
    }
  }, [client, conn.id, conn.baseURL, conn.protocol])
  if (!s) return null
  const save = async (k: string, patch: Parameters<AgentClient['setLocalModels']>[0]) => {
    setBusy(k)
    try {
      setS(await client.setLocalModels(patch))
    } catch (e: any) {
      onError(e?.message ?? String(e))
    } finally {
      setBusy(null)
    }
  }
  const e = s.effective
  const sw = (k: 'fastVision' | 'fastCompaction' | 'leanTools', title: string, note: string) => (
    <li key={k} className={e[k] ? 'on' : ''}>
      <span className="conn-local-text">
        <span className="small">{title}</span>
        <span className="faint xsmall">{note}</span>
      </span>
      <span className="grow" />
      <button role="switch" aria-checked={e[k]} aria-label={title} className={`switch ${e[k] ? 'on' : ''}`} disabled={!!busy} onClick={() => void save(k, { [k]: !e[k] })}>
        <span className="knob" />
      </button>
    </li>
  )
  const sizes = IMAGE_SIZE_CHOICES.some((c) => c.px === s.maxPixels) ? IMAGE_SIZE_CHOICES : [...IMAGE_SIZE_CHOICES, { px: s.maxPixels, label: `${s.maxPixels} px` }]
  const saved = s.saved.contextWindow
  const ctx = saved === undefined || s.contextChoices.includes(saved) ? s.contextChoices : [...s.contextChoices, saved].sort((a, b) => a - b)
  const kind = info ? SERVER_LABELS[info.kind] : ''
  const ollama = info?.kind === 'ollama' || conn.preset === 'ollama'
  return (
    <section className="conn-card conn-local" aria-label={t('Self-hosted model speed')}>
      <div className="conn-card-head">
        <h4>
          <Zap size={13} /> {t('Self-hosted model speed')}
        </h4>
        <span className="faint xsmall">{t('applies to every self-hosted model; official cloud APIs are not affected')}</span>
      </div>
      <div className="conn-server-info xsmall" data-kind={info?.kind ?? 'probing'}>
        {!info ? (
          <span className="faint">{t('Asking the server what it runs…')}</span>
        ) : (
          <>
            <span>{kind ? t('Detected: {kind}', { kind }) : t('Server type not detected (a relay or an unknown server)')}</span>
            {info.contextWindow ? <span className="faint"> · {t('context {n} tokens', { n: ctxLabel(info.contextWindow) })}</span> : null}
            {info.refused.length ? <span className="faint"> · {t('refused switches: {list}', { list: info.refused.join(', ') })}</span> : null}
            {info.ignored ? <span className="faint"> · {t('thinking switch ignored: /no_think is used')}</span> : null}
          </>
        )}
      </div>
      <ul className="conn-models conn-local-list">
        {sw('fastVision', t('Read images without thinking'), t('A step that looks at a new screenshot or chart answers directly instead of thinking for minutes; the next step thinks as usual. Turn off for hard charts if answers get worse.'))}
        {sw('fastCompaction', t('Fast compaction'), t('Compaction runs without thinking, with a capped summary and a transcript sized to the model\'s context.'))}
        {sw('leanTools', t('Lean tools'), t('Leave out the code-navigation tools (RepoMap, CodeOutline, FindReferences…), about 3k fewer tokens on every request. Grep, Glob and Read still find code.'))}
      </ul>
      <div className="conn-form conn-local-form">
        <label>
          <span className="faint xsmall">{t('Context length of the model server')}</span>
          <select className="field" value={saved ?? ''} disabled={!!busy} onChange={(ev) => void save('ctx', { contextWindow: ev.target.value === '' ? null : Number(ev.target.value) })} aria-label={t('Context length of the model server')}>
            <option value="">{info?.contextWindow ? t('Automatic — {n} tokens from the server', { n: ctxLabel(Math.min(info.contextWindow, 131072)) }) : t('Automatic — from the server, else {n} tokens', { n: ctxLabel(e.contextWindow) })}</option>
            {ctx.map((n) => (
              <option key={n} value={n}>
                {t('{n} tokens', { n: ctxLabel(n) })}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="faint xsmall">{t('Largest image size sent (all models)')}</span>
          <select className="field" value={s.maxPixels} disabled={!!busy} onChange={(ev) => void save('px', { maxPixels: Number(ev.target.value) === s.defaultMaxPixels ? null : Number(ev.target.value) })} aria-label={t('Largest image size sent (all models)')}>
            {sizes.map((c) => (
              <option key={c.px} value={c.px}>
                {c.px === 0 ? t('Original size') : c.px === s.defaultMaxPixels ? t('{size} (default)', { size: c.label }) : c.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="faint xsmall conn-local-tip">
        <Info size={12} />{' '}
        {ollama
          ? t('Set the same context length in Ollama (OLLAMA_CONTEXT_LENGTH={n}) and keep the model loaded (OLLAMA_KEEP_ALIVE=30m); otherwise long chats are cut off and every request waits for the model to load.', { n: saved ?? info?.contextWindow ?? e.contextWindow })
          : t('Thinking is switched off for image reading and compaction with the switch this server understands (vLLM/SGLang: enable_thinking; Qwen3: /no_think). Start vLLM/SGLang with prefix caching on so long chats are not re-read every step.')}
      </p>
    </section>
  )
}
