// `/refine` (review the chat, queue at most three lesson candidates) and the local masking model proxy switch.
import {
  connectionIdOf,
  createModel,
  defaultModelFor,
  isConnectionProvider,
  loadEnterprisePolicy,
  loadSettings,
  PROXY_DEFAULT_PORT,
  readSettingsText,
  refineSettings,
  runRefine,
  startLocalProxy,
  writeSettingsJson,
  ExperienceError,
  EgressBlockedError,
  experienceReady,
  experienceRuns,
  type EnterpriseRuntime,
  type LocalProxy,
  type ModelOptions,
  type ProviderId,
  type ResolvedConnection,
} from '@ode/core'
import fs from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { ProxyPutBody, ProxyResponse, RefineBody, RefineResponse, RefineSettingsResponse } from './protocol-refine'

export interface RefineProxyDeps {
  home: string
  env: NodeJS.ProcessEnv
  getLive: (id: string) => LiveSession | undefined
  store: { get(id: string): { meta: { title?: string; compactions?: any[] }; messages: any[] } | undefined }
  /** builds a model (already wrapped by enterprise masking when it is on) */
  makeModel: typeof createModel
  /** builds a model without the enterprise wrapper (the proxy masks on its own) */
  rawMakeModel: typeof createModel
  modelOptions: Partial<ModelOptions> | undefined
  modelEnv: () => NodeJS.ProcessEnv
  resolveConnection: (id: string) => ResolvedConnection | undefined
  splitModelId: (id: string) => { provider: ProviderId; model: string }
  defaultProvider: () => ProviderId | undefined
  enterprise: () => EnterpriseRuntime | undefined
  /** start a switched-on proxy now (default true) */
  autostart?: boolean
}

