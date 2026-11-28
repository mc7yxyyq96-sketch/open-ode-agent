/**
 * BL-050b: language models for saved connections (`conn:<id>/<model>`), one AI SDK provider per
 * wire protocol, pointed at the connection's base URL with its key. The key is always passed
 * explicitly so no SDK falls back to a vendor env var and sends that key to a custom endpoint.
 */
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'
import { affinityFetch, affinityScopeOf, deriveAffinityKey, withAffinityHeaders } from './affinity'
import { convertDeepSeekUsage } from './deepseek'
import { anthropicBaseURL, isLoopbackURL, isSelfHosted, mayProbeSelfHosted, type ConnectionProtocol, type DeployMode } from './presets'
import { probeServer, selfHostedFetch, type ServerInfo, type ServerKind } from './self-hosted'
import { mergeProviderMeta, sdkReasoningFor, stripInternalAgentOptions, withCacheBreakpoints, thinkingBodyFields, thinkingProviderOptions, vendorOf, isGemini3, type ThinkingLevel, type VendorId } from './vendors'

/** Provider id of a saved connection in a model id: `conn:<connection id>`. */
export type ConnectionProviderId = `conn:${string}`

export const CONNECTION_PREFIX = 'conn:'

export function isConnectionProvider(p: unknown): p is ConnectionProviderId {
  return typeof p === 'string' && p.startsWith(CONNECTION_PREFIX) && /^conn:[\w-]{1,64}$/.test(p)
}

export const connectionProviderId = (id: string): ConnectionProviderId => `conn:${id}`
export const connectionIdOf = (p: ConnectionProviderId): string => p.slice(CONNECTION_PREFIX.length)

/** Everything needed to call a connection (resolved server-side; carries the key, never serialize it). */
export interface ResolvedConnection {
  id: string
  name: string
  preset: string
  protocol: ConnectionProtocol
  baseURL: string
  enabled: boolean
  /** enabled model ids, in list order (first = default) */
  models: string[]
  keySource: 'stored' | 'env' | 'none' | 'missing'
  key?: string
  keyEnv?: string
  /** BL-282b: saved deploy choice (absent = auto) */
  deploy?: DeployMode
  /** optional context window override (tokens) on the connection */
  contextWindow?: number
  /** optional per-model context window overrides (tokens) */
  modelContextWindows?: Record<string, number>
  /** BL-282b: server kind detected by probing (set by liveConnectionModel) */
  serverKind?: ServerKind
  /** BL-291: sticky session-affinity cache routing (default true when unset) */
  sessionAffinity?: boolean
}

export interface ConnectionModelOptions {
  fetch?: typeof globalThis.fetch
  /** BL-052: thinking level, turned into the vendor's own fields (unset = API default) */
  thinking?: ThinkingLevel
}

export interface SessionAffinityConfig {
  scope: string
  enabled?: boolean
}

export function connectionModel(c: ResolvedConnection, modelId: string, o: ConnectionModelOptions = {}): LanguageModel {
  const vendor = vendorOf(c, modelId)
  const callState: { active?: ThinkingLevel } = { active: o.thinking }
  const affinity: SessionAffinityConfig = {
    scope: affinityScopeOf({ id: c.id, baseURL: c.baseURL, protocol: c.protocol }),
    enabled: c.sessionAffinity !== false,
  }
  const m = withThinking(baseConnectionModel(c, modelId, o, callState), vendor, o.thinking, callState, affinity, c.protocol)
  const out = vendor === 'anthropic' ? withPromptCache(m) : m
  const cw = c.modelContextWindows?.[modelId] ?? c.contextWindow
  if (cw) (out as any).connectionContextWindow = cw
  return out
}

/** BL-052b: Anthropic prompt-cache breakpoints (system + last two messages) on every call. */
export function withPromptCache(inner: LanguageModel): LanguageModel {
  return wrapCalls(inner, (opts: any) => (Array.isArray(opts?.prompt) ? { ...opts, prompt: withCacheBreakpoints(opts.prompt) } : opts))
}

export function wrapCalls(
  inner: LanguageModel,
  apply: (opts: any) => any,
  meta?: { vendorId?: VendorId; configuredThinking?: ThinkingLevel; wireProtocol?: ConnectionProtocol },
): LanguageModel {
  const m = inner as any
  return {
    specificationVersion: m.specificationVersion,
    provider: m.provider,
    modelId: m.modelId,
    vendorId: meta?.vendorId ?? m.vendorId,
    wireProtocol: meta?.wireProtocol ?? m.wireProtocol,
    configuredThinking: meta?.configuredThinking !== undefined ? meta.configuredThinking : m.configuredThinking,
    connectionContextWindow: m.connectionContextWindow,
    get supportedUrls() {
      return m.supportedUrls
    },
    doGenerate: (opts: unknown) => m.doGenerate(apply(opts)),
    doStream: (opts: unknown) => m.doStream(apply(opts)),
  } as unknown as LanguageModel
}

