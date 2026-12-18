// one connection: endpoint, key (write-only), models, test, remove.
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary, ConnectionTestResponse, LocalModelsResponse, ServerInfoResponse } from '@ode/server'
import { CircleAlert, CircleCheck, Info, KeyRound, Plus, RefreshCw, Search, ShieldCheck, Trash2, TriangleAlert, X, Zap } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { keyCheckLine, useKeyAutoCheck, type KeyCheck } from '../lib/key-autocheck'
import { addModelId, connStatus, customURLError, filterModels, keyLine, keyProblem, presetById, PROTOCOL_LABELS, refreshNote, setAll, testNote, toggleModel } from '../lib/connections'
import { CONNECTION_PROTOCOLS } from '../../../../../../packages/core/src/provider/presets'
import { Mono } from './Connections'
import { ConnectionPrices } from './ConnectionPrices'
import { ConnectionModelCheck } from './ConnectionModelCheck'
import { Spinner } from './Tool'
import { getLocale, t } from '../i18n'
import { maskText } from '../lib/mask'
import './fold-connection-detail.css'

const pages = ['connection', 'models', 'advanced'] as const
type Page = typeof pages[number]

interface Props {
  fold?: boolean
  suspended?: boolean
  onDirty?(value: boolean): void
  onBusy?(value: boolean): void
  client: AgentClient
  conn: ConnectionSummary
  vault?: { available: boolean; strength: 'keychain' | 'weak' }
  onChanged(msg?: string): Promise<void>
  onRemoved(msg: string): void
  onError(msg: string): void
}

