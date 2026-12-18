import { defaultProviderOf } from './model-default'
import { workRestart } from './work-restart'
import { wireAutoContinue } from './auto-continue-wiring'
import { settingsForView, settingsProblem } from './settings-problem'
import { loadQueue, saveQueue } from './queue-store'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  sharedLspPool,
  type LspPool,
  NO_REMEMBER,
  SPEND_LIMIT_CODE,
  normalizeLocale,
  resolveReplyLanguage,
  spendLedgerPath,
  spendLimitApplies,
  spendLimitStatus,
  spendLimitText,
  detectSandbox,
  resolveSandbox,
  execApprovalFor,
  type SandboxSupport,
  auditLogPath, autoPruneSnapshots,
  API_KEY_ENV,
  persistHelpers,
  loadHelperSnapshot,
  createModel,
  type McpServerConfig,
  type McpCheckResult,
  connectionIdOf,
  enterpriseSandboxSettings,
  type EnterprisePolicy,
  type EnterpriseRuntime,
  BUILTIN_BASE_URL_ENV,
  type ConnectionKeys,
  builtinConnectionEnv,
  connectionProviderId,
  connectionResolver,
  defaultModelFor,
  isConnectionProvider,
  isProviderId,
  listConnections,
  presetById,
  modelResolver,
  cleanRelayModel,
  createSession, sessionStepLimit, sessionTaskLimits, sessionAutoBackground,
  DEFAULT_MODELS,
  codingModelOf,
  modelAcceptsImages,
  usageCostUSD,
  recordUsage,
  usageLogPath,
  defaultSkillDirs,
  loadSettings,
  autoDiagnosticsOn,
  autoDiagnosticsLevel,
  loadSkills,
  listPlugins,
  resolvePlugins,
  pluginSkills,
  pluginMcpServers,
  McpManager,
  openSessionStore,
  PERMISSION_MODES,
  PROVIDERS,
  thinkingLevels,
  modelThinkingOverrides,
  type AgentEvent,
  type ModelOptions,
  type PermissionMode,
  type PermissionRules,
  type ProviderId,
  type Session,
  type SessionMeta,
  type SessionStore,
  type ThinkingLevel,
  createWorktree,
  parseHelperContinue,
  chatLearning,
  RulesFollower,
  type RulesSyncResult,
  interruptedRun,
} from '@ode/core'
import { Hono } from 'hono'
import { connectionRoutes } from './connections-routes'
import { fullAccessGate, riskRoutes } from './risk-routes'
import { LiveSession, trimIdleBuffer } from './live-session'
import { sessionRoutes } from './session-routes'
import { approvalsRoutes } from './approvals-routes'
import { gitRoutes } from './git-routes'
import { splitRoutes, splitRerunner, type SplitRerunOptions } from './split-routes'
import { splitCheckRoutes } from './split-checks'
import { splitRetryRoutes } from './split-retries'
import { retryScopes } from './split-retry-child'
import { memoryRoutes } from './memory-routes'
import { pluginRoutes } from './plugin-routes'
import { skillRoutes, type SkillRouteOptions } from './skill-routes'
import { codeIndexRoutes } from './code-index-routes'
import { bodyGuard } from './body-guard'
import { permissionRoutes } from './permission-routes'
import { filesRoutes } from './files-routes'
import { settingsRoutes } from './settings-routes'
import { workspaceRoutes } from './workspace-routes'
import { allowProjectWork, sessionBodyRoutes } from './session-body-routes'
import { startRoutes } from './start-routes'
import { turnBudgetRoutes, turnGate } from './turn-budget-gate'
import { beginTurnControl, turnControlRoutes } from './turn-control'
import { workBackgroundRoutes } from './work-background'
import { livePreviewRoutes } from './live-preview-routes'
import { pinVisualDestination } from './visual-destination'
import { createLocalReach } from './local-reach'
import { enterpriseRoutes } from './enterprise-routes'
import { refineProxyRoutes } from './refine-proxy-routes'
import { selfImproveRoutes, type SelfImproveDeps } from './selfimprove-routes'
import { mcpCatalogRoutes } from './mcp-catalog-routes'
import { autoArchiveRoutes } from './auto-archive-routes'; import { presetRoutes, presetSessionOpts } from './preset-routes'; import { sessionReviewOpts } from './session-auto-review'
import { createLiveSessionEvictor, dedupeEnsureSession, sessionUsageTotals } from './live-session-runtime'
import { builtinProviderModels, coldContextUsage, corsOriginFor, createWorkspaceMcp, isValidModelThinking, modelLevelsFor, resolveBuiltinBackings } from './session-helpers'
import { cors } from 'hono/cors'
import type {
  ActivityEvent,
  AttentionKind,
  ConfigResponse,
  CreateSessionBody,
  QueueItem,
  SendBody,
  AttachedImage,
  ServerEvent,
  SessionDetail,
  ProviderInfo,
} from './protocol'
import { doneSummary, questionWaitingText, resumedNote, waitingText } from './waiting-text'
export { resumedNote, waitingText }

export const VERSION = '0.3.0'

export interface AppOptions extends SplitRerunOptions, SkillRouteOptions {
  /**
   * Enterprise / intranet mode applied by the host (core `applyEnterprisePolicy`): model traffic is masked through
   * `wrapModel`, the egress guard learns the configured model endpoints, and new chats get the stricter defaults
   */
  enterprise?: EnterpriseRuntime
  /** re-apply a policy saved on the settings page in this process (absent: the page says a restart is needed) */
  enterpriseApply?: (policy: EnterprisePolicy) => EnterpriseRuntime
  /** language-server pool shared by sessions and the Language servers page (default: the process-wide pool) */
  lspPool?: LspPool
  /** bearer token; every request without it gets 401 */
  token: string
  /** SQLite database file (default ~/.ode/sessions.db, or <sessionsDir>/sessions.db) */
  dbPath?: string
  /** legacy JSONL session dir imported on start (default ~/.ode/sessions) */
  sessionsDir?: string
  store?: SessionStore
  /** MCP connect timeout per server */
  mcpConnectTimeoutMs?: number
  env?: NodeJS.ProcessEnv
  /** JSONL ledger of paid model calls (default ~/.ode/logs/usage.jsonl under `home`; false = off) */
  usageLog?: string | false
  /** home dir for settings/skills (default os.homedir()) */
  home?: string
  skillDirs?: string[]
  /** override model creation (tests) */
  createModel?: (o: ModelOptions) => ReturnType<typeof createModel>
  /** extra model options (e.g. a test fetch) */
  modelOptions?: Partial<ModelOptions>
  /** allowed Host header values; set by startServer to 127.0.0.1:<port> / localhost:<port> */
  allowedHosts?: () => string[]
  heartbeatMs?: number
  /** a side-chat answer is stopped after this long (default 180 s) */
  sideChatTimeoutMs?: number
  /** start the local masking proxy at boot when the user switched it on (default true; `ode run` passes false) */
  proxyAutostart?: boolean
  /** tests: replaces the worktree evaluator of ode optimize / harness evolution */
  selfImproveEvaluator?: SelfImproveDeps['evaluator']
  /**
   * how often open chats look for permission rules changed in their settings files outside the Permissions
   * panel (default 1500 ms; 0 = no timer — every permission check, rules request and new turn still looks first)
   */
  rulesWatchMs?: number
  /** tests only: how a catalog server is tested (default starts it once) */
  mcpCheckServer?: (name: string, config: McpServerConfig, env: NodeJS.ProcessEnv) => Promise<McpCheckResult>
  /** how long tool-by-tool helper updates wait before they are saved (default 800 ms; starts/ends save at once) */
  helperSaveDelayMs?: number
  /** how long an idle session waits after its helpers ended before it continues on its own (default 1.5 s) */
  helperContinueDelayMs?: number
  /** TTL (ms) before idle non-busy LiveSessions with 0 subscribers are evicted from memory (default 15 min; 0 = off) */
  idleSessionTtlMs?: number
  /** clock (tests) */
  now?: () => number
  /** the client's interface language at start (the app updates it with PUT /api/reply-language) */
  uiLocale?: string
  /**
   * connection keys held in memory (the desktop main process fills this from the OS keychain).
   * Never written to disk or returned by any route; a stored key for a DeepSeek/OpenAI/Anthropic
   * connection makes that built-in provider available.
   */
  connectionKeys?: ConnectionKeys
  /** provider new chats use when they don't name one (only when available; default: DeepSeek, Anthropic, OpenAI, mock); a getter = read on every use */
  defaultProvider?: ProviderId | (() => ProviderId | undefined)
}