/** Extract and strip our internal `providerOptions.agent` (`thinking`, `sessionId`) from a single SDK call's options. */
export function takeAgentThinkingOverride(opts: any): { level?: ThinkingLevel; hasOverride: boolean; sessionId?: string; cleaned: any } {
  const agent = opts?.providerOptions?.[THINKING_OPTION_NS]
  if (!agent) return { hasOverride: false, cleaned: opts }
  const hasOverride = Object.prototype.hasOwnProperty.call(agent, 'thinking') && agent.thinking !== undefined
  const level = agent.thinking as ThinkingLevel | undefined
  const sessionId = typeof agent.sessionId === 'string' && agent.sessionId.trim() ? agent.sessionId.trim() : undefined
  const rest = stripInternalAgentOptions(opts.providerOptions, THINKING_OPTION_NS)
  const cleaned = { ...opts }
  if (rest && Object.keys(rest).length) cleaned.providerOptions = rest
  else delete cleaned.providerOptions
  return { ...(level !== undefined ? { level } : {}), hasOverride, ...(sessionId ? { sessionId } : {}), cleaned }
}

const ANTHROPIC_LEGACY_BUDGET_RE = /claude-(?:3[-.]7|(?:sonnet|opus|haiku)-4-5|opus-4-1|(?:sonnet|opus)-4(?:-|@|$))/i
const ANTHROPIC_BUDGET_BY_LEVEL: Record<Exclude<ThinkingLevel, 'off'>, number> = {
  low: 2_048,
  medium: 6_144,
  high: 12_288,
  xhigh: 16_384,
  max: 22_528,
}

/**
 * BL-052: a native-protocol model (Anthropic, Gemini, OpenAI Responses) with the thinking level applied
 * as the SDK's standard `reasoning` call option (plus Gemini's includeThoughts and OpenAI's `store: false`).
 * Also honours per-call `providerOptions.agent.thinking` overrides and `providerOptions.agent.sessionId` affinity.
 */
export function withThinking(
  inner: LanguageModel,
  vendor: VendorId,
  thinking: ThinkingLevel | undefined,
  callState?: { active?: ThinkingLevel },
  affinity?: SessionAffinityConfig,
  wireProtocol?: ConnectionProtocol,
): LanguageModel {
  // BL-052b: per-model limits (Gemini 3 thinkingLevel, models that always think, …) use the model id
  const model = typeof (inner as any).modelId === 'string' ? ((inner as any).modelId as string) : undefined
  const legacyBudgetClaude = vendor === 'anthropic' && !!model && ANTHROPIC_LEGACY_BUDGET_RE.test(model)
  return wrapCalls(
    inner,
    (rawOpts: any) => {
      const { level: override, hasOverride, sessionId, cleaned } = takeAgentThinkingOverride(rawOpts)
      const opts =
        sessionId && affinity && affinity.enabled !== false
          ? { ...cleaned, headers: withAffinityHeaders(cleaned?.headers, deriveAffinityKey(affinity.scope, sessionId)) }
          : cleaned
      const active = hasOverride ? override : thinking
      if (callState) callState.active = active
      const reasoning = sdkReasoningFor(vendor, active, model)
      let extra = thinkingProviderOptions(vendor, active, model)
      let maxOutputTokens = opts?.maxOutputTokens
      // @ai-sdk/anthropic adds `maxOutputTokens + budgetTokens` on Claude 3.7 / 4.0 / 4.1 / 4.5: split `maxOutputTokens`
      // so total wire `max_tokens` stays bounded at `opts.maxOutputTokens` and never overflows the 200K window.
      if (legacyBudgetClaude && reasoning && reasoning !== 'none' && typeof maxOutputTokens === 'number') {
        if (maxOutputTokens < 2_048) {
          return { ...opts, reasoning: 'none' }
        }
        const want = ANTHROPIC_BUDGET_BY_LEVEL[reasoning as Exclude<ThinkingLevel, 'off'>] ?? 8_192
        const budgetTokens = Math.max(1_024, Math.min(want, maxOutputTokens - 1_024))
        maxOutputTokens = maxOutputTokens - budgetTokens
        extra = mergeProviderMeta(extra, { anthropic: { thinking: { type: 'enabled', budgetTokens } } })
        return {
          ...opts,
          maxOutputTokens,
          providerOptions: mergeProviderMeta(extra, opts?.providerOptions),
        }
      }
      if (vendor === 'gemini' && reasoning && reasoning !== 'none' && !(model && isGemini3(model)) && typeof maxOutputTokens === 'number' && maxOutputTokens <= 4_096) {
        const budget = Math.max(128, Math.min(512, Math.floor(maxOutputTokens * 0.25)))
        extra = mergeProviderMeta(extra, { google: { thinkingConfig: { includeThoughts: true, thinkingBudget: budget } } })
      }
      if (!reasoning && !extra) return opts
      return {
        ...opts,
        ...(reasoning && (opts?.reasoning === undefined || opts.reasoning === 'provider-default') ? { reasoning } : {}),
        ...(extra ? { providerOptions: mergeProviderMeta(extra, opts?.providerOptions) } : {}),
      }
    },
    { vendorId: vendor, configuredThinking: thinking, ...(wireProtocol ? { wireProtocol } : {}) },
  )
}

