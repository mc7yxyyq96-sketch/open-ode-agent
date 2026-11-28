import fs from 'node:fs'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'
import { connectionIdOf, connectionModel, isConnectionProvider, liveConnectionModel, takeAgentThinkingOverride, withPromptCache, withThinking, wrapCalls, type ConnectionProviderId, type ResolvedConnection } from './connection-model'
import { affinityFetch, affinityScopeOf, deriveAffinityKey, withAffinityHeaders } from './affinity'
import { BUILTIN_AFFINITY_ENV, BUILTIN_BASE_URL_ENV, BUILTIN_PROTOCOL_ENV } from './connections'
import { convertDeepSeekUsage } from './deepseek'
import { ScriptedMockModel, type MockScript } from './mock'
import { anthropicBaseURL, CONNECTION_PROTOCOLS, presetById, rewriteModelId, type ConnectionProtocol } from './presets'
import { inferVendorFromModel, THINKING_LEVELS, thinkingBodyFields, vendorOf, vendorThinkingLevels, type ThinkingLevel } from './vendors'

export { convertDeepSeekUsage, DEEPSEEK_PRICES, deepSeekListPriceCny, estimateDeepSeekCostUSD, isDeepSeekPeak, type ModelListPrice } from './deepseek'
export { ScriptedMockModel, type MockScript, type MockStep } from './mock'
export * from './presets'
export * from './affinity'
export * from './connections'
export * from './connection-model'
export * from './retired'
export * from './self-hosted'

export type BuiltinProviderId = 'anthropic' | 'openai' | 'deepseek' | 'mock'
/** A built-in provider or a saved connection (`conn:<id>`, BL-050b). */
export type ProviderId = BuiltinProviderId | ConnectionProviderId
export const PROVIDERS: BuiltinProviderId[] = ['anthropic', 'openai', 'deepseek', 'mock']

export const isBuiltinProvider = (p: unknown): p is BuiltinProviderId => (PROVIDERS as unknown[]).includes(p)
/** A built-in provider id or a well-formed `conn:<id>`. */
export const isProviderId = (p: unknown): p is ProviderId => isBuiltinProvider(p) || isConnectionProvider(p)

export const DEFAULT_MODELS: Record<BuiltinProviderId, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-6.1-sol',
  deepseek: 'deepseek-flash',
  mock: 'scripted',
}

/** Models offered in pickers (first = default). Any other id can still be typed in. */
export const KNOWN_MODELS: Record<BuiltinProviderId, string[]> = {
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  openai: ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna'],
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  mock: ['scripted', 'vision'],
}

/**
 * BL-MODE-6: the model a Coding chat starts with when the user has not picked one for coding yet (a strong coder;
 * the Assistant keeps `DEFAULT_MODELS`, the fast everyday pick). Only used when the provider lists it.
 */
export const CODING_MODELS: Record<BuiltinProviderId, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-6.1-sol',
  deepseek: 'deepseek-v4-pro',
  mock: 'scripted',
}

/** BL-MODE-6: the coding preset among `models`: the built-in pick, else a model named like a coder (`*coder*`, `*codex*`), else none. */
export function codingModelOf(provider: string, models: string[]): string | undefined {
  const preset = isBuiltinProvider(provider) ? CODING_MODELS[provider] : undefined
  if (preset && models.includes(preset)) return preset
  return models.find((m) => /cod(er|ex)|devstral/i.test(m))
}

export const API_KEY_ENV: Record<Exclude<ProviderId, 'mock'>, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
}

export { THINKING_LEVELS, FIVE_NO_OFF_LEVELS, FOUR_LEVELS, levelsFromEfforts, effortLevel, inferVendorFromModel, type ThinkingLevel } from './vendors'
export * from './vendors'

/**
 * Thinking levels a provider accepts via `ModelOptions.thinking` (empty = no control; the API default is used).
 * Saved connections (BL-052) need their preset/protocol: pass the connection, or get [].
 */
