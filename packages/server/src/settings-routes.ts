import path from 'node:path'
import { stepLimitRoutes } from './step-limit-routes'; import { autoReviewRoutes } from './auto-review-routes'
import {
  lspStatus,
  saveAutoDiagnostics,
  saveAutoDiagnosticsLevel,
  type LspPool,
  saveSpendLimit,
  cleanReplyLanguage,
  normalizeLocale,
  resolveReplyLanguage,
  replyLanguageName,
  saveReplyLanguage,
  type ReplyLanguage,
  SANDBOX_MODES,
  normalizeSandboxMode,
  resolveSandbox,
  defaultSandbox,
  sandboxLayout,
  saveSandboxSettings,
  type SandboxSupport,
  cleanRoleModel,
  FOLLOW_MAIN,
  setRoleModel,
  cleanRelayModel,
  readVisionRelay,
  setVisionRelay,
  setLocalModelSettings,
  readLocalModelSettings,
  localModelSettings,
  setVisionMaxPixels,
  readVisionMaxPixels,
  DEFAULT_MAX_IMAGE_PIXELS,
  LOCAL_CONTEXT_CHOICES,
  userSettingsFile,
  isProviderId,
  loadSettings,
  listPlugins,
  loadAgentRoles,
  pluginAgents,
  type SpendLimitStatus,
  type ResolvedPlugins,
} from '@ode/core'
import { Hono } from 'hono'
import type { LiveSession } from './live-session'
import { indexDir } from './code-index-routes'
import type {
  PluginsResponse,
  PluginSummary,
  RoleSummary,
  RolesResponse,
  RoleModelBody,
  VisionRelayBody,
  LocalModelsBody,
  LocalModelsResponse,
  SpendLimitBody,
  SpendLimitResponse,
  ReplyLanguageBody,
  ReplyLanguageResponse,
  SandboxBody,
  SandboxResponse,
  LspStatusResponse,
  LspActionResponse,
} from './protocol'

/** What settings routes need from `createApp` (split out of app.ts, BL-342). */
export interface SettingsRouteDeps {
  home: string
  env: NodeJS.ProcessEnv
  live: Map<string, LiveSession>
  lspPool: LspPool
  sandboxSupport: () => SandboxSupport
  spendNow: () => SpendLimitStatus
  spendFiles: () => string[]
  getUiLocale: () => string | undefined
  setUiLocale: (v: string | undefined) => void
  replyFor: (cwd: string) => ReplyLanguage | undefined
  pluginsFor: (cwd: string, only?: string[]) => ResolvedPlugins
  pluginSummary: (p: ReturnType<typeof listPlugins>[number]) => PluginSummary
  resolveConnection: (id: string) => unknown
}

/**
 * Settings cluster: reply-language / spend / lsp / sandbox / roles /
 * local-models / vision relay / plugins list (BL-342 extract from createApp).
 */