function baseConnectionModel(c: ResolvedConnection, modelId: string, o: ConnectionModelOptions, callState?: { active?: ThinkingLevel }): LanguageModel {
  const key = c.key ?? ''
  const useAffinity = c.sessionAffinity !== false
  switch (c.protocol) {
    case 'openai-chat': {
      const vendor = vendorOf(c, modelId)
      // BL-282b: a self-hosted server gets the thinking switches it understands (refused ones are dropped and remembered)
      const kind = c.serverKind
      const selfHosted = isSelfHosted(c, modelId)
      const rawFetch = selfHosted
        ? selfHostedFetch(o.fetch ?? globalThis.fetch, { key: `${c.id}\n${c.baseURL}`, model: modelId, kind: () => kind })
        : o.fetch
      const fetch = useAffinity ? affinityFetch(rawFetch, { protocol: 'openai-chat', baseURL: c.baseURL, preset: c.preset, selfHosted }) : rawFetch
      return createOpenAICompatible({
        name: c.preset || 'custom',
        baseURL: c.baseURL,
        ...(c.key ? { apiKey: c.key } : {}),
        fetch,
        includeUsage: true,
        ...(c.preset === 'deepseek' ? { convertUsage: convertDeepSeekUsage } : {}),
        transformRequestBody: (body: Record<string, unknown>) => {
          const fields = thinkingBodyFields(vendor, callState ? callState.active : o.thinking, modelId)
          return fields ? { ...body, ...fields } : body
        },
      }).chatModel(modelId)
    }
    case 'openai-responses': {
      const fetch = useAffinity ? affinityFetch(o.fetch, { protocol: 'openai-responses', baseURL: c.baseURL, preset: c.preset, selfHosted: false }) : o.fetch
      return createOpenAI({ apiKey: key, baseURL: c.baseURL, fetch }).responses(modelId)
    }
    case 'anthropic': {
      const base = anthropicBaseURL(c.baseURL) ?? c.baseURL
      const fetch = useAffinity ? affinityFetch(o.fetch, { protocol: 'anthropic', baseURL: base, preset: c.preset, selfHosted: false }) : o.fetch
      return createAnthropic({ apiKey: key, baseURL: base, fetch })(modelId)
    }
    case 'gemini': {
      const fetch = useAffinity ? affinityFetch(o.fetch, { protocol: 'gemini', baseURL: c.baseURL, preset: c.preset, selfHosted: false }) : o.fetch
      return createGoogleGenerativeAI({ apiKey: key, baseURL: c.baseURL, fetch })(modelId)
    }
  }
}

/**
 * A connection model that re-reads the connection on every call, so a key saved (or a base URL
 * edited) after the session started applies to the next request without switching models.
 * `resolve` returns the current connection or throws a user-facing error (e.g. turned off).
 */