export function thinkingLevels(
  provider: ProviderId,
  conn?: { preset?: string; protocol: ConnectionProtocol; baseURL?: string; deploy?: string; serverKind?: string },
  model?: string,
): ThinkingLevel[] {
  // mock honours 'off' (drops scripted reasoning) so the control can be exercised without a key
  if (provider === 'mock') return THINKING_LEVELS
  if (provider === 'deepseek') {
    const v = model ? (inferVendorFromModel(model) ?? 'deepseek') : 'deepseek'
    return vendorThinkingLevels(v, model)
  }
  if (provider === 'anthropic' || provider === 'openai') {
    const v = model ? (inferVendorFromModel(model) ?? provider) : provider
    return vendorThinkingLevels(v, model)
  }
  if (isConnectionProvider(provider) && conn) return vendorThinkingLevels(vendorOf(conn, model), model)
  return []
}

/**
 * BL-052b: models of a provider whose thinking levels differ from the provider's own list
 * (e.g. GLM-5 can't turn thinking off, Gemini 3 has low/high only, GPT-6 adaptive has low..max). Empty when none differ.
 */
export function modelThinkingOverrides(
  provider: ProviderId,
  models: string[],
  conn?: { preset?: string; protocol: ConnectionProtocol; baseURL?: string; deploy?: string; serverKind?: string },
): Record<string, ThinkingLevel[]> {
  const base = thinkingLevels(provider, conn)
  const out: Record<string, ThinkingLevel[]> = {}
  for (const m of models) {
    const l = thinkingLevels(provider, conn, m)
    if (l.join() !== base.join()) out[m] = l
  }
  return out
}

/** Validate a thinking level against a provider (and optionally a specific connection and model id). */
export function isValidThinkingLevel(
  provider: ProviderId,
  level: unknown,
  conn?: { preset?: string; protocol: ConnectionProtocol; baseURL?: string; deploy?: string; serverKind?: string },
  model?: string,
): level is ThinkingLevel {
  return typeof level === 'string' && (thinkingLevels(provider, conn, model) as string[]).includes(level)
}

export interface ModelOptions {
  provider: ProviderId
  model?: string
  /** override base URL (env: ANTHROPIC_BASE_URL / OPENAI_BASE_URL / DEEPSEEK_BASE_URL) */
  baseURL?: string
  /** override wire protocol for a built-in provider backed by a custom relay (env: *_PROTOCOL) */
  protocol?: ConnectionProtocol
  /** mock only: script object or path to a JSON script */
  mockScript?: MockScript | string
  mockChunkDelayMs?: number
  env?: NodeJS.ProcessEnv
  /** Thinking: 'off' disables it, 'low' | 'high' | 'max' enables it with that effort (DeepSeek, and saved connections per vendor, BL-052). Unset = API default. Mock: 'off' drops scripted reasoning. */
  thinking?: ThinkingLevel
  /** custom fetch (tests, proxies) */
  fetch?: typeof globalThis.fetch
  /** BL-050b: looks up a saved connection (with its key) for `conn:<id>` providers */
  resolveConnection?: (id: string) => ResolvedConnection | undefined
  /** BL-291: override sticky session-affinity routing (default true unless disabled on the connection or via *_SESSION_AFFINITY=0) */
  sessionAffinity?: boolean
}

export class MissingApiKeyError extends Error {}