export function generateToken() {
  return randomBytes(32).toString('base64url')
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}


export function createApp(o: AppOptions) {
  const env = o.env ?? process.env
  const home = o.home ?? os.homedir()
  const lspPool = o.lspPool ?? sharedLspPool()
  const opened = o.store
    ? undefined
    : openSessionStore({
        home,
        file: o.dbPath ?? (o.sessionsDir ? path.join(o.sessionsDir, 'sessions.db') : undefined),
        legacyDir: o.sessionsDir,
      })
  const store: SessionStore = o.store ?? opened!.store
  const migration = opened?.migration
  if (opened) setTimeout(() => autoPruneSnapshots(store.checkpoints), 5000).unref() // rewind snapshots under their caps (records only)
  /** one MCP manager per workspace, shared by its sessions */
  const mcp = new Map<string, McpManager>()
  /** installed + enabled plugins for a workspace (workspace `enabledPlugins` overrides the global switch) */
  const pluginsFor = (cwd: string, only?: string[]) => resolvePlugins({ home, enabledPlugins: loadSettings(cwd, home).enabledPlugins, env, ...(only ? { only } : {}) })
  function mcpFor(cwd: string): McpManager {
    let m = mcp.get(cwd)
    if (!m) {
      m = createWorkspaceMcp(cwd, home, env, connectionKeys, pluginsFor(cwd).plugins, o.mcpConnectTimeoutMs ?? 15_000)
      mcp.set(cwd, m)
    }
    return m
  }
  /** `only`: a session's plugin pick, so the Skills panel shows what that session loads */
  const skillsFor = (cwd: string, only?: string[]) => {
    const base = loadSkills(o.skillDirs ?? defaultSkillDirs(cwd, home))
    const names = new Set(base.map((s) => s.name))
    return [...base, ...pluginSkills(pluginsFor(cwd, only).plugins).filter((s) => !names.has(s.name))]
  }
  /** a `plugins` body field → the deduped pick, null (= every enabled plugin), or an error message */
  const pickPlugins = (v: unknown, allowNull: boolean): { picked?: string[] | null; error?: string } => {
    if (v === null && allowNull) return { picked: null }
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { error: allowNull ? 'plugins must be a list of plugin names or null' : 'plugins must be a list of plugin names' }
    const known = new Set(listPlugins(home, { env }).map((p) => p.name))
    const unknown = v.filter((x) => !known.has(x))
    if (unknown.length) return { error: `not installed: ${unknown.join(', ')}` }
    return { picked: [...new Set(v as string[])] }
  }
  let enterprise = o.enterprise
  const rawMakeModel = o.createModel ?? createModel
  /** every model this server builds goes through the enterprise masking when it is on */
  const makeModel: typeof rawMakeModel = (mo) => {
    const r = rawMakeModel(mo)
    if (!enterprise) return r
    const baseURL = mo.baseURL ?? (isConnectionProvider(mo.provider) ? mo.resolveConnection?.(connectionIdOf(mo.provider))?.baseURL : undefined)
    return { ...r, model: enterprise.wrapModel(r.model, baseURL) }
  }
  const live = new Map<string, LiveSession>()
  /** filled by permissionRoutes; ensureSession / followRules call these at request time */
  let applyRuleChange: import('./permission-routes').ApplyRuleChange
  let ruleFiles: import('./permission-routes').RuleFilesFn
  /** the interface language the app reported (replyLanguage "auto" follows it) */
  let uiLocale = normalizeLocale(o.uiLocale)
  const replyFor = (cwd: string) => resolveReplyLanguage(loadSettings(cwd, home).replyLanguage, uiLocale)

  /** cross-session activity for notifications */
  const activityListeners = new Set<(a: ActivityEvent) => void>()
  function announce(l: LiveSession, a: Record<string, unknown> & { kind: ActivityEvent['kind'] }) {
    if (!activityListeners.size) return
    const meta = store.get(l.id)?.meta
    if (meta?.parentId) return
    const ev = { sessionId: l.id, ...(meta?.title ? { title: meta.title } : {}), cwd: l.cwd, at: new Date().toISOString(), ...a } as ActivityEvent
    for (const f of activityListeners) f(ev)
  }
  function watch(l: LiveSession): LiveSession {
    // the helper list outlives the app (as a record; helpers do not run again)
    l.helperSaves = persistHelpers(l.helpers, { home, sessionId: () => l.id, ...(o.helperSaveDelayMs !== undefined ? { delayMs: o.helperSaveDelayMs } : {}) })
    l.observer = (e) => {
      restart.observe(l, e)
      switch (e.type) {
        case 'turn.start':
          l.waiting.clear()
          l.turnStartedAt = Date.now()
          l.lastAnswer = l.lastError = ''
          return announce(l, { kind: 'turn.start' })
        case 'permission.request':
          l.waiting.set(e.requestId, 'approval')
          return announce(l, { kind: 'waiting', attention: 'approval', requestId: e.requestId, text: waitingText(e.name, e.input), ...(e.agent ? { agent: e.agent.role } : {}) })
        case 'question.request': {
          l.waiting.set(e.requestId, 'question')
          return announce(l, { kind: 'waiting', attention: 'question', requestId: e.requestId, text: questionWaitingText(e.questions) })
        }
        case 'permission.result':
        case 'question.result':
          if (!l.waiting.delete(e.requestId)) return
          return announce(l, { kind: 'resumed', requestId: e.requestId, ...resumedNote(e as Parameters<typeof resumedNote>[0]) })
        case 'message.done':
          if (!(e as { agent?: unknown }).agent && e.text.trim()) l.lastAnswer = e.text
          return
        case 'error':
          l.lastError = e.message
          return
        case 'loop.detected':
          if (e.action === 'stopped') l.lastError = `the agent repeated the same ${e.tool} call ${e.count} times`
          return
        case 'done': {
          if (l.activity !== 'turn' || (e as { agent?: unknown }).agent) return
          l.waiting.clear()
          const summary = doneSummary(l.lastAnswer) // keys masked before markdown is stripped
          return announce(l, {
            kind: 'turn.done',
            reason: e.reason,
            durationMs: l.turnStartedAt ? Date.now() - l.turnStartedAt : 0,
            ...(summary ? { summary } : {}),
            ...(l.lastError ? { error: l.lastError.slice(0, 300) } : {}),
          })
        }
      }
    }
    // a background helper's own events (approvals, tool calls, usage) go out on the session stream
    l.helpers.onEvent((e) => {
      if (e.type === 'usage') {
        const costUSD = usageCost(l, e)
        logUsage(l, e, costUSD)
        l.spend.inputTokens += e.inputTokens ?? 0
        l.spend.outputTokens += e.outputTokens ?? 0
        if (costUSD !== undefined) {
          l.spend.costUSD = (l.spend.costUSD ?? 0) + costUSD
          if (e.agent) l.agentCost.set(e.agent.id, (l.agentCost.get(e.agent.id) ?? 0) + costUSD)
          return l.emit(e, { costUSD }, false)
        }
        return l.emit(e, {}, false)
      }
      if (e.type === 'subagent.done' && l.agentCost.has(e.agentId)) {
        store.updateMeta(e.agentId, { agentCostUSD: l.agentCost.get(e.agentId) })
        l.agentCost.delete(e.agentId)
      }
      l.emit(e, {}, e.type === 'permission.request' || e.type === 'permission.result' || e.type === 'subagent.start' || e.type === 'subagent.done')
    })
    // finished helpers and background jobs are folded in by a short automatic turn while the chat is idle
    l.autoContinue = wireAutoContinue(l, { home, live, helpersAutoContinue, spendBlocked: (x) => !!spendGate(x)?.blocked, runTurn, ...(o.helperContinueDelayMs !== undefined ? { delayMs: o.helperContinueDelayMs } : {}) })
    return l
  }
  /** helpers.autoContinue in ~/.ode/settings.json (default off) */
  function helpersAutoContinue(): boolean {
    try {
      return loadSettings(home, home).helpers?.autoContinue ?? false
    } catch {
      return false
    }
  }
  const attentionOf = (l?: LiveSession): AttentionKind | undefined => (l?.busy ? [...l.waiting.values()][0] : undefined)

  const connectionKeys: ConnectionKeys = o.connectionKeys ?? new Map()
  /** env for model calls: the process env plus keys stored for built-in providers (env wins) */
  const modelEnv = (): NodeJS.ProcessEnv => {
    const extra = builtinConnectionEnv(home, connectionKeys, env)
    return Object.keys(extra).length ? { ...env, ...extra } : env
  }
  /** `conn:<id>` lookups (with the key, server-side only) */
  const resolveConnection = connectionResolver(home, connectionKeys, env)
  const reach = createLocalReach() // keyless model servers that are not running stay out of the pickers
  /** the egress guard's `allowModelHosts`: every saved connection's endpoint plus built-in base URL overrides */
  const syncModelUrls = () => {
    if (!enterprise) return
    try {
      enterprise.setModelUrls([...listConnections(home).map((x) => resolveConnection(x.id)?.baseURL), ...Object.values(BUILTIN_BASE_URL_ENV).map((k) => modelEnv()[k])])
    } catch {}
  }
  syncModelUrls()
  const warmReach = () => reach.warm(listConnections(home).flatMap((x) => resolveConnection(x.id) ?? []))
  const available = (p: ProviderId) => {
    if (isConnectionProvider(p)) {
      const c = resolveConnection(p.slice(5))
      return !!c && c.enabled && c.keySource !== 'missing' && c.models.length > 0
    }
    return p === 'mock' ? !!env.ODE_MOCK_SCRIPT && env.ODE_AGENT_NO_MOCK !== '1' : !!modelEnv()[API_KEY_ENV[p]]
  }
  const overrides = (m: Record<string, ThinkingLevel[]>) => (Object.keys(m).length ? { modelThinking: m } : {})
  const config = (): ConfigResponse => {
    const conns = listConnections(home)
    const { byBuiltin, usedIds } = resolveBuiltinBackings(conns, connectionKeys, env)
    // packaged desktop builds never list the scripted Mock provider (ODE_AGENT_NO_MOCK, set by the desktop main)
    const providers: ProviderInfo[] = PROVIDERS.filter((id) => id !== 'mock' || env.ODE_AGENT_NO_MOCK !== '1').map((id) => {
      // a saved DeepSeek/OpenAI/Anthropic connection lends its name and enabled models to the built-in provider
      const backing = id === 'mock' ? undefined : byBuiltin.get(id)
      const models = builtinProviderModels(id, backing)
      return {
        id,
        models,
        defaultModel: models.includes(DEFAULT_MODELS[id]) ? DEFAULT_MODELS[id] : models[0]!,
        ...(codingModelOf(id, models) ? { codingModel: codingModelOf(id, models) } : {}),
        thinking: thinkingLevels(id, backing),
        ...overrides(modelThinkingOverrides(id, models, backing)),
        available: available(id),
        keyEnv: id === 'mock' ? undefined : API_KEY_ENV[id],
        ...(backing ? { label: backing.name, connection: { id: backing.id, preset: backing.preset, protocol: backing.protocol, ...(presetById(backing.preset)?.tint ? { tint: presetById(backing.preset)!.tint } : {}) } } : {}),
      }
    })
    for (const c of conns) {
      const preset = presetById(c.preset)
      if (preset?.builtin && (!c.enabled || usedIds.has(c.id))) continue
      const id = connectionProviderId(c.id)
      const r = resolveConnection(c.id)!
      providers.push({
        id,
        label: c.name,
        models: r.models,
        defaultModel: r.models[0] ?? '',
        ...(codingModelOf(id, r.models) ? { codingModel: codingModelOf(id, r.models) } : {}),
        thinking: thinkingLevels(id, c),
        ...overrides(modelThinkingOverrides(id, r.models, c)),
        available: available(id),
        ...reach.flag(r),
        ...(c.keyEnv ? { keyEnv: c.keyEnv } : {}),
        connection: { id: c.id, preset: c.preset, protocol: c.protocol, ...(preset?.tint ? { tint: preset.tint } : {}), enabled: c.enabled, keySource: r.keySource },
      })
    }
    return { version: VERSION, teamTurns: true, dynamicTeamTurns: true, developTeamTurns: true, workTeamTurns: true, workHistory: true, workLibrary: true, workPreview: true, livePreview: true, visualChecks: true, visualRuntime: true, workLessons: true, workBaselines: true, workRetry: true, workResearch: true, workLong: true, workModes: true, planFirstTurns: true, home, providers, modes: PERMISSION_MODES, defaultProvider: defaultProviderOf(providers, !!env.ODE_MOCK_SCRIPT, typeof o.defaultProvider === 'function' ? o.defaultProvider() : o.defaultProvider), ...(opened?.setAside ? { sessionsSetAside: opened.setAside } : {}) }
  }

  /** the name people know a provider by (saved connection name, else none: clients name built-ins) */
  function providerLabelFor(provider: string): string | undefined {
    const conns = listConnections(home)
    if (provider.startsWith('conn:')) return conns.find((c) => c.id === provider.slice(5))?.name
    return resolveBuiltinBackings(conns, connectionKeys, env).byBuiltin.get(provider as 'deepseek' | 'openai' | 'anthropic')?.name
  }
  const contextFor = (l: LiveSession, s = store.get(l.id)) =>
    l.session ? l.session.contextUsage() : coldContextUsage({ home, cwd: l.cwd, provider: l.provider, model: l.model, messages: s?.messages ?? [], compactions: s?.meta.compactions, vision: visionFor(l), resolveConnection })
  function settingsEvent(l: LiveSession): ServerEvent {
    const label = providerLabelFor(l.provider)
    // memory / lessons as they are for this chat now (so an open phone sheet or the desktop chip follows)
    const learn = learnNow(l)
    return { type: 'session.updated', mode: l.mode, model: `${l.provider}/${l.model}`, ...(label ? { providerLabel: label } : {}), ...(l.thinking ? { thinking: l.thinking } : {}), ...learn, ...(l.session?.learningPending ? { learningPending: true as const } : {}), context: contextFor(l) }
  }
  /** is memory / are lessons on for this chat right now (built session first, else its switches + settings) */
  function learnNow(l: LiveSession): { memory: boolean; experience: boolean } {
    try {
      return { memory: l.session ? l.session.memory : (l.memory ?? memoryEnabled()), experience: learningFor(l).experience ?? false }
    } catch {
      return { memory: l.session ? l.session.memory : (l.memory ?? true), experience: l.session ? l.session.experience : false }
    }
  }

  function splitModelId(id: string): { provider: ProviderId; model: string } {
    const i = id.indexOf('/')
    const p = id.slice(0, i)
    // a removed connection keeps its id, so the session explains what is missing instead of silently switching
    return isProviderId(p) ? { provider: p, model: id.slice(i + 1) } : { provider: 'deepseek', model: DEFAULT_MODELS.deepseek }
  }

  /** saved connections + per-model overrides offer the thinking levels of that model */
  const levelsFor = (p: ProviderId, model?: string): ThinkingLevel[] => modelLevelsFor({ home, provider: p, model, resolveConnection })
  const validThinking = (p: ProviderId, t: unknown, model?: string): t is ThinkingLevel => isValidModelThinking({ home, provider: p, model, resolveConnection }, t)
  const evictor = createLiveSessionEvictor(live, { ttlMs: o.idleSessionTtlMs, now: o.now })

  /** Get the live wrapper for a stored session (loading it after a restart). */
  function getLive(id: string): LiveSession | undefined {
    const l = live.get(id)
    if (l) return (evictor.touch(l), l)
    const s = store.get(id)
    if (!s) return undefined
    const { provider, model } = splitModelId(s.meta.model)
    const mode = (PERMISSION_MODES as string[]).includes(s.meta.mode ?? '') ? (s.meta.mode as PermissionMode) : 'default'
    const nl = watch(new LiveSession(id, provider, model, mode, s.meta.cwd))
    nl.thinking = validThinking(provider, s.meta.thinking, model) ? (s.meta.thinking as ThinkingLevel) : undefined
    nl.worktree = s.meta.worktree
    if (Array.isArray(s.meta.plugins)) nl.plugins = s.meta.plugins
    if (typeof s.meta.memory === 'boolean') nl.memory = s.meta.memory
    if (typeof s.meta.experience === 'boolean') nl.experience = s.meta.experience
    // helpers from an earlier run (ended ones as they were; running ones as cut off)
    nl.helpers.restore(loadHelperSnapshot(home, id))
    nl.queue = loadQueue(home, id) // queued messages survive a quit / crash
    evictor.touch(nl)
    live.set(id, nl)
    return nl
  }

  // probe bubblewrap / sandbox-exec once per server
  let sandboxProbe: SandboxSupport | undefined
  const sandboxSupport = () => (sandboxProbe ??= detectSandbox({ env }))

  /** the MCP manager each chat's tools came from: once it is closed (Restart / MCP settings changed), or a server that had not connected connects (seen: its version), the chat rebuilds */
  const sessionMcp = new WeakMap<LiveSession, { m: McpManager; seen: number }>()
  /** Build (or rebuild) the core session; throws on a missing API key. */
  async function ensureSession(l: LiveSession): Promise<Session> {
    if (l.session && !((l.stepLimitStale || l.roleModelsStale || sessionMcp.get(l)?.m.closed || (!l.controller && ((await sessionMcp.get(l)?.m.retryFailed()) ?? -1) > (sessionMcp.get(l)?.seen ?? 0))) && !l.controller)) return l.session
    return dedupeEnsureSession(l, async () => {
    l.stepLimitStale = false
    l.roleModelsStale = false
    l.session = undefined
    const retry = retryScopes.get(l)
    const settings = loadSettings(retry?.cwd ?? l.cwd, home)
    const manager = mcpFor(retry?.cwd ?? l.cwd)
    await manager.start()
    sessionMcp.set(l, { m: manager, seen: manager.version })
    const modelOpts: ModelOptions = {
      ...o.modelOptions,
      provider: l.provider,
      model: l.model,
      thinking: l.thinking,
      env: modelEnv(),
      resolveConnection,
      mockScript: l.provider === 'mock' ? (o.modelOptions?.mockScript ?? env.ODE_MOCK_SCRIPT) : undefined,
      mockChunkDelayMs: o.modelOptions?.mockChunkDelayMs ?? (env.ODE_MOCK_DELAY_MS ? Number(env.ODE_MOCK_DELAY_MS) : undefined),
    }
    const m = makeModel(modelOpts)
    restart.bind(l, modelOpts, settings)
    l.session = createSession({
      model: m.model,
      onTeamControl: (event) => l.emit(event),
      modelId: m.id,
      cwd: l.cwd,
      ...(l.worktree ? { worktree: l.worktree } : {}),
      mode: l.mode, fullAccessGate: fullAccessGate(home), // Full access only while its risk switch is on
      rules: settings.permissions,
      store,
      sessionId: l.id,
      skillDirs: o.skillDirs,
      home,
      ...sessionStepLimit(settings), ...sessionTaskLimits(settings.subagentParallel), autoBackground: sessionAutoBackground({}, settings.longCommands),
      ...presetSessionOpts(l, store), // the chat's preset (instructions, tool groups off)
      extraTools: [
        ...manager.tools({
          exclude: (() => {
            // servers of plugins this chat did not pick
            const ex = new Set<string>()
            if (l.plugins) for (const k of Object.keys(pluginMcpServers(pluginsFor(retry?.cwd ?? l.cwd).plugins.filter((p) => !l.plugins!.includes(p.name))))) ex.add(k)
            return ex.size ? ex : undefined
          })(),
        }),
      ],
      ...sessionReviewOpts({ home, resolveReviewModel: modelResolver({ ...modelOpts, thinking: 'off' }, makeModel) }),
      compaction: settings.compaction,
      stream: settings.stream,
      loopGuard: settings.loopGuard,
      vision: settings.vision,
      pinVisualDestination: id => {
        const valid = pinVisualDestination(id, home)
        return () => valid() && !spendNow().blocked
      },
      ...(settings.localModels ? { localModels: settings.localModels } : {}),
      jobs: l.jobs,
      helpers: l.helpers,
      // an unset mode means workspace-write (network off) where the sandbox works
      // a saved mode that can't start here, or a system with no OS sandbox (Windows): commands run without one, and each asks first
      ...((r) => ({ sandbox: r.policy, ...((why) => (why ? { execApproval: why } : {}))(execApprovalFor(r)) }))(resolveSandbox(enterprise ? enterpriseSandboxSettings(settings.sandbox, enterprise.policy) : settings.sandbox, undefined, { home, support: sandboxSupport(), env })),
      ...(enterprise?.sessionDefaults().outboundGate ? { outboundGate: true } : {}), // enterprise mode: anything that leaves the computer asks first
      sandboxSupport: sandboxSupport(),
      hooks: settings.hooks,
      disableAllHooks: settings.disableAllHooks,
      hookLog: hookLogFile,
      permissionAudit: { file: auditFile },
      plugins: pluginsFor(retry?.cwd ?? l.cwd, l.plugins).plugins,
      resolveModel: modelResolver(modelOpts, makeModel),
      roleModels: settings.agentModels,
      // Remember tool + saved memories in the prompt (per-session switch, else the setting; on by default)
      memory: l.memory ?? settings.memory?.enabled ?? true,
      // experience store follows memory; experience.enabled=false turns only it off
      // a chat's own lessons switch beats the setting
      experience: l.experience ?? settings.experience?.enabled ?? true,
      // lessons that keep coinciding with chats that end badly are retired (experience.autoRetire, default on)
      experienceAutoRetire: () => loadSettings(l.cwd, home).experience?.autoRetire ?? true,
      // suggest memories from what the user says (memory.autoLearn, default on)
      memoryAutoLearn: settings.memory?.autoLearn ?? true,
      // PastChats searches and reads earlier chats (memory.pastChats, default on)
      pastChats: settings.memory?.pastChats ?? true,
      canReadWorkHistory: () => allowProjectWork(l, store, home),
      canReadWorkLessons: () => allowProjectWork(l, store, home, undefined, true),
      ...(autoDiagnosticsOn(settings, env) ? { autoDiagnostics: true, autoDiagnosticsLevel: autoDiagnosticsLevel(settings, env) } : {}),
      lsp: lspPool,
      ...((rl) => (rl ? { replyLanguage: rl } : {}))(resolveReplyLanguage(settings.replyLanguage, uiLocale)),
      // "always allow" kept in a settings file; it shows (and can be removed) in the Permissions panel
      saveRule: (rule, scope) => {
        const r = applyRuleChange(l, undefined, { list: 'allow', source: scope, rule })
        if ('error' in r) throw new Error(r.error)
      },
      ...retry?.options,
    })
    followRules(l, settings.permissions, retry?.cwd)
    return l.session
    })
  }

  /** the settings files permission rules are read from, user → project → project local */
  const ruleFilePaths = (cwd: string) => ruleFiles(cwd).map((f) => f.path)

  /**
   * the chat's engine follows its settings files from now on: an edit made by hand (or by git, or another
   * app) applies from the next permission check, keeping the chat's own "Allow always" rules; a broken file keeps
   * the rules in force. Open views hear about it through a `permissions.rules` event.
   */
  function followRules(l: LiveSession, base: PermissionRules | undefined, cwd = l.cwd) {
    const engine = l.session!.permissions
    const follower = new RulesFollower({
      engine,
      files: () => ruleFilePaths(cwd),
      load: () => loadSettings(cwd, home).permissions,
      base: base ?? {},
      onChange: (r) => l.emit(rulesEvent(l, r), {}, false),
    })
    l.rulesFollower = follower
    engine.beforeCheck = () => void follower.check()
  }

  function rulesEvent(l: LiveSession, r: RulesSyncResult): ServerEvent {
    const sourceOf = (file: string) => ruleFiles(l.cwd).find((f) => f.path === file)?.source
    const files = (r.files ?? []).map((f) => ({ path: f, source: sourceOf(f) })).filter((f): f is { path: string; source: 'user' | 'project' | 'local' } => !!f.source)
    return {
      type: 'permissions.rules',
      changed: r.changed,
      files,
      added: r.added ?? [],
      removed: r.removed ?? [],
      ...(r.error ? { error: { ...r.error, ...(sourceOf(r.error.file) ? { source: sourceOf(r.error.file) } : {}) } } : {}),
    }
  }

  /** check active/subscribed sessions' rule files and sweep expired idle non-busy sessions */
  function syncAllRules() {
    for (const x of live.values()) if (x.busy || x.listeners.size > 0) x.rulesFollower?.check()
    evictor.sweep()
  }

  const MAX_PENDING = 20
  const MAX_TEXT = 100_000
  /** steers (owned by the core session) first, then queued turns */
  const pendingItems = (l: LiveSession): QueueItem[] => [
    ...(l.session?.pendingSteers() ?? []).map((x) => ({ ...x, kind: 'steer' as const })),
    ...l.queue.map((x) => ({ ...x })),
  ]
  const emitQueue = (l: LiveSession) => (saveQueue(home, l.id, pendingItems(l)), l.emit({ type: 'queue.updated', items: pendingItems(l) }))
  const steerable = (l: LiveSession) => l.busy && l.activity === 'turn' && !!l.session?.acceptsSteer

  /** ledgers the daily limit counts (this server's usage log + the ODE_SPEND_LEDGER mirror) */
  const spendFiles = () => {
    const m = spendLedgerPath()
    const files = usageFile ? [path.resolve(usageFile)] : []
    if (m && !files.includes(m)) files.push(m)
    return files
  }
  const spendNow = () => spendLimitStatus({ files: spendFiles(), limit: loadSettings(home, home).spendLimit })
  /** today's spend against the limit, when it applies to this session's provider */
  const spendGate = (l: LiveSession) => (spendLimitApplies(l.provider, env) ? spendNow() : undefined)
  /** a 402 for a request that would start paid work while hard stop holds (else undefined) */
  const spendRefusal = (c: { json: (b: unknown, s: 402) => Response }, l: LiveSession) => {
    const st = spendGate(l)
    if (!st?.blocked) return undefined
    return c.json({ error: spendLimitText(st, 'refused'), code: SPEND_LIMIT_CODE, spend: st }, 402)
  }

  /** after a turn or compaction: start the next queued message, unless the work was stopped or failed */
  function drainQueue(l: LiveSession) {
    if (l.busy || !l.queue.length || !l.session) return
    // hard stop holds: queued messages wait (the user can send them after the reset or a higher limit)
    const st = spendGate(l)
    if (st?.blocked) return l.emit({ type: 'spend.limit', action: 'refused', status: st })
    const next = l.queue.shift()!
    emitQueue(l)
    void runTurn(l, next.text, undefined, next.images ?? [], next.remember !== false, undefined, undefined, true)
  }

  const hookLogFile = path.join(home, '.ode', 'logs', 'hooks.jsonl')
  /** every permission decision, one JSONL line each (redacted) */
  const auditFile = auditLogPath(home)
  const usageFile = o.usageLog === undefined ? usageLogPath(home) : o.usageLog
  /** provider/model a usage event was spent on: a sub-agent may run on another model */
  function usageModel(l: LiveSession, e: Extract<AgentEvent, { type: 'usage' }>) {
    const slash = e.model?.indexOf('/') ?? -1
    if (!e.model || slash < 1) return { provider: l.provider, model: l.model }
    return { provider: e.model.slice(0, slash) as ProviderId, model: e.model.slice(slash + 1) }
  }
  function usageCost(l: LiveSession, e: Extract<AgentEvent, { type: 'usage' }>) {
    const u = usageModel(l, e)
    return usageCostUSD(u.provider, u.model, e, u.provider.startsWith('conn:') ? listConnections(home) : []) // a connection's own price table
  }
  function logUsage(l: LiveSession, e: Extract<AgentEvent, { type: 'usage' }>, costUSD?: number) {
    if (!usageFile) return
    const u = usageModel(l, e)
    recordUsage(usageFile, {
      at: new Date().toISOString(),
      source: 'server',
      pid: process.pid,
      provider: u.provider,
      model: u.model,
      cwd: l.cwd,
      sessionId: l.id,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      cacheReadTokens: e.cacheReadTokens,
      ...(e.cacheWriteTokens ? { cacheWriteTokens: e.cacheWriteTokens } : {}),
      reasoningTokens: e.reasoningTokens,
      costUSD,
      durationMs: e.durationMs,
    })
  }

  const restart = workRestart({
    home, store, live, getLive, ensureSession, modelEnv, modelOptions: o.modelOptions,
    resolveConnection, policy: () => enterprise?.policy,
    permitted: l => available(l.provider) && !spendGate(l)?.blocked && allowProjectWork(l, store, home) &&
      !pluginsFor(l.cwd).plugins.length && !o.createModel && !o.modelOptions?.fetch,
    resume: (l, workRetry, text) => runTurn(l, text, signal => l.session!.send(text,
      { team: 'work', workRetry, workAuto: true, signal }), [], true, undefined, 'work', true),
  })

  async function runTurn(l: LiveSession, text: string, start?: (signal: AbortSignal) => AsyncGenerator<AgentEvent>, images: AttachedImage[] = [], remember = true, context?: string[], team?: SendBody['team'], interactive = false, planFirst?: true, developHead?: string, workResume?: string, workRetry?: string, workResearch?: true, workLong?: true, workMode?: SendBody['workMode'], visual?: SendBody['visual']): Promise<string | undefined> {
    const s = l.session!
    // a settings file edited since the session started (replyLanguage) applies from this turn
    try {
      s.setReplyLanguage(replyFor(l.cwd))
    } catch {
      /* invalid settings JSON: keep the current language; the error shows elsewhere */
    }
    // a message from the user (not an automatic follow-up) starts the auto-continue count over
    if (!parseHelperContinue(text)) l.autoContinue?.userTurn()
    l.busy = true
    l.activity = 'turn'
    l.buffer = []
    l.controller = new AbortController()
    let reason: string | undefined
    const meta = store.get(l.id)?.meta
    const title = text.replace(/\s+/g, ' ').trim().slice(0, 80) || (images.length ? `Image: ${images[0].name ?? 'attachment'}` : '')
    if (meta && !meta.title && title) store.updateMeta(l.id, { title })
    // the user's "Don't remember this message" switch (or saying so) tags the message; goal / plan runs aren't tagged
    const notRemembered = start ? undefined : !remember ? 'switch' : NO_REMEMBER.test(text) ? 'words' : undefined
    const release = workLong && !notRemembered && !workResume && !workResearch ? restart.begin(l, l.controller.signal) : undefined
    const control = interactive && !meta?.parentId ? beginTurnControl(l, l.controller.signal) : undefined
    l.emit({ type: 'turn.start', text, index: store.get(l.id)?.messages.length, ...(control ? { controlId: control.id } : {}), ...(images.length ? { images } : {}), ...(notRemembered ? { notRemembered } : {}) })
    // a rule file edited by hand since the last look is reported before the turn's first tool call
    l.rulesFollower?.check()
    const gate = turnGate(l, { spendGate, turnCny: loadSettings(home, home).spendLimit?.turnCny, env }) // daily limit + per-turn budget
    gate.note()
    try {
      for await (const e of (start ? start(l.controller.signal) : s.send(text, { signal: l.controller.signal, ...(team ? { team } : {}), ...(developHead ? { developHead } : {}), ...(workResume ? { workResume } : {}), ...(workRetry ? { workRetry } : {}), ...(workResearch ? { workResearch } : {}), ...(workLong ? { workLong } : {}), ...(workMode ? { workMode } : {}), ...(visual ? { visual } : {}), ...(planFirst ? { planFirst } : {}), ...(images.length ? { images } : {}), ...(remember ? {} : { remember: false, dontRemember: true }), ...(context?.length ? { context } : {}) })) as AsyncGenerator<AgentEvent>) {
        await gate.hold(e) // may wait here for continue / stop
        if (control && e.type === 'step.start' && !('agent' in e && e.agent)) {
          await control.hold()
          if (l.controller.signal.aborted) continue
        }
        if (e.type === 'done') control?.close()
        if (gate.endedByLimit(e)) {
          reason = 'blocked'
          continue
        }
        if (e.type === 'usage') {
          const costUSD = usageCost(l, e)
          logUsage(l, e, costUSD)
          l.spend.inputTokens += e.inputTokens ?? 0
          l.spend.outputTokens += e.outputTokens ?? 0
          if (costUSD !== undefined) l.spend.costUSD = (l.spend.costUSD ?? 0) + costUSD
          const child = (e as { agent?: { id: string } }).agent?.id
          if (child && costUSD !== undefined) l.agentCost.set(child, (l.agentCost.get(child) ?? 0) + costUSD)
          if (costUSD !== undefined) l.emit(e, { costUSD })
          else l.emit(e)
          gate.afterUsage(e, costUSD)
        } else l.emit(e)
        if (e.type === 'subagent.done' && l.agentCost.has(e.agentId)) {
          store.updateMeta(e.agentId, { agentCostUSD: l.agentCost.get(e.agentId) })
          l.agentCost.delete(e.agentId)
        }
        if (e.type === 'steer.applied') emitQueue(l)
        // the memory / lessons switch reached the running chat (clients drop "from the agent's next step")
        if (e.type === 'learning.switched') l.emit(settingsEvent(l))
        if (e.type === 'steer.unapplied') {
          // not lost: they wait at the front of the queue for the user to send, edit or drop
          l.queue.unshift(...e.items.map((x) => ({ ...x, kind: 'queue' as const })))
          emitQueue(l)
        }
        if (e.type === 'plan.executed' || (e.type === 'goal.started' && l.mode !== s.permissions.mode)) {
          l.mode = s.permissions.mode
          l.emit(settingsEvent(l))
        }
        if (e.type === 'done') reason = e.reason
      }
    } catch (err: any) {
      l.emit({ type: 'error', message: err?.message ?? String(err) })
      l.emit({ type: 'done', reason: 'error' })
      reason = 'error'
    } finally {
      release?.()
      control?.close()
      l.busy = false
      l.activity = undefined
      l.controller = undefined
      l.buffer = trimIdleBuffer(l.buffer) // idle chats don't hold megabytes of replay
      // a switch asked for after the last step is applied as the turn ends
      if (l.learnAsked) {
        l.learnAsked = false
        l.emit(settingsEvent(l))
      }
    }
    if (reason === 'stop') {
      drainQueue(l)
      // helpers that ended during the turn but were not told to the model (no tool result came after)
      l.autoContinue?.poke()
    }
    return reason
  }

  async function runCompact(l: LiveSession, instructions?: string) {
    const s = l.session!
    l.busy = true
    l.activity = 'compact'
    l.buffer = []
    l.controller = new AbortController()
    let ok = false
    try {
      for await (const e of s.compact({ signal: l.controller.signal, instructions })) {
        if (e.type === 'usage') logUsage(l, e, usageCost(l, e))
        l.emit(e)
        if (e.type === 'context.compacted') ok = true
      }
    } catch (err: any) {
      l.emit({ type: 'context.compact_failed', reason: 'manual', message: err?.message ?? String(err) })
    } finally {
      l.busy = false
      l.activity = undefined
      l.controller = undefined
    }
    if (ok) drainQueue(l)
  }

  const app = new Hono()

  // CORS first so preflights (which carry no token) succeed; the token still guards every real request.
  app.use('*', cors({ origin: corsOriginFor, allowHeaders: ['Authorization', 'Content-Type'], allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'] }))

  app.use('*', async (c, next) => {
    if (c.req.method === 'OPTIONS') return next()
    // D guard: only answer to the loopback host names we bound.
    const hosts = o.allowedHosts?.()
    if (hosts && !hosts.includes(c.req.header('host') ?? '')) return c.json({ error: 'bad host' }, 403)
    const auth = c.req.header('authorization') ?? ''
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : (c.req.query('token') ?? '')
    if (!given || !safeEqual(given, o.token)) return c.json({ error: 'unauthorized' }, 401)
    return next()
  })

  app.use('*', bodyGuard)
  // an unexpected throw answers with a JSON error the UI can show, never a bare text page
  app.onError((e, c) => ((p) => (p ? c.json({ error: p.error, code: 'settings_invalid', hint: p.hint, file: p.file }, 409) : c.json({ error: e instanceof Error && e.message ? e.message : 'internal error' }, 500)))(settingsProblem(e, uiLocale)))

  app.get('/api/health', (c) => c.json({ ok: true, version: VERSION, busy: [...live.values()].filter((l) => l.busy).length }))

  app.get('/api/config', async (c) => (await warmReach(), c.json(config())))

  startRoutes(app, { config, warm: warmReach })


  workspaceRoutes(app, { home, live, store, mcp, mcpFor, hookLogFile, usageFile })

  mcpCatalogRoutes(app, {
    home, env, secrets: (id) => connectionKeys.get(id), ...(o.mcpCheckServer ? { checkServer: o.mcpCheckServer } : {}),
    onMcpChanged: async () => {
      // every workspace re-reads its servers; idle sessions pick up the new tool list on their next turn
      const old = [...mcp.values()]
      mcp.clear()
      await Promise.all(old.map((m) => m.close().catch(() => undefined)))
      for (const l of live.values()) if (!l.busy) l.session = undefined
    },
  })
  const { pluginSummary } = pluginRoutes(app, { home, env, live, store, skillsFor })
  skillRoutes(app, home, o, skillsFor)

  // ---- provider connections ----
  const notifyKeysChanged = () => {
    syncModelUrls()
    for (const l of live.values()) if (!l.busy) l.session = undefined
  }
  connectionRoutes(app, { home, env, keys: connectionKeys, fetch: o.modelOptions?.fetch, onChange: notifyKeysChanged, usageFile, spendNow })

  settingsRoutes(app, {
    home,
    env,
    live,
    lspPool,
    sandboxSupport,
    spendNow,
    spendFiles,
    getUiLocale: () => uiLocale,
    setUiLocale: (v) => {
      uiLocale = v
    },
    replyFor,
    pluginsFor,
    pluginSummary,
    resolveConnection,
  })

  codeIndexRoutes(app, { home, env })

  const memoryEnabled = () => loadSettings(home, home).memory?.enabled ?? true
  memoryRoutes(app, { home, live, store, memoryEnabled, helpersAutoContinue })

  filesRoutes(app, { home })

  const { dirOf, gitFail } = gitRoutes(app, { live })
  const checks = splitCheckRoutes(app, { home, getUiLocale: () => uiLocale, store, getLive, ensureSession, openSession, runTurn, spendRefusal,
    usageCost, logUsage, canSpendVision: () => !spendNow().blocked })
  splitRoutes(app, { dirOf, gitFail, withProof: checks.withProof, rerunner: splitRerunner({ inject: o.splitRerunTask, hasProvider: () => !!config().defaultProvider, openSession, runTurn }) })
  const splitRetries = splitRetryRoutes(app, { checkParent: checks.parent, home, store, getLive, ensureSession, openSession, runTurn, spendRefusal, inject: o.splitRerunTask })



  /** create a session (optionally in a new task worktree) */
  async function openSession(b: CreateSessionBody, extraMeta: Partial<SessionMeta> = {}, prepare?: (l: LiveSession) => void): Promise<{ l: LiveSession } | { error: Record<string, unknown>; status: number }> {
    const fail = (error: Record<string, unknown>, status: number) => ({ error, status })
    const failCtx = { json: (error: Record<string, unknown>, status: number) => fail(error, status) }
    if (b.cwd !== undefined && typeof b.cwd !== 'string') return fail({ error: 'cwd must be an absolute path' }, 400)
    const reqCwd = b.cwd
    if (!reqCwd || !path.isAbsolute(reqCwd)) return fail({ error: 'cwd must be an absolute path' }, 400)
    if (!fs.existsSync(reqCwd) || !fs.statSync(reqCwd).isDirectory()) return fail({ error: `not a directory: ${reqCwd}` }, 400)
    const settings = loadSettings(reqCwd, home)
    const provider = b.provider ?? config().defaultProvider
    if (!provider) return fail({ error: 'no provider available; set an API key' }, 400)
    if (!isProviderId(provider)) return fail({ error: `unknown provider ${provider}` }, 400)
    const mode = b.mode ?? settings.permissions?.defaultMode ?? 'default'
    if (!PERMISSION_MODES.includes(mode)) return fail({ error: `bad mode ${mode}` }, 400)
    const model = b.model || defaultModelFor(provider, resolveConnection)
    if (b.thinking !== undefined && !validThinking(provider, b.thinking, model)) return fail({ error: `${provider} does not support thinking level ${b.thinking}` }, 400)
    let picked: string[] | undefined
    if (b.plugins !== undefined) {
      const r = pickPlugins(b.plugins, false)
      if (r.error) return fail({ error: r.error }, 400)
      picked = r.picked ?? undefined
    }
    let cwd = path.resolve(reqCwd)
    let wt: SessionMeta['worktree']
    if (b.worktree) {
      try {
        const w = await createWorktree(cwd, { name: typeof b.worktree.name === 'string' ? b.worktree.name : undefined, base: typeof b.worktree.base === 'string' ? b.worktree.base : undefined })
        // keep the same sub-folder when the session was opened below the repo root
        const sub = path.relative(w.root, fs.realpathSync(cwd))
        cwd = sub && !sub.startsWith('..') && fs.existsSync(path.join(w.path, sub)) ? path.join(w.path, sub) : w.path
        wt = { id: w.id, branch: w.branch, root: w.root, base: w.base }
      } catch (e) {
        return gitFail(failCtx, e)
      }
    }
    const id = crypto.randomUUID()
    const l = watch(new LiveSession(id, provider, model, mode, cwd))
    l.thinking = b.thinking
    l.worktree = wt
    l.plugins = picked
    if (b.memory !== undefined && typeof b.memory !== 'boolean') return fail({ error: 'memory must be true or false' }, 400)
    if (b.experience !== undefined && typeof b.experience !== 'boolean') return fail({ error: 'experience must be true or false' }, 400)
    l.memory = b.memory
    l.experience = b.experience
    prepare?.(l)
    try {
      await ensureSession(l)
    } catch (e: any) {
      return fail({ error: e.message }, 400)
    }
    store.updateMeta(id, { mode, ...(l.thinking ? { thinking: l.thinking } : {}), ...(wt ? { worktree: wt } : {}), ...(picked ? { plugins: picked } : {}), ...(typeof l.memory === 'boolean' ? { memory: l.memory } : {}), ...(typeof l.experience === 'boolean' ? { experience: l.experience } : {}), ...(wt && b.worktree?.name?.trim() ? { title: b.worktree.name.replace(/\s+/g, ' ').trim().slice(0, 200) } : {}) })
    if (Object.keys(extraMeta).length) store.updateMeta(id, extraMeta)
    evictor.touch(l)
    live.set(id, l)
    return { l }
  }

  const detail = (l: LiveSession): SessionDetail => {
    const s = store.get(l.id)!
    const { agentReadPaths: _privatePaths, ...meta } = s.meta
    const checkTranscript = !!checks.parent(l.id)
    const retryTranscript = checkTranscript || splitRetries.isTranscript(l.id)
    return { meta, ...(retryTranscript ? { retryTranscript, ...(checkTranscript ? { checkTranscript } : {}) } : {}), mode: l.mode, busy: l.busy, messages: s.messages, queue: pendingItems(l), jobs: l.jobList(), helpers: l.helpers.list(), vision: visionFor(l), ...relayFor(l), memory: l.session ? l.session.memory : (l.memory ?? settingsForView(home, home).memory?.enabled ?? true), ...(l.memory !== undefined ? { memoryOverride: l.memory } : {}), ...learningFor(l), ...(l.session?.learningPending ? { learningPending: true } : {}), ...(!retryTranscript ? interruptedFor(l, s) : {}), context: contextFor(l, s), usage: sessionUsageTotals(usageFile, l.id, l.spend) }
  }

  /** a turn cut off by a crash or quit that nobody runs now (the desktop offers "Continue") */
  const interruptedFor = (l: LiveSession, s: NonNullable<ReturnType<typeof store.get>>): Pick<SessionDetail, 'interrupted'> => {
    if (l.busy) return {}
    const r = interruptedRun(s.meta, s.messages, { live: false })
    return r ? { interrupted: r } : {}
  }

  /** lessons for this chat (on = memory on and lessons on), the chat's own switch, and why they're off */
  const learningFor = (l: LiveSession): Pick<SessionDetail, 'experience' | 'experienceOverride' | 'experienceBlockedByMemory' | 'learningSettings'> => {
    const settings = settingsForView(l.cwd, home)
    const c = chatLearning({ memory: l.session ? l.session.memory : l.memory, experience: l.experience }, settings)
    // the settings the chat follows when it has no switch of its own (so a phone can go back to "follow the setting")
    const learningSettings = { memory: settingsForView(home, home).memory?.enabled ?? true, experience: settings.experience?.enabled ?? true }
    return { experience: l.session ? l.session.experience : c.experience, ...(l.experience !== undefined ? { experienceOverride: l.experience } : {}), ...(c.experienceBlockedByMemory ? { experienceBlockedByMemory: true } : {}), learningSettings }
  }

  /** the relay a text-only session uses (built session, else settings) */
  function relayFor(l: LiveSession): { visionRelay?: string } {
    if (l.session) return l.session.visionRelay ? { visionRelay: l.session.visionRelay } : {}
    if (visionFor(l)) return {}
    try {
      const r = cleanRelayModel(loadSettings(l.cwd, home).vision?.relay)
      return r ? { visionRelay: r } : {}
    } catch {
      return {}
    }
  }

  /** does this session's model get tool images as pictures (same rule the core session uses) */
  function visionFor(l: LiveSession): boolean {
    if (l.session) return l.session.vision
    let enabled: boolean | undefined
    try {
      enabled = loadSettings(l.cwd, home).vision?.enabled
    } catch {}
    return modelAcceptsImages(`${l.provider}/${l.model}`, enabled)
  }


  ;({ applyRuleChange, ruleFiles } = permissionRoutes(app, { home, live, store, getLive, auditFile, env, sandboxSupport }))
  turnBudgetRoutes(app, { live })
  turnControlRoutes(app, live)
  workBackgroundRoutes(app, { store, live, home })
  const previews = livePreviewRoutes(app, { store, live, home, getLive, ensureSession,
    transcript: id => !!checks.parent(id) || splitRetries.isTranscript(id) })

  sessionBodyRoutes(app, {
    retryChildren: id => [...splitRetries.children(id), ...checks.children(id)],
    home,
    env,
    store,
    live,
    getLive,
    detail,
    attentionOf,
    ensureSession,
    openSession,
    runTurn,
    runCompact,
    gitFail,
    spendRefusal,
    pendingItems,
    emitQueue,
    steerable,
    pickPlugins,
    announce,
    settingsEvent,
    makeModel,
    modelOptions: o.modelOptions,
    levelsFor,
    modelEnv,
    resolveConnection,
    usageCost,
    logUsage,
    spendFiles,
    spendNow,
    maxText: MAX_TEXT,
    maxPending: MAX_PENDING,
    sideChatTimeoutMs: o.sideChatTimeoutMs,
    splitModelId,
    validThinking,
  })
  sessionRoutes(app, { store, live, getLive, detail, gitFail, activityListeners, heartbeatMs: o.heartbeatMs, home })
  approvalsRoutes(app, { live, store }) // GET /api/approvals
  const autoArchive = autoArchiveRoutes(app, { home, store, live, activityListeners, now: o.now }) // 自动归档 (off by default; startup + daily)
  presetRoutes(app, { home, store, getLive, ensureSession, config }) // 预设
  const enterpriseView = enterpriseRoutes(app, {
    home,
    env,
    runtime: () => enterprise,
    ...(o.enterpriseApply ? { apply: o.enterpriseApply } : {}),
    changed(r) {
      enterprise = r
      syncModelUrls()
      for (const l of live.values()) if (!l.busy) l.session = undefined
    },
  })
  const refineProxy = refineProxyRoutes(app, {
    home,
    env,
    getLive,
    store,
    makeModel,
    rawMakeModel,
    modelOptions: o.modelOptions,
    modelEnv,
    resolveConnection,
    splitModelId,
    defaultProvider: () => config().defaultProvider,
    enterprise: () => enterprise,
    autostart: o.proxyAutostart !== false,
  })
  const selfImprove = selfImproveRoutes(app, {
    home,
    env,
    makeModel,
    modelOptions: o.modelOptions,
    modelEnv,
    resolveConnection,
    defaultProvider: () => config().defaultProvider,
    enterprise: () => enterprise,
    // evaluation chats talk to this server in-process (no port, no network)
    inProcess: {
      request: (p, init = {}) =>
        Promise.resolve(
          app.request(p, {
            method: init.method ?? 'GET',
            headers: { authorization: `Bearer ${o.token}`, host: o.allowedHosts?.()[0] ?? 'localhost', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
            ...(init.signal ? { signal: init.signal } : {}),
          }),
        ),
    },
    ...(o.selfImproveEvaluator ? { evaluator: o.selfImproveEvaluator } : {}),
  })
  riskRoutes(app, { home, metas: () => store.list(), defaultMode: () => loadSettings(home, home).permissions?.defaultMode }) // risk switches

  // open chats notice rule files edited outside the panel even while idle (views refresh on the event)
  const rulesWatchMs = o.rulesWatchMs ?? 1500
  const rulesTimer = rulesWatchMs > 0 ? setInterval(syncAllRules, rulesWatchMs) : undefined; rulesTimer?.unref?.()

  async function close() {
    restart.close()
    clearInterval(rulesTimer); autoArchive.close(); enterpriseView.close() // the sweep timer
    await previews.close()
    await checks.close()
    await splitRetries.close()
    await refineProxy.close()
    await selfImprove.close()
    for (const l of live.values()) l.stop()
    await Promise.all([...live.values()].map((l) => l.dispose({ quit: true })))
    // let aborted turns flush their last messages before the store closes
    for (let i = 0; i < 40 && [...live.values()].some((l) => l.busy); i++) await new Promise((r) => setTimeout(r, 50))
    await Promise.all([...mcp.values()].map((m) => m.close()))
    ;(store as any).close?.()
  }

  /** hear every activity line (turn start / waiting / done) in-process */
  const onActivity = (fn: (a: ActivityEvent) => void) => {
    activityListeners.add(fn)
    return () => void activityListeners.delete(fn)
  }

  return { app, store, live, migration, close, onActivity, notifyKeysChanged, recoverWork: restart.start }
}

export { permissionRuleSources } from './permission-helpers'