export function ConnectionDetail({ client, conn: c, vault, onChanged, onRemoved, onError, fold, onDirty, onBusy, suspended }: Props) {
  const zh = getLocale() === 'zh-CN'
  const uid = useId()
  const [page, setPage] = useState<Page>('connection')
  const [priceDirty, setPriceDirty] = useState(false)
  const [priceBusy, setPriceBusy] = useState(false)
  const [speedBusy, setSpeedBusy] = useState(false)
  const [checkBusy, setCheckBusy] = useState(false)
  const [clear, setClear] = useState(false)
  const lock = useRef(false)
  const active = useRef(false)
  const removeRef = useRef<HTMLButtonElement>(null)
  const clearRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const cancelClearRef = useRef<HTMLButtonElement>(null)
  const p = presetById(c.preset)
  const st = connStatus(c)
  const label = fold ? maskText(c.name) : c.name
  const [name, setName] = useState(c.name)
  const [baseURL, setBaseURL] = useState(c.baseURL)
  const [protocol, setProtocol] = useState(c.protocol)
  const [key, setKey] = useState('')
  const [keyTarget, setKeyTarget] = useState('')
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
    setPage('connection')
    setMq('')
    setTest(undefined)
    setConfirm(false)
    setClear(false)
    setKey('')
    setKeyErr(undefined)
    setNewModel('')
    setModelErr(undefined)
  }, [c.id])
  const dirty = name.trim() !== c.name || baseURL.trim() !== c.baseURL || protocol !== c.protocol
  const canStore = !!window.agent?.keys && (fold ? vault?.available === true : vault?.available !== false)
  const unsaved = dirty || !!key || priceDirty || !!newModel.trim()
  const mutating = !!(busy && busy !== 'test') || priceBusy || speedBusy
  const pending = !!busy || priceBusy || speedBusy
  const testBlocked = !!fold && (dirty || !!key || checkBusy)
  const urlIssue = fold && dirty ? customURLError(baseURL) : undefined
  const endpointError = !fold ? '' : !name.trim() ? (zh ? '请填写连接名称。' : 'Enter a connection name.') : urlIssue ? t(urlIssue) : ''
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useLayoutEffect(() => onDirty?.(unsaved), [unsaved, onDirty])
  useLayoutEffect(() => onBusy?.(mutating), [mutating, onBusy])
  useLayoutEffect(() => () => { onDirty?.(false); onBusy?.(false) }, [onDirty, onBusy])
  useLayoutEffect(() => {
    if (!fold) return
    if (confirm) cancelRef.current?.focus()
    if (clear) cancelClearRef.current?.focus()
  }, [confirm, clear, fold])
  useEffect(() => {
    if (fold && (dirty || key)) setTest(undefined)
  }, [dirty, key, fold])

  function navigate(next: Page) {
    setConfirm(false)
    setClear(false)
    setPage(next)
  }
  function move(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const next = e.key === 'ArrowRight' ? (i + 1) % pages.length
      : e.key === 'ArrowLeft' ? (i + pages.length - 1) % pages.length
        : e.key === 'Home' ? 0 : e.key === 'End' ? pages.length - 1 : -1
    if (next < 0) return
    e.preventDefault()
    e.stopPropagation()
    navigate(pages[next]!)
    document.getElementById(uid + '-tab-' + pages[next])?.focus()
  }
  function cancelConfirmation() {
    const target = clear ? clearRef : removeRef
    setConfirm(false)
    setClear(false)
    requestAnimationFrame(() => target.current?.focus())
  }
  function testMessage(r: ConnectionTestResponse) {
    if (!fold || r.ok) return testNote(r)
    // The endpoint is external. Never put a response body in the UI.
    const error = r.kind === 'timeout' ? t('Request timed out') : r.kind === 'unreachable'
      ? (zh ? '无法连接服务，请检查地址和网络。' : 'Service unreachable. Check the address and network.')
      : [t('Check the endpoint and protocol'), r.status ? 'HTTP ' + r.status : ''].filter(Boolean).join(' · ')
    return testNote({ ...r, error })
  }

  function refreshMessage(r: ConnectionTestResponse) {
    if (!fold || !r.added?.length) return refreshNote(r)
    // Local endpoints can enable newly discovered models automatically.
    const ids = new Set(r.added)
    const enabled = r.connection?.models.filter(m => ids.has(m.id) && m.enabled).length
    const found = zh ? '发现 ' + ids.size + ' 个新模型' : ids.size + (ids.size === 1 ? ' new model' : ' new models')
    return enabled == null ? found : found + ' · ' + (zh ? '其中已启用 ' + enabled + ' 个' : enabled + ' enabled')
  }

  async function run(tag: string, f: () => Promise<void>) {
    if (lock.current || (fold && (priceBusy || speedBusy))) return
    lock.current = true
    setBusy(tag)
    if (fold && ['key', 'save', 'test', 'refresh'].includes(tag)) setTest(undefined)
    try {
      await f()
    } catch (e: any) {
      if (!active.current) return
      if (fold && tag === 'key') setKeyErr(zh ? '无法更新密钥，请检查系统密钥存储后重试。' : 'Key update failed. Check the system key store and retry.')
      else if (fold && (tag === 'test' || tag === 'refresh')) setTest({ ok: false, text: t('Check the endpoint and protocol') })
      else onError(fold ? maskText(e?.message || t('failed')) : e.message)
    } finally {
      lock.current = false
      setBusy(null)
    }
  }
  const flushEndpoint = async () => {
    if (!dirty || fold) return false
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
  // store the key, then list the models with it right away (a manual save and an accepted typed key alike)
  const storeAndRefresh = async (k: string) => {
    await flushEndpoint()
    await window.agent!.keys!.set(c.id, fold ? k.trim() : k)
    setKey('')
    await new Promise((r) => setTimeout(r, 120)) // the server gets the key over the main process's port
    const r = await client.refreshConnectionModels(c.id).catch(() => null)
    const saved = fold && vault?.strength === 'weak' ? t('Stored on this machine (no keyring)') : t('Key saved to the OS keychain')
    if (fold && !r?.ok) setTest(r ? testMessage(r) : { ok: false, text: t('Check the endpoint and protocol') })
    await onChanged(r?.ok ? saved + ' · ' + refreshMessage(r) : saved)
  }
  const saveKey = () => {
    if (!canStore || (fold && (dirty || pending))) return
    const prob = keyProblem(key)
    if (prob) return setKeyErr(prob)
    setKeyErr(undefined)
    void run('key', () => storeAndRefresh(key))
  }
  // A URL reset must never send a candidate entered for a different host.
  // When the target changes, only the explicit Save key action can continue.
  const target = JSON.stringify([c.id, protocol, baseURL.trim().replace(/\/+$/, '')])
  const changedTarget = !!fold && !!key && keyTarget !== target
  const mayCheck = !changedTarget && !suspended && canStore && (!fold || (page === 'connection' && !dirty && !pending && !keyErr && !clear))
  const autoCheck = useKeyAutoCheck(key, (k) => client.probeConnectionKey(c.id, k), (k) => {
    if (active.current && mayCheck) return run('key', () => storeAndRefresh(k))
  }, { enabled: mayCheck, valid: (k) => !keyProblem(k) })
  const clearKey = () => run('key', async () => (await window.agent!.keys!.clear(c.id), await new Promise((r) => setTimeout(r, 120)), await onChanged(t('Key removed'))))
  const doTest = () =>
    run('test', async () => {
      const saved = await flushEndpoint()
      setTest(testMessage(await client.testConnection(c.id)))
      if (saved) await onChanged()
    })
  const refresh = () =>
    run('refresh', async () => {
      await flushEndpoint()
      const r = await client.refreshConnectionModels(c.id)
      const status = testMessage(r)
      setTest(fold && r.ok && r.added?.length ? { ...status, text: refreshMessage(r) } : status)
      await onChanged(fold ? undefined : refreshNote(r))
    })
  const setModels = (models: ConnectionSummary['models']) => run('models', async () => (await client.updateConnection(c.id, { models }), await onChanged()))
  const addModel = () => {
    if (pending) return
    const r = addModelId(c.models, newModel)
    if ('error' in r) return setModelErr(fold && zh
      ? !newModel.trim() ? '请填写模型 ID。' : r.error.endsWith('is already listed') ? '列表中已有此模型。' : '模型 ID 只能使用字母、数字和 . : / @ + - _'
      : r.error)
    setModelErr(undefined)
    void run('models', async () => {
      await client.updateConnection(c.id, { models: r.models })
      setNewModel('')
      if (fold) setMq('')
      await onChanged()
    })
  }
  const shown = filterModels(c.models, mq)
  const on = c.models.filter((m) => m.enabled).length
  const enableShown = shown.some((m) => !m.enabled)

  const deployment = !c.builtin && (
    <label className="wide conn-deploy">
      <span className="faint xsmall">{t('Model deployment')}</span>
      <select
        className="field"
        value={c.deploy ?? 'auto'}
        disabled={pending}
        aria-label={t('Model deployment')}
        onChange={(e) => void run('deploy', async () => (await client.updateConnection(c.id, { deploy: e.target.value as 'auto' | 'self-hosted' | 'cloud' }), await onChanged(t('Saved'))))}
      >
        <option value="auto">{t('Automatic — {kind}', { kind: c.deploy ? t('decided from the URL and models') : c.selfHosted ? t('self-hosted model') : t('official cloud API') })}</option>
        <option value="self-hosted">{t('Self-hosted model (vLLM, SGLang, Ollama, LM Studio, llama.cpp, relay…)')}</option>
        <option value="cloud">{t('Official cloud API')}</option>
      </select>
      <span className="faint xsmall conn-deploy-why">{deployNote(c)}</span>
    </label>
  )
  const affinity = (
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
          disabled={pending}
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
  )
  const endpoint = (
    <section className="conn-card" aria-label={t('Endpoint')}>
      <div className="conn-card-head">
        <h4>{t('Endpoint')}</h4>
        <span className="grow" />
        {dirty && (
          <>
            <button className="btn sm ghost" disabled={pending} onClick={() => (setName(c.name), setBaseURL(c.baseURL), setProtocol(c.protocol))}>
              {t('Reset')}
            </button>
            <button className="btn sm primary conn-save" onClick={() => void saveEndpoint()} disabled={pending || !!endpointError}>
              {busy === 'save' ? <Spinner /> : null} {t('Save')}
            </button>
          </>
        )}
      </div>
      <div className="conn-form" onKeyDown={e => {
        if (fold && e.key === 'Enter' && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement) {
          e.preventDefault()
          if (dirty && !endpointError && !pending) void saveEndpoint()
        }
      }}>
        <label>
          <span className="faint xsmall">{t('Name')}</span>
          <input className="field" value={name} aria-invalid={fold && !name.trim() || undefined} disabled={!!fold && pending} onChange={(e) => setName(e.target.value)} maxLength={60} />
        </label>
        <label>
          <span className="faint xsmall">{t('Protocol')}</span>
          <select className="field" value={protocol} disabled={!!fold && pending} onChange={(e) => setProtocol(e.target.value as typeof protocol)}>
            {CONNECTION_PROTOCOLS.map((x) => (
              <option key={x} value={x}>
                {PROTOCOL_LABELS[x]}
              </option>
            ))}
          </select>
        </label>
        <label className="wide">
          <span className="faint xsmall">{t('Base URL')}</span>
          <input className="field mono" value={baseURL} aria-invalid={!!urlIssue || undefined} disabled={!!fold && pending} onChange={(e) => setBaseURL(e.target.value)} spellCheck={false} placeholder="https://api.example.com/v1" />
        </label>
        {!fold && deployment}
      </div>
      {endpointError && <div className="conn-err xsmall" role="alert">{endpointError}</div>}
      {!fold && affinity}
    </section>
  )
  const credentials = (
    <KeySection fold={fold} clear={clear} cancelRef={cancelClearRef} clearRef={clearRef} onCancel={cancelConfirmation}
      blocked={!!fold && dirty} pending={pending} c={c} p={p} canStore={canStore} vault={vault}
      keyVal={key} setKey={(v) => (setKey(v), setKeyTarget(target), setKeyErr(undefined))} keyErr={keyErr} check={autoCheck}
      busy={busy} onSave={saveKey} onClear={() => {
        if (fold && !clear) return setClear(true)
        setClear(false)
        void clearKey()
      }} />
  )
  const modelCheck = (
    <ConnectionModelCheck
      key={JSON.stringify([c.id, c.updatedAt, c.key, c.keyHint, c.baseURL, c.protocol, dirty, !!key])}
      client={client} conn={c} busy={pending} dirty={dirty || !!key} fold={fold} onRunning={setCheckBusy}
    />
  )
  const models = (
    <section className="conn-card" aria-label={t('Models')}>
      <div className="conn-card-head">
        <h4>{t('Models')}</h4>
        <span className="faint xsmall">
          {t('{on} of {n} on', { on, n: c.models.length })}
          {c.refreshedAt ? t(' · refreshed from the endpoint') : ''}
        </span>
        <span className="grow" />
        {(c.models.length > 6 || mq) && (
          <label className="search-field conn-model-search">
            <Search size={12} />
            <input placeholder={t('Filter models')} value={mq} onChange={(e) => setMq(e.target.value)} aria-label={t('Filter models')} />
          </label>
        )}
        <button
          className="btn sm ghost"
          disabled={pending || !shown.length}
          onClick={() =>
            void setModels(
              setAll(
                c.models,
                shown.map((m) => m.id),
                enableShown,
              ),
            )
          }
        >
          {fold && mq.trim() ? (enableShown ? (zh ? '启用筛选项' : 'Enable matches') : (zh ? '停用筛选项' : 'Disable matches')) : enableShown ? t('All on') : t('All off')}
        </button>
        <button className="btn sm conn-refresh" onClick={refresh} disabled={pending || testBlocked}>
          {busy === 'refresh' ? <Spinner /> : <RefreshCw size={13} />} {t('Refresh list')}
        </button>
      </div>
      {c.models.length === 0 ? (
        <div className="conn-empty faint small">{t('No models yet. Refresh the list from the endpoint, or add an id below.')}</div>
      ) : fold && !shown.length ? (
        <div className="conn-empty faint small" role="status">
          {zh ? '没有匹配的模型。' : 'No matching models.'}
          <button type="button" className="btn sm ghost" onClick={() => setMq('')}>{zh ? '清除筛选' : 'Clear filter'}</button>
        </div>
      ) : (
        <ul className="conn-models">
          {shown.map((m) => (
            <li key={m.id} className={m.enabled ? 'on' : ''}>
              <span className="mono ellipsis" title={m.id}>{m.id}</span>
              {fold && !!m.contextWindow && <span className="fc-context faint xsmall">{ctxLabel(m.contextWindow)}</span>}
              <span className="grow" />
              <button
                role="switch"
                aria-checked={m.enabled}
                aria-label={(fold && zh ? '启用 ' : 'Use ') + m.id}
                className={`switch ${m.enabled ? 'on' : ''}`}
                disabled={pending}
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
          disabled={pending} aria-invalid={!!modelErr || undefined}
          onChange={(e) => (setNewModel(e.target.value), setModelErr(undefined))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addModel() }
          }}
          aria-label={t('Model id')}
        />
        <button className="btn sm" onClick={addModel} disabled={!newModel.trim() || pending}>
          <Plus size={13} /> {t('Add')}
        </button>
        {modelErr && <span className="conn-err xsmall" role="alert">{modelErr}</span>}
      </div>
    </section>
  )
  const advanced = (
    <>
      {fold && <section className="conn-card fc-tuning">
        {deployment && <div className="conn-form">{deployment}</div>}
        {affinity}
      </section>}
      <ConnectionPrices client={client} conn={c} onChanged={onChanged} fold={fold} onDirty={setPriceDirty} onBusy={setPriceBusy} blocked={!!busy || speedBusy} />
      {c.selfHosted && <LocalSpeedSection client={client} conn={c} onError={onError} blocked={!!busy || priceBusy} onBusy={setSpeedBusy} />}

      <div className="conn-danger">
        {confirm ? (
          <>
            <span className="small">{t('Remove {name}? Its stored key is deleted too.', { name: label })}</span>
            <button
              className="btn sm danger conn-remove-yes" disabled={pending}
              onClick={() => void run('remove', async () => (window.agent?.keys && c.key === 'stored' && (await window.agent.keys.clear(c.id)), await client.removeConnection(c.id), onRemoved(t('{name} removed', { name: c.name }))))}
            >
              {t('Remove')}
            </button>
            <button className="btn sm ghost" disabled={pending} ref={cancelRef} onClick={cancelConfirmation}>
              {t('Cancel')}
            </button>
          </>
        ) : (
          <button className="btn sm ghost conn-remove" ref={removeRef} disabled={pending} onClick={() => setConfirm(true)}>
            <Trash2 size={13} /> {t('Remove connection')}
          </button>
        )}
      </div>
    </>
  )

  const labels = zh ? ['连接信息', '模型', '高级'] : ['Connection', 'Models', 'Advanced']
  const drafts = [dirty || !!key, !!newModel.trim(), priceDirty]
  const content = [<>{endpoint}{credentials}</>, <>{modelCheck}{models}</>, advanced]
  return (
    <div className={fold ? 'conn-detail fold-connection' : 'conn-detail'} data-conn={c.id}
      onKeyDown={e => {
        if (!fold || e.nativeEvent.isComposing) return
        if (e.key === 'Escape' && (confirm || clear)) {
          e.preventDefault()
          e.stopPropagation()
          cancelConfirmation()
        }
      }}>
      <div className="conn-hero">
        <Mono name={fold && c.preset === 'custom' ? label : p?.label ?? label} tint={p?.tint ?? 'var(--fold-hill)'} size="lg" />
        <div className="conn-hero-id">
          <div className="conn-hero-title">
            <h3 className="ellipsis" title={label}>{label}</h3>
            <span className={`conn-pill tone-${st.tone}`} data-state={st.tone}>
              <i className={`conn-dot tone-${st.tone}`} aria-hidden /> {st.label}
            </span>
          </div>
          <div className="faint xsmall">
            {(!fold || (p && p.label !== c.name && c.preset !== 'custom')) && <>{p?.label ?? t('Custom')} · </>}{PROTOCOL_LABELS[c.protocol]} · {fold && zh && st.tone === 'ok' ? '已启用 ' + on + ' 个模型' : st.detail}
          </div>
        </div>
        <span className="grow" />
        <button className="btn sm conn-test-btn" onClick={doTest} disabled={pending || testBlocked} aria-busy={busy === 'test'} title={t('List the endpoint\'s models with the saved settings')}>
          {busy === 'test' ? <Spinner /> : <Zap size={13} />} {fold ? (busy === 'test' ? (zh ? '测试中' : 'Testing') : (zh ? '测试连接' : 'Test connection')) : t('Test')}
        </button>
        <label className="conn-enable faint small">
          <button
            role="switch"
            aria-checked={c.enabled}
            aria-label={t('Use this connection')}
            className={`switch ${c.enabled ? 'on' : ''}`}
            disabled={pending}
            onClick={() => void run('enable', async () => (await client.updateConnection(c.id, { enabled: !c.enabled }), await onChanged(c.enabled ? t('Turned off') : t('Turned on'))))}
          >
            <span className="knob" />
          </button>
          {c.enabled ? t('On') : t('Off')}
        </label>
      </div>
      {fold && (dirty || !!key) && <div className="fc-unsaved" role="status">
        <Info size={14} />{dirty ? (zh ? '请先保存或重置接口更改，再测试连接。' : 'Save or reset the endpoint before testing.')
          : changedTarget ? (zh ? '接口已变更。请核对地址后手动保存密钥，或清空输入。' : 'Endpoint changed. Check the address and save the key manually or clear the field.')
            : (zh ? '密钥尚未保存，暂时无法测试连接。' : 'Save or clear the key before testing.')}
      </div>}
      {test && (
        <div className={`conn-test ${test.ok ? (test.warn ? 'warn' : 'ok') : 'bad'}`} role="status">
          {test.ok && !test.warn ? <CircleCheck size={14} /> : test.ok ? <TriangleAlert size={14} /> : <CircleAlert size={14} />}
          <span className="conn-test-text">{test.text}</span>
          {fold && <button type="button" className="icon-btn sm" aria-label={t('Dismiss')} onClick={() => setTest(undefined)}><X size={14} /></button>}
        </div>
      )}
      {fold ? <>
        <div className="fcd-tabs" role="tablist" aria-label={zh ? '连接设置' : 'Connection settings'}>
          {pages.map((id, i) =>
            <button type="button" key={id} className="fc-tab" data-page={id} role="tab" id={uid + '-tab-' + id}
              aria-selected={id === page} aria-controls={uid + '-panel-' + id} tabIndex={id === page ? 0 : -1}
              onClick={() => navigate(id)} onKeyDown={(e) => move(e, i)}>
              {labels[i]}
              {id === 'models' && <span className="fc-count">{on}</span>}
              {drafts[i] && <i className="fc-draft" role="img" aria-label={zh ? '尚未保存' : 'Unsaved changes'} />}
            </button>)}
        </div>
        {pages.map((id, i) =>
          <div role="tabpanel" key={id} hidden={id !== page} id={uid + '-panel-' + id} aria-labelledby={uid + '-tab-' + id} className="fc-panel">
            {content[i]}
          </div>)}
      </> : <>{modelCheck}{endpoint}{credentials}{models}{advanced}</>}
    </div>
  )
}

function KeySection(x: {
  fold?: boolean
  clear: boolean
  clearRef: RefObject<HTMLButtonElement | null>
  cancelRef: RefObject<HTMLButtonElement | null>
  onCancel(): void
  blocked: boolean
  pending: boolean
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
  const zh = getLocale() === 'zh-CN'
  return (
    <section className="conn-card" aria-label={t('API key')}>
      <div className="conn-card-head">
        <h4>{t('API key')}</h4>
        <span className={`conn-key-state xsmall key-${c.key}`}>
          {c.key === 'stored' ? <ShieldCheck size={12} /> : <KeyRound size={12} />} {keyLine(c, x.vault?.strength === 'weak')}
        </span>
        <span className="grow" />
        {c.key === 'stored' && (
          <button className="btn sm ghost conn-key-clear" ref={x.clearRef} onClick={x.onClear} disabled={x.pending || x.clear || !!(x.fold && (!x.canStore || x.keyVal))}>
            {t('Remove key')}
          </button>
        )}
      </div>
      {x.clear && <div className="fc-clear-key">
        <span>{zh ? '移除此连接已保存的密钥？' : 'Remove the saved key for this connection?'}</span>
        <button type="button" className="btn sm ghost" ref={x.cancelRef} onClick={x.onCancel}>{t('Cancel')}</button>
        <button type="button" className="btn sm danger conn-key-yes" onClick={x.onClear}>{t('Remove')}</button>
      </div>}
      <div className="conn-key-row">
        <input
          className="field mono conn-key-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={c.key === 'stored' ? t('Paste a new key to replace it') : local ? t('Optional; local servers usually need no key') : t('Paste your API key')}
          value={x.keyVal}
          onChange={(e) => x.setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); x.onSave() }
          }}
          disabled={!x.canStore || x.clear || (x.fold && x.pending)}
          aria-invalid={!!x.keyErr || x.check?.phase === 'invalid' || undefined}
          aria-label={t('API key')}
        />
        <button className="btn sm primary conn-key-save" onClick={x.onSave} disabled={!x.canStore || x.blocked || !x.keyVal || x.pending}>
          {x.busy === 'key' ? <Spinner /> : null} {t('Save key')}
        </button>
      </div>
      {x.keyErr && <div className="conn-err xsmall" role="alert">{x.keyErr}</div>}
      {!x.keyErr && x.check && keyCheckLine(x.check) && (
        <div className={`conn-key-check xsmall tone-${keyCheckLine(x.check)!.tone}`} data-testid="key-check" data-phase={x.check.phase} role="status">
          {x.check.phase === 'checking' && <Spinner />} {t(keyCheckLine(x.check)!.text, keyCheckLine(x.check)!.vars)}
        </div>
      )}
      <div className="conn-key-foot faint xsmall">
        {x.fold && x.canStore && !x.blocked && x.vault?.strength === 'weak' && (zh ? '验证通过后会自动保存。' : 'Valid keys are saved automatically. ')}
        {!x.canStore
          ? t('Storing keys needs the desktop app with an OS keychain. You can still use an environment variable.')
          : x.vault?.strength === 'weak'
            ? t('No system keyring was found, so the key is kept unencrypted in a file only your user can read. Install gnome-keyring or KWallet for real encryption.')
            : x.fold ? (zh ? '密钥验证通过后自动存入系统钥匙串，保存后不再显示。' : 'Validated keys are saved to the system keychain and never shown again.')
              : t('Encrypted with your OS keychain. The app never shows it again; only the local agent server gets it.')}
        {p?.keyURL && !local && (
          <>
            {' '}
            {t('Get a key at')}{' '}<span className="mono">{new URL(p.keyURL).host}</span>{zh ? '。' : '.'}
          </>
        )}
      </div>
    </section>
  )
}

/** image-size choices (pixels; 0 = send as is) */
export const IMAGE_SIZE_CHOICES: Array<{ px: number; label: string }> = [
  { px: 1920 * 1080, label: '1920×1080' },
  { px: 2560 * 1440, label: '2560×1440' },
  { px: 0, label: 'original' },
]

/** "8k", "32k", "128k" */
export const ctxLabel = (n: number) => (n % 1024 === 0 ? `${n / 1024}k` : String(n))

/** why a connection is (not) treated as self-hosted */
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

/** speed switches for self-hosted models (one setting for all of them) + what this server reports */
function LocalSpeedSection({ client, conn, onError, onBusy, blocked }: { client: AgentClient; conn: ConnectionSummary; onError(msg: string): void; onBusy(value: boolean): void; blocked: boolean }) {
  const [s, setS] = useState<LocalModelsResponse>()
  const [info, setInfo] = useState<ServerInfoResponse | null>()
  const [busy, setBusy] = useState<string | null>(null)
  const pending = !!busy || blocked
  useLayoutEffect(() => {
    onBusy(!!busy)
    return () => onBusy(false)
  }, [busy, onBusy])
  useEffect(() => {
    let live = true
    client.localModels().then((r) => live && setS(r), (e) => live && onError(e?.message ?? String(e)))
    return () => {
      live = false
    }
  }, [client])
  useEffect(() => {
    let live = true
    setInfo(conn.protocol === 'openai-chat' ? undefined : null)
    if (conn.protocol === 'openai-chat') client.connectionServerInfo(conn.id).then((r) => live && setInfo(r), () => live && setInfo(null))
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
      <button role="switch" aria-checked={e[k]} aria-label={title} className={`switch ${e[k] ? 'on' : ''}`} disabled={pending} onClick={() => void save(k, { [k]: !e[k] })}>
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
        {info === null ? (
          <span className="faint">{t('Server type not detected (a relay or an unknown server)')}</span>
        ) : !info ? (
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
          <select className="field" value={saved ?? ''} disabled={pending} onChange={(ev) => void save('ctx', { contextWindow: ev.target.value === '' ? null : Number(ev.target.value) })} aria-label={t('Context length of the model server')}>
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
          <select className="field" value={s.maxPixels} disabled={pending} onChange={(ev) => void save('px', { maxPixels: Number(ev.target.value) === s.defaultMaxPixels ? null : Number(ev.target.value) })} aria-label={t('Largest image size sent (all models)')}>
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