export function settingsRoutes(app: Hono, d: SettingsRouteDeps): void {
  const {
    home,
    env,
    live,
    lspPool,
    sandboxSupport,
    spendNow,
    spendFiles,
    getUiLocale,
    setUiLocale,
    replyFor,
    pluginsFor,
    pluginSummary,
    resolveConnection,
  } = d
  stepLimitRoutes(app, { home, live })
  autoReviewRoutes(app, { home }) // BL-270c

  /** BL-112: the reply language (saved setting, the app's interface language, what new turns in `cwd` use) */
  const replyLanguageRes = (cwd?: string): ReplyLanguageResponse => {
    const dir = cwd ? path.resolve(cwd) : home
    const user = loadSettings(home, home).replyLanguage ?? 'auto'
    const here = dir === home ? user : (loadSettings(dir, home).replyLanguage ?? 'auto')
    const uiLocale = getUiLocale()
    const eff = resolveReplyLanguage(here, uiLocale)
    return {
      setting: user,
      ...(uiLocale ? { uiLocale } : {}),
      ...(eff ? { effective: { ...eff, name: replyLanguageName(eff.tag) } } : {}),
      ...(here !== user ? { project: here } : {}),
      settingsFile: userSettingsFile(home),
    }
  }
  app.get('/api/reply-language', (c) => {
    try {
      return c.json(replyLanguageRes(c.req.query('cwd') || undefined))
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
  })
  /** BL-112: save replyLanguage in ~/.ode/settings.json and/or report the interface language; live sessions follow from their next turn */
  app.put('/api/reply-language', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<ReplyLanguageBody> & Record<string, unknown>
    const extra = Object.keys(b).filter((k) => k !== 'replyLanguage' && k !== 'uiLocale')
    if (extra.length) return c.json({ error: `unsupported field${extra.length === 1 ? '' : 's'}: ${extra.join(', ')} (only replyLanguage and uiLocale)` }, 400)
    if (b.uiLocale !== undefined && b.uiLocale !== null && !normalizeLocale(b.uiLocale)) return c.json({ error: `bad uiLocale ${JSON.stringify(b.uiLocale)}` }, 400)
    if (b.replyLanguage !== undefined && b.replyLanguage !== null && !cleanReplyLanguage(b.replyLanguage)) return c.json({ error: 'replyLanguage must be "auto", "match" or a language tag such as zh-CN or en' }, 400)
    try {
      if (b.replyLanguage !== undefined) saveReplyLanguage(userSettingsFile(home), b.replyLanguage)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    if (b.uiLocale !== undefined) setUiLocale(normalizeLocale(b.uiLocale))
    // idle sessions switch now (so GET /api/sessions/:id shows it); running ones from their next model call
    for (const l of live.values()) {
      try {
        l.session?.setReplyLanguage(replyFor(l.cwd))
      } catch {
        /* a broken project settings file: that session keeps its language */
      }
    }
    return c.json(replyLanguageRes(c.req.query('cwd') || undefined))
  })

  /** BL-111: today's spend against the daily limit, and the saved limit */
  app.get('/api/spend-limit', (c) => {
    const res: SpendLimitResponse = { status: spendNow(), settings: loadSettings(home, home).spendLimit ?? {}, settingsFile: userSettingsFile(home), ledgers: spendFiles() }
    return c.json(res)
  })
  /** BL-111: Usage → Daily limit — only dailyCny, hardStop and (INV-6c) turnCny, in ~/.ode/settings.json */
  app.put('/api/spend-limit', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SpendLimitBody> & Record<string, unknown>
    const extra = Object.keys(b).filter((k) => k !== 'dailyCny' && k !== 'hardStop' && k !== 'turnCny')
    if (extra.length) return c.json({ error: `unsupported setting${extra.length === 1 ? '' : 's'}: ${extra.join(', ')} (only dailyCny, hardStop and turnCny can be changed here)` }, 400)
    try {
      saveSpendLimit(userSettingsFile(home), { dailyCny: b.dailyCny, hardStop: b.hardStop, turnCny: b.turnCny })
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    const res: SpendLimitResponse = { status: spendNow(), settings: loadSettings(home, home).spendLimit ?? {}, settingsFile: userSettingsFile(home), ledgers: spendFiles() }
    return c.json(res)
  })


  /** BL-072c: Language servers — what's installed, what runs, Start / Restart / Stop, and the auto-diagnostics switch */
  const lspDir = (q: unknown): string | undefined | { error: string } => {
    if (q === undefined || q === '') return undefined
    if (typeof q !== 'string') return { error: 'cwd must be an absolute path' }
    const d = indexDir(q)
    return d
  }
  const lspReply = (cwd?: string) => lspStatus({ pool: lspPool, ...(cwd ? { cwd } : {}), home, env }) satisfies LspStatusResponse
  app.get('/api/lsp', (c) => {
    const d = lspDir(c.req.query('cwd'))
    if (d && typeof d !== 'string') return c.json(d, 400)
    return c.json(lspReply(d))
  })
  app.post('/api/lsp/:action{start|restart|stop}', async (c) => {
    const action = c.req.param('action') as 'start' | 'restart' | 'stop'
    const b = (await c.req.json().catch(() => ({}))) as { id?: unknown; root?: unknown; cwd?: unknown }
    const root = lspDir(b.root)
    if (root && typeof root !== 'string') return c.json(root, 400)
    const cwd = lspDir(b.cwd)
    if (cwd && typeof cwd !== 'string') return c.json(cwd, 400)
    if (b.id !== undefined && (typeof b.id !== 'string' || !lspPool.specs.some((s) => s.id === b.id))) return c.json({ error: 'unknown language server' }, 400)
    const id = b.id as string | undefined
    if (action === 'stop') {
      const stopped = await lspPool.stop({ ...(id ? { id } : {}), ...(root ? { root } : {}) })
      return c.json({ ok: true, stopped, status: lspReply(cwd ?? root) } satisfies LspActionResponse)
    }
    if (!id || !root) return c.json({ error: 'id and root are required' }, 400)
    const h = action === 'restart' ? await lspPool.restart(id, root) : await lspPool.start(id, root)
    const status = lspReply(cwd ?? root)
    if ('error' in h) return c.json({ ok: false, error: h.error, status } satisfies LspActionResponse)
    return c.json({ ok: true, status } satisfies LspActionResponse)
  })
  app.put('/api/lsp/settings', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { autoDiagnostics?: unknown; autoDiagnosticsLevel?: unknown; cwd?: unknown }
    // BL-072e: either or both of the switch and the level
    if (b.autoDiagnostics === undefined && b.autoDiagnosticsLevel === undefined) return c.json({ error: 'autoDiagnostics must be true or false' }, 400)
    if (b.autoDiagnostics !== undefined && typeof b.autoDiagnostics !== 'boolean') return c.json({ error: 'autoDiagnostics must be true or false' }, 400)
    if (b.autoDiagnosticsLevel !== undefined && b.autoDiagnosticsLevel !== 'errors' && b.autoDiagnosticsLevel !== 'warnings')
      return c.json({ error: "autoDiagnosticsLevel must be 'errors' or 'warnings'" }, 400)
    const cwd = lspDir(b.cwd)
    if (cwd && typeof cwd !== 'string') return c.json(cwd, 400)
    try {
      if (typeof b.autoDiagnostics === 'boolean') saveAutoDiagnostics(home, b.autoDiagnostics)
      if (b.autoDiagnosticsLevel === 'errors' || b.autoDiagnosticsLevel === 'warnings') saveAutoDiagnosticsLevel(home, b.autoDiagnosticsLevel)
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
    return c.json(lspReply(cwd))
  })

  /** BL-091: the OS sandbox for Bash — this machine's support and what new sessions in `cwd` get */
  app.get('/api/sandbox', (c) => {
    const q = c.req.query('cwd')
    if (q !== undefined && !path.isAbsolute(q)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const cwd = q ? path.resolve(q) : home
    const r = resolveSandbox(loadSettings(cwd, home).sandbox, undefined, { home, support: sandboxSupport(), env })
    const policy = r.policy
    const user = loadSettings(home, home).sandbox ?? {}
    const res: SandboxResponse = {
      policy,
      source: r.source === 'flag' ? 'settings' : r.source,
      default: r.default,
      ...(r.fallback ? { fallback: r.fallback } : {}),
      user: { ...(user.mode ? { mode: user.mode } : {}), ...(user.network !== undefined ? { network: user.network } : {}) },
      support: sandboxSupport(),
      ...(q ? { layout: sandboxLayout(policy, cwd) } : {}),
      settingsFile: userSettingsFile(home),
    }
    return c.json(res)
  })

  /** BL-091: Settings → Sandbox — mode and network in ~/.ode/settings.json (writable folders stay hand-edited) */
  app.put('/api/sandbox', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SandboxBody> & Record<string, unknown>
    const extra = Object.keys(b).filter((k) => k !== 'mode' && k !== 'network')
    if (extra.length) return c.json({ error: `unsupported setting${extra.length === 1 ? '' : 's'}: ${extra.join(', ')} (only mode and network can be changed here)` }, 400)
    if (b.mode !== undefined && b.mode !== null && !normalizeSandboxMode(b.mode)) return c.json({ error: `mode must be one of ${SANDBOX_MODES.join(', ')}, or null for the default` }, 400)
    if (b.network !== undefined && typeof b.network !== 'boolean') return c.json({ error: 'network must be true or false' }, 400)
    let saved
    try {
      saved = saveSandboxSettings(userSettingsFile(home), { ...(b.mode !== undefined ? { mode: b.mode } : {}), ...(b.network !== undefined ? { network: b.network } : {}) })
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    // idle sessions pick it up on their next message; running turns keep theirs
    for (const l of live.values()) if (!l.busy) l.session = undefined
    // BL-091c: no saved mode = this machine's default
    return c.json({ mode: saved.mode ?? defaultSandbox(sandboxSupport(), env).mode, network: saved.network, source: saved.mode ? 'settings' : 'default' })
  })

  /** BL-081: sub-agent roles (built-in, ~/.ode/agents, project, plugins) for a workspace */
  app.get('/api/roles', (c) => {
    const cwd = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwd)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const { roles, errors } = loadAgentRoles(path.resolve(cwd), home)
    const names = new Set(roles.map((r) => r.name))
    const plugins = pluginsFor(path.resolve(cwd)).plugins
    const fromPlugins = plugins.flatMap((p) => pluginAgents([p]).map((r) => ({ r, plugin: p.name })))
    const out: RoleSummary[] = [
      ...roles.map((r) => ({ name: r.name, description: r.description, source: r.source, tools: r.tools, ...(r.model ? { model: r.model } : {}), ...(r.path ? { path: r.path } : {}) })),
      ...fromPlugins
        .filter(({ r }) => !names.has(r.name))
        .map(({ r, plugin }) => ({ name: r.name, description: r.description, source: 'plugin' as const, plugin, tools: r.tools, ...(r.model ? { model: r.model } : {}), ...(r.path ? { path: r.path } : {}) })),
    ]
    const pins = loadSettings(path.resolve(cwd), home).agentModels ?? {}
    const res: RolesResponse = {
      roles: out.map((r) => {
        const pin = pins[r.name]
        return { ...r, ...(pin ? { pinned: pin } : {}), modelSource: pin ? ('settings' as const) : r.model ? ('role' as const) : ('main' as const) }
      }),
      errors,
      settingsFile: userSettingsFile(home),
    }
    const relay = cleanRelayModel(loadSettings(path.resolve(cwd), home).vision?.relay)
    if (relay) res.visionRelay = relay
    const userRelay = readVisionRelay(userSettingsFile(home))
    if (userRelay) res.userVisionRelay = userRelay
    return c.json(res)
  })

  /** BL-282: local model speed-ups (user settings file) */
  const localModelsState = (): LocalModelsResponse => {
    const file = userSettingsFile(home)
    const saved = readLocalModelSettings(file) ?? {}
    const savedMaxPixels = readVisionMaxPixels(file)
    return { saved, effective: localModelSettings(saved), maxPixels: savedMaxPixels ?? DEFAULT_MAX_IMAGE_PIXELS, ...(savedMaxPixels !== undefined ? { savedMaxPixels } : {}), defaultMaxPixels: DEFAULT_MAX_IMAGE_PIXELS, contextChoices: LOCAL_CONTEXT_CHOICES }
  }
  app.get('/api/local-models', (c) => c.json(localModelsState()))
  app.put('/api/local-models', async (c) => {
    const b = (await c.req.json().catch(() => undefined)) as LocalModelsBody | undefined
    if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json({ error: 'expected an object' }, 400)
    const { maxPixels, ...rest } = b as Record<string, unknown>
    try {
      if (Object.keys(rest).length) setLocalModelSettings(userSettingsFile(home), rest)
      if (maxPixels !== undefined) {
        if (maxPixels !== null && typeof maxPixels !== 'number') throw new Error('maxPixels must be a number or null')
        setVisionMaxPixels(userSettingsFile(home), maxPixels as number | null)
      }
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    for (const l of live.values()) if (!l.busy) l.session = undefined
    return c.json(localModelsState())
  })

  /** BL-054b: Settings → vision relay — the model that describes images for text-only models (null = off) */
  app.put('/api/vision/relay', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<VisionRelayBody>
    if (b.model !== null && typeof b.model !== 'string') return c.json({ error: 'model must be a string or null' }, 400)
    if (typeof b.model === 'string') {
      const m = cleanRelayModel(b.model)
      if (!m) return c.json({ error: 'model must be "provider/model" or a model id' }, 400)
      const slash = m.indexOf('/')
      if (slash > 0) {
        const prefix = m.slice(0, slash)
        if (!isProviderId(prefix)) return c.json({ error: `unknown provider ${prefix}` }, 400)
        if (prefix.startsWith('conn:') && !resolveConnection(prefix.slice(5))) return c.json({ error: `no saved connection "${prefix.slice(5)}"` }, 400)
      }
    }
    let saved: string | undefined
    try {
      saved = setVisionRelay(userSettingsFile(home), b.model ?? null)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    for (const l of live.values()) if (!l.busy) l.session = undefined
    return c.json({ model: saved ?? null })
  })

  /** BL-051: Settings → Sub-agents — pin a model for a role in ~/.ode/settings.json (null = role default) */
  app.put('/api/roles/:name/model', async (c) => {
    const name = c.req.param('name')
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) return c.json({ error: 'invalid role name' }, 400)
    const b = (await c.req.json().catch(() => ({}))) as Partial<RoleModelBody>
    if (b.model !== null && typeof b.model !== 'string') return c.json({ error: 'model must be a string or null' }, 400)
    if (typeof b.model === 'string') {
      const m = cleanRoleModel(b.model)
      if (!m) return c.json({ error: 'model must be "provider/model", a model id or "inherit"' }, 400)
      const slash = m.indexOf('/')
      if (m !== FOLLOW_MAIN && slash > 0) {
        const prefix = m.slice(0, slash)
        if (!isProviderId(prefix)) return c.json({ error: `unknown provider ${prefix}` }, 400)
        if (prefix.startsWith('conn:') && !resolveConnection(prefix.slice(5))) return c.json({ error: `no saved connection "${prefix.slice(5)}"` }, 400)
      }
    }
    let models: Record<string, string>
    try {
      models = setRoleModel(userSettingsFile(home), name, b.model ?? null)
    } catch (e: any) {
      return c.json({ error: e.message }, 400)
    }
    // idle sessions pick the new choice up on their next turn; busy ones after it
    for (const l of live.values()) if (!l.busy) l.session = undefined
    return c.json({ role: name, model: models[name] ?? null, agentModels: models })
  })

  /** BL-080: installed plugins and what a workspace loads (read-only; manage with `agent plugin …`) */
  app.get('/api/plugins', (c) => {
    const cwdQ = c.req.query('cwd')
    if (cwdQ !== undefined && !path.isAbsolute(cwdQ)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const installed = listPlugins(home, { env }).map(pluginSummary)
    const res: PluginsResponse = { installed }
    if (cwdQ) {
      const r = pluginsFor(path.resolve(cwdQ))
      res.loaded = r.plugins.map((p) => p.name)
      res.skipped = r.skipped
    }
    return c.json(res)
  })
}