export function createModel(o: ModelOptions): { model: LanguageModel; id: string } {
  const env = o.env ?? process.env
  if (isConnectionProvider(o.provider)) return createConnectionModel(o, o.provider)
  if (o.provider === 'mock') {
    const modelId = o.model ?? DEFAULT_MODELS.mock
    const script = typeof o.mockScript === 'string' ? (JSON.parse(fs.readFileSync(o.mockScript, 'utf8')) as MockScript) : o.mockScript
    return { model: new ScriptedMockModel(script, { modelId, chunkDelayMs: o.mockChunkDelayMs, noReasoning: o.thinking === 'off' }), id: `mock/${modelId}` }
  }
  if (!(o.provider in API_KEY_ENV)) throw new Error(`Unknown provider "${o.provider}". Use one of: ${PROVIDERS.join(', ')}`)
  const rawBase = o.baseURL ?? env[BUILTIN_BASE_URL_ENV[o.provider]]
  // retired vendor ids (saved picks, old sessions) go to the successor on official vendor endpoints; custom relays keep theirs
  const modelId = rewriteModelId(o.model ?? DEFAULT_MODELS[o.provider], o.provider, rawBase)
  const keyVar = API_KEY_ENV[o.provider]
  const apiKey = env[keyVar]
  if (!apiKey) throw new MissingApiKeyError(`${keyVar} is not set. Export it, or run with --provider mock.`)
  const affinityEnabled = o.sessionAffinity !== undefined ? o.sessionAffinity : env[BUILTIN_AFFINITY_ENV[o.provider]] !== '0'
  const defaultProtocol: ConnectionProtocol = o.provider === 'anthropic' ? 'anthropic' : o.provider === 'openai' ? 'openai-responses' : 'openai-chat'
  const envProto = env[BUILTIN_PROTOCOL_ENV[o.provider]]
  const protocol: ConnectionProtocol = o.protocol ?? (CONNECTION_PROTOCOLS.includes(envProto as ConnectionProtocol) ? (envProto as ConnectionProtocol) : defaultProtocol)
  if (protocol !== defaultProtocol) {
    return {
      model: connectionModel(
        {
          id: o.provider,
          name: o.provider,
          preset: o.provider,
          protocol,
          baseURL: rawBase ?? presetById(o.provider)!.baseURL,
          enabled: true,
          models: [modelId],
          keySource: 'env',
          key: apiKey,
          sessionAffinity: affinityEnabled,
        },
        modelId,
        { fetch: o.fetch, thinking: o.thinking },
      ),
      id: `${o.provider}/${modelId}`,
    }
  }
  switch (o.provider) {
    case 'anthropic': {
      const base = anthropicBaseURL(rawBase)
      const effBase = base ?? 'https://api.anthropic.com/v1'
      const fetch = affinityEnabled ? affinityFetch(o.fetch, { protocol: 'anthropic', baseURL: effBase, preset: 'anthropic', selfHosted: false }) : o.fetch
      const scope = affinityScopeOf({ provider: 'anthropic', baseURL: effBase, protocol: 'anthropic' })
      return {
        model: withPromptCache(withThinking(createAnthropic({ apiKey, fetch, baseURL: base })(modelId), 'anthropic', o.thinking, undefined, { scope, enabled: affinityEnabled }, 'anthropic')),
        id: `anthropic/${modelId}`,
      }
    }
    case 'openai': {
      const effBase = rawBase ?? 'https://api.openai.com/v1'
      const fetch = affinityEnabled ? affinityFetch(o.fetch, { protocol: 'openai-responses', baseURL: effBase, preset: 'openai', selfHosted: false }) : o.fetch
      const scope = affinityScopeOf({ provider: 'openai', baseURL: effBase, protocol: 'openai-responses' })
      return {
        model: withThinking(createOpenAI({ apiKey, fetch, baseURL: rawBase })(modelId), 'openai', o.thinking, undefined, { scope, enabled: affinityEnabled }, 'openai-responses'),
        id: `openai/${modelId}`,
      }
    }
    case 'deepseek': {
      // DeepSeek exposes an OpenAI-compatible Chat Completions API; honour per-call `agent.thinking` overrides and `agent.sessionId` affinity.
      const effBase = rawBase ?? 'https://api.deepseek.com/v1'
      const fetch = affinityEnabled ? affinityFetch(o.fetch, { protocol: 'openai-chat', baseURL: effBase, preset: 'deepseek', selfHosted: false }) : o.fetch
      const scope = affinityScopeOf({ provider: 'deepseek', baseURL: effBase, protocol: 'openai-chat' })
      let callThinking: ThinkingLevel | undefined = o.thinking
      let hasCallOverride = false
      const p = createOpenAICompatible({
        name: 'deepseek',
        apiKey,
        fetch,
        baseURL: effBase,
        includeUsage: true,
        convertUsage: convertDeepSeekUsage,
        transformRequestBody: (body) => {
          const active = hasCallOverride ? callThinking : o.thinking
          const fields = active ? thinkingBodyFields('deepseek', active, modelId) : undefined
          return fields ? { ...body, ...fields } : body
        },
      })
      const wrapped = wrapCalls(
        p.chatModel(modelId),
        (rawOpts: any) => {
          const { level, hasOverride, sessionId, cleaned } = takeAgentThinkingOverride(rawOpts)
          hasCallOverride = hasOverride
          callThinking = level
          if (sessionId && affinityEnabled) {
            return { ...cleaned, headers: withAffinityHeaders(cleaned?.headers, deriveAffinityKey(scope, sessionId)) }
          }
          return cleaned
        },
        { vendorId: 'deepseek', configuredThinking: o.thinking, wireProtocol: 'openai-chat' },
      )
      return { model: wrapped, id: `deepseek/${modelId}` }
    }
  }
}