export function liveConnectionModel(
  resolve: () => ResolvedConnection,
  modelId: string,
  o: ConnectionModelOptions = {},
): LanguageModel {
  let stamp = ''
  let local = false
  let remote = false
  let vendor: VendorId = 'generic'
  let connWindow: number | undefined
  /** BL-282b: what the self-hosted server said about itself (kind, context length) */
  let info: ServerInfo | undefined
  let probing: Promise<ServerInfo | undefined> = Promise.resolve(undefined)
  /** BL-282: one model per thinking level a call asked for ('' = the session's own level) */
  let models = new Map<string, any>()
  const current = (level?: ThinkingLevel) => {
    const c = resolve()
    vendor = vendorOf(c, modelId)
    connWindow = c.modelContextWindows?.[modelId] ?? c.contextWindow
    const s = JSON.stringify([c.protocol, c.baseURL, c.preset, c.key ?? '', c.deploy ?? '', connWindow ?? '', c.sessionAffinity !== false])
    if (s !== stamp) {
      models = new Map()
      stamp = s
      local = isSelfHosted(c, modelId)
      remote = local && !isLoopbackURL(c.baseURL)
      info = undefined
      probing = Promise.resolve(undefined)
      if ((local || mayProbeSelfHosted(c)) && c.protocol === 'openai-chat') {
        const at = s
        probing = probeServer({ baseURL: c.baseURL, ...(c.key ? { key: c.key } : {}) }, modelId, { fetch: o.fetch }).then(
          (x) => {
            if (stamp !== at) return undefined
            info = x
            // a detected kind promotes a custom HTTPS endpoint to self-hosted and updates thinking switches
            if (x.kind !== 'unknown') {
              local = isSelfHosted({ ...c, serverKind: x.kind }, modelId)
              remote = local && !isLoopbackURL(c.baseURL)
              models = new Map()
            }
            return x
          },
          () => undefined,
        )
      }
    }
    const k = level ?? ''
    let m = models.get(k)
    if (!m) models.set(k, (m = connectionModel({ ...c, ...(info && info.kind !== 'unknown' ? { serverKind: info.kind } : {}) }, modelId, { ...o, thinking: level ?? o.thinking })))
    return m
  }
  /**
   * BL-282 / BL-291: a call may ask for another thinking level with providerOptions.agent.thinking,
   * and carry providerOptions.agent.sessionId for sticky affinity. Forward sessionId to the inner
   * connectionModel (which strips `agent` completely before the SDK sees it).
   */
  const route = (opts: any): [any, any] => {
    const agent = opts?.providerOptions?.[THINKING_OPTION_NS]
    if (!agent) return [current(), opts]
    const level = agent.thinking as ThinkingLevel | undefined
    const sessionId = typeof agent.sessionId === 'string' && agent.sessionId.trim() ? agent.sessionId.trim() : undefined
    const rest = stripInternalAgentOptions(opts.providerOptions, THINKING_OPTION_NS)
    const nextProviderOptions = sessionId ? { ...(rest ?? {}), [THINKING_OPTION_NS]: { sessionId } } : rest
    const nextOpts = { ...opts }
    if (nextProviderOptions && Object.keys(nextProviderOptions).length) nextOpts.providerOptions = nextProviderOptions
    else delete nextOpts.providerOptions
    return [current(level), nextOpts]
  }
  const first = current()
  return {
    specificationVersion: first.specificationVersion,
    get provider() {
      return (models.get('') ?? first).provider
    },
    modelId,
    get supportedUrls() {
      return (models.get('') ?? first).supportedUrls
    },
    get vendorId() {
      try {
        return vendorOf(resolve(), modelId)
      } catch {
        return vendor
      }
    },
    get wireProtocol() {
      try {
        return resolve().protocol
      } catch {
        return (models.get('') ?? first).wireProtocol
      }
    },
    configuredThinking: o.thinking,
    get connectionContextWindow() {
      try {
        const c = resolve()
        connWindow = c.modelContextWindows?.[modelId] ?? c.contextWindow
      } catch {
        // keep last known window when connection is temporarily disabled
      }
      return connWindow
    },
    /** BL-282/282b: served by a self-hosted model server (this machine, the LAN or the internet) */
    get localServer() {
      return local
    },
    /** BL-282b: self-hosted and not on this machine (uploads cross a network: send compact images) */
    get remoteServer() {
      return remote
    },
    /** BL-282b: the server's own context length for this model, once probed */
    get serverContext() {
      return info?.contextWindow
    },
    get serverKind() {
      return info?.kind
    },
    /** BL-282b: resolves when the server probe finished (at most a few seconds; never rejects) */
    serverReady: () => probing,
    doGenerate: (opts: unknown) => {
      const [m, x] = route(opts)
      return m.doGenerate(x)
    },
    doStream: (opts: unknown) => {
      const [m, x] = route(opts)
      return m.doStream(x)
    },
  } as unknown as LanguageModel
}

/** BL-282: providerOptions namespace for per-call agent options ({ thinking }) */
export const THINKING_OPTION_NS = 'agent'

/** BL-282: is this session model served by a local model server */
export function isLocalModel(m: unknown): boolean {
  return !!m && typeof m === 'object' && (m as any).localServer === true
}

/** BL-282b: self-hosted on another machine (LAN or internet) */
export function isRemoteSelfHosted(m: unknown): boolean {
  return !!m && typeof m === 'object' && (m as any).remoteServer === true
}

/** BL-282b: wait for a self-hosted model's server probe, then its context length (undefined if unknown) */
export async function serverContextOf(m: unknown): Promise<number | undefined> {
  const x = m as any
  if (!x || typeof x !== 'object' || typeof x.serverReady !== 'function') return undefined
  await x.serverReady()
  return typeof x.serverContext === 'number' ? x.serverContext : undefined
}