/** write one section of ~/.ode/settings.json, keeping the rest */
function saveSection(home: string, key: 'refine' | 'proxy', patch: Record<string, unknown>) {
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur = s[key] && typeof s[key] === 'object' && !Array.isArray(s[key]) ? (s[key] as Record<string, unknown>) : {}
  s[key] = { ...cur, ...patch }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

export function refineProxyRoutes(app: Hono, d: RefineProxyDeps): { close(): Promise<void>; proxy(): LocalProxy | undefined } {
  const policy = () => d.enterprise()?.policy ?? loadEnterprisePolicy({ env: d.env, home: d.home })
  const baseURLOf = (provider: ProviderId, mo: Partial<ModelOptions> | undefined) => mo?.baseURL ?? (isConnectionProvider(provider) ? d.resolveConnection(connectionIdOf(provider))?.baseURL : undefined)

  const refineView = (): RefineSettingsResponse => {
    const r = refineSettings(loadSettings(d.home, d.home), policy())
    return { enabled: r.enabled, autoSuggest: r.autoSuggest, autoSuggestLocked: r.autoSuggestLocked }
  }
  app.get('/api/refine', (c) => c.json(refineView()))
  app.put('/api/refine', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const patch: Record<string, boolean> = {}
    for (const k of ['enabled', 'autoSuggest']) {
      if (b[k] === undefined) continue
      if (typeof b[k] !== 'boolean') return c.json({ error: `${k} must be true or false` }, 400)
      patch[k] = b[k] as boolean
    }
    if (patch.autoSuggest === true && refineView().autoSuggestLocked) return c.json({ error: 'set by your administrator: refine.autoSuggest', code: 'locked' }, 403)
    saveSection(d.home, 'refine', patch)
    return c.json(refineView())
  })

  app.post('/api/sessions/:id/refine', async (c) => {
    const l = d.getLive(c.req.param('id'))
    if (!l) return c.json({ error: 'not found' }, 404)
    if (!refineView().enabled) return c.json({ error: '/refine is switched off in settings', code: 'off' }, 403)
    if (l.busy) return c.json({ error: 'a turn is running; run /refine after it finishes', code: 'busy' }, 409)
    const b = (await c.req.json().catch(() => ({}))) as RefineBody
    const note = typeof b.note === 'string' ? b.note.slice(0, 1000) : undefined
    let m: ReturnType<typeof createModel>
    try {
      m = d.makeModel({ ...d.modelOptions, provider: l.provider, model: l.model, env: d.modelEnv(), resolveConnection: d.resolveConnection, mockScript: l.provider === 'mock' ? (d.modelOptions?.mockScript ?? d.env.ODE_MOCK_SCRIPT) : undefined })
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    const s = d.store.get(l.id)
    try {
      const r = await runRefine({
        model: m.model,
        home: d.home,
        sessionId: l.id,
        cwd: l.cwd,
        messages: s?.messages ?? [],
        ...(s?.meta.compactions ? { compactions: s.meta.compactions } : {}),
        ...(s?.meta.title ? { title: s.meta.title } : {}),
        ...(note ? { note } : {}),
        ...(baseURLOf(l.provider, d.modelOptions) ? { baseURL: baseURLOf(l.provider, d.modelOptions) } : {}),
        // the chat's own placeholders when enterprise masking is on; otherwise a fresh redactor masking every kind
        ...(d.enterprise()?.redactor ? { redactor: d.enterprise()!.redactor } : {}),
        signal: c.req.raw.signal,
      })
      const res: RefineResponse = {
        model: m.id,
        items: r.recorded.map((x) => ({ id: x.item.id, kind: x.item.kind, title: x.item.title, text: x.item.text, ...(x.item.target ? { target: x.item.target } : {}), status: x.item.status, runs: experienceRuns(x.item), ready: experienceReady(x.item), created: x.created, repeat: x.repeat })),
        dropped: r.dropped,
      }
      return c.json(res)
    } catch (e) {
      if (e instanceof EgressBlockedError) return c.json({ error: 'The model endpoint is not on the outbound allowlist.', code: 'blocked' }, 403)
      if (e instanceof ExperienceError) return c.json({ error: e.message, code: 'bad-reply' }, 502)
      return c.json({ error: String((e as Error)?.message ?? e).slice(0, 300) }, 502)
    }
  })

  // ---- local masking model proxy ----
  let running: LocalProxy | undefined
  const proxySettings = () => {
    const p = loadSettings(d.home, d.home).proxy ?? {}
    return { enabled: p.enabled === true, port: p.port ?? PROXY_DEFAULT_PORT, restorePlaceholders: p.restorePlaceholders !== false, anthropic: p.anthropic === true }
  }
  const proxyView = (error?: string): ProxyResponse => {
    const s = proxySettings()
    const pol = policy()
    return {
      ...s,
      allowed: pol.proxy.allowed !== false,
      locked: pol.locked.includes('proxy.allowed'),
      running: !!running,
      ...(running ? { url: `${running.url}/v1`, token: running.token } : {}),
      ...(error ? { error } : {}),
    }
  }
  const resolveModel = (name: string | undefined) => {
    const st = loadSettings(d.home, d.home)
    let provider: ProviderId | undefined
    let model: string | undefined
    if (name?.includes('/')) ({ provider, model } = d.splitModelId(name))
    else {
      provider = (st.provider as ProviderId | undefined) ?? d.defaultProvider()
      model = name || st.model
    }
    if (!provider) throw new Error('no model provider is set up')
    const mo = { ...d.modelOptions, provider, model: model || defaultModelFor(provider, d.resolveConnection), env: d.modelEnv(), resolveConnection: d.resolveConnection, mockScript: provider === 'mock' ? (d.modelOptions?.mockScript ?? d.env.ODE_MOCK_SCRIPT) : undefined }
    const m = d.rawMakeModel(mo)
    const baseURL = baseURLOf(provider, d.modelOptions)
    return { model: m.model, id: m.id, ...(baseURL ? { baseURL } : {}) }
  }
  const startProxy = async () => {
    if (running) return
    const pol = policy()
    const s = proxySettings()
    running = await startLocalProxy({
      port: s.port,
      resolveModel,
      restorePlaceholders: s.restorePlaceholders,
      anthropic: s.anthropic,
      redaction: { internalDomains: pol.redaction.internalDomains, terms: pol.redaction.terms },
    })
  }
  const stopProxy = async () => {
    const r = running
    running = undefined
    await r?.close()
  }
  app.get('/api/proxy', (c) => c.json(proxyView()))
  app.put('/api/proxy', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as ProxyPutBody
    const patch: Record<string, unknown> = {}
    for (const k of ['enabled', 'restorePlaceholders', 'anthropic'] as const) {
      if (b[k] === undefined) continue
      if (typeof b[k] !== 'boolean') return c.json({ error: `${k} must be true or false` }, 400)
      patch[k] = b[k]
    }
    if (b.port !== undefined) {
      if (typeof b.port !== 'number' || !Number.isInteger(b.port) || b.port < 1024 || b.port > 65535) return c.json({ error: 'port must be 1024–65535' }, 400)
      patch.port = b.port
    }
    if (patch.enabled === true && policy().proxy.allowed === false) return c.json({ error: 'set by your administrator: proxy.allowed', code: 'locked' }, 403)
    saveSection(d.home, 'proxy', patch)
    await stopProxy()
    // a short-lived CLI process (`ode proxy on`) only saves the switch
    if (proxySettings().enabled && d.autostart !== false) {
      try {
        await startProxy()
      } catch (e: any) {
        return c.json(proxyView(e?.code === 'EADDRINUSE' ? 'That port is in use; pick another one.' : String(e?.message ?? e).slice(0, 200)))
      }
    }
    return c.json(proxyView())
  })
  // a proxy switched on earlier starts with the app (only when the policy allows it)
  // A broken settings.json must not stop the app from booting; the routes report it later.
  let autoOn = false
  try {
    autoOn = d.autostart !== false && proxySettings().enabled && policy().proxy.allowed !== false
  } catch {
    autoOn = false
  }
  if (autoOn) void startProxy().catch(() => {})
  return { close: stopProxy, proxy: () => running }
}