function usableConnection(o: ModelOptions, provider: ConnectionProviderId): ResolvedConnection {
  const c = o.resolveConnection?.(connectionIdOf(provider))
  if (!c) throw new Error(`No saved connection "${connectionIdOf(provider)}". Add it on the Connections page.`)
  if (!c.enabled) throw new Error(`Connection "${c.name}" is turned off. Turn it on on the Connections page.`)
  if (c.keySource === 'missing') throw new MissingApiKeyError(`Connection "${c.name}" has no API key. Add one on the Connections page${c.keyEnv ? ` or set ${c.keyEnv}` : ''}.`)
  return o.sessionAffinity !== undefined ? { ...c, sessionAffinity: o.sessionAffinity } : c
}

function createConnectionModel(o: ModelOptions, provider: ConnectionProviderId): { model: LanguageModel; id: string } {
  const c = usableConnection(o, provider)
  const raw = o.model || c.models[0]
  const modelId = raw ? rewriteModelId(raw, c.preset, c.baseURL) : raw
  if (!modelId) throw new Error(`Connection "${c.name}" has no enabled models. Refresh or add one on the Connections page.`)
  // re-resolved per request: a key saved or a URL edited later applies to the running session
  // BL-MINIMAX-M3: rewrite retired ids so a saved MiniMax-M2 session keeps calling the current model
  return { model: liveConnectionModel(() => usableConnection(o, provider), modelId, { fetch: o.fetch, thinking: o.thinking }), id: `${provider}/${modelId}` }
}

/** Default model for a provider: the built-in default, or a connection's first enabled model. */
export function defaultModelFor(p: ProviderId, resolve?: ModelOptions['resolveConnection']): string {
  if (isBuiltinProvider(p)) return DEFAULT_MODELS[p]
  return resolve?.(connectionIdOf(p))?.models[0] ?? ''
}

/**
 * Resolve a sub-agent `model:` value against the session's own model options: `provider/model`
 * (when the prefix is a known provider) switches provider, a bare name keeps the current one.
 */
export function modelResolver(
  base: ModelOptions,
  make: (o: ModelOptions) => { model: LanguageModel; id: string } = createModel,
): (id: string) => { model: LanguageModel; id: string } {
  return (id) => {
    const slash = id.indexOf('/')
    const prefix = slash > 0 ? id.slice(0, slash) : ''
    if (isProviderId(prefix)) {
      const provider = prefix
      return make({ ...base, provider, model: id.slice(slash + 1) || undefined, thinking: provider === base.provider ? base.thinking : undefined })
    }
    return make({ ...base, model: id })
  }
}
