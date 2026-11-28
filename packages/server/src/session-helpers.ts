import {
  applyWorkspaceMcpOff,
  cleanLocalModelSettings,
  connectionKey,
  contextMessages,
  contextWindowFor,
  countToolImages,
  currentChatModels,
  DEFAULT_COMPACT_THRESHOLD,
  DEFAULT_MAX_IMAGES,
  estimateMessagesTokens,
  IMAGE_TOKEN_ESTIMATE,
  isConnectionProvider,
  isOfficialVendorURL,
  isSelfHosted,
  KNOWN_MODELS,
  loadScopedMcpServers,
  localModelSettings,
  McpManager,
  mcpSecretEnv,
  normalizeBaseURL,
  pluginMcpServers,
  presetById,
  readWorkspaceMcpOff,
  thinkingLevels,
  type BuiltinProviderId,
  type CompactionRecord,
  type Connection,
  type ConnectionKeys,
  type PluginContents,
  type ProviderId,
  type ResolvedConnection,
  type ThinkingLevel,
} from '@ode/core'
import { settingsForView } from './settings-problem'

const LOCAL_CORS_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i
const BUILTIN_CONNECTION_IDS = ['deepseek', 'openai', 'anthropic'] as const

/** Only allow local dev/app origins, Electron file:///'null' origins, or non-browser requests with no Origin header. */
export function corsOriginFor(origin: string): string | null {
  if (!origin) return '*'
  if (origin === 'null' || origin.startsWith('file://') || LOCAL_CORS_ORIGIN.test(origin)) return origin
  return null
}


/** Build a workspace MCP manager where Keychain vault secrets only expand inside global `~/.ode/settings.json` entries. */
export function createWorkspaceMcp(
  cwd: string,
  home: string,
  env: NodeJS.ProcessEnv,
  connectionKeys: ConnectionKeys,
  plugins: PluginContents[],
  connectTimeoutMs = 15_000,
): McpManager {
  const { servers: scoped, trustedServers } = loadScopedMcpServers(cwd, home, pluginMcpServers(plugins))
  const servers = applyWorkspaceMcpOff(scoped, readWorkspaceMcpOff(cwd))
  const extra = mcpSecretEnv((id) => connectionKeys.get(id), env)
  return new McpManager(servers, {
    cwd,
    env,
    trustedEnv: Object.keys(extra).length ? { ...env, ...extra } : env,
    trustedServers,
    connectTimeoutMs,
  })
}

/** True when a connection points at a custom relay/proxy URL rather than its preset's official vendor endpoint. */
export function isCustomRelayConnection(c: Pick<Connection, 'preset' | 'baseURL'> | undefined): boolean {
  if (!c) return false
  const preset = presetById(c.preset)
  if (!preset?.baseURL) return false
  const url = normalizeBaseURL(c.baseURL)
  return !!url && !isOfficialVendorURL(c.preset, url)
}

/**
 * Select the primary enabled connection per built-in provider (preferring one with a usable key, matching `builtinConnectionEnv`).
 * Any additional enabled built-in-preset connections remain outside `usedIds` so `/api/config` exposes them as `conn:<id>`.
 */
export function resolveBuiltinBackings(
  conns: readonly Connection[],
  keys: ConnectionKeys,
  env: NodeJS.ProcessEnv,
): { byBuiltin: Map<(typeof BUILTIN_CONNECTION_IDS)[number], Connection>; usedIds: Set<string> } {
  const byBuiltin = new Map<(typeof BUILTIN_CONNECTION_IDS)[number], Connection>()
  const usedIds = new Set<string>()
  const enabled = conns.filter((c) => c.enabled && presetById(c.preset)?.builtin)
  for (const builtin of BUILTIN_CONNECTION_IDS) {
    const group = enabled.filter((c) => presetById(c.preset)?.builtin === builtin)
    if (!group.length) continue
    const primary = group.find((x) => connectionKey(x, keys, env).source !== 'missing') ?? group[0]!
    byBuiltin.set(builtin, primary)
    usedIds.add(primary.id)
  }
  return { byBuiltin, usedIds }
}

/** Resolve chat model IDs for a built-in provider, preserving legacy relay model IDs when backed by a custom baseURL. */
export function builtinProviderModels(id: BuiltinProviderId, backing?: Connection): string[] {
  const enabled = backing?.models.filter((m) => m.enabled).map((m) => m.id) ?? []
  if (enabled.length && isCustomRelayConnection(backing)) return [...new Set(enabled)]
  return currentChatModels(id, enabled.length ? enabled : KNOWN_MODELS[id])
}

/** Allowed thinking levels for `(provider, model)` (or provider-wide union when `model` is omitted). */
export function modelLevelsFor(o: {
  home: string
  provider: ProviderId
  model?: string
  resolveConnection: (id: string) => ResolvedConnection | undefined
}): ThinkingLevel[] {
  const { provider, model, resolveConnection } = o
  if (!isConnectionProvider(provider)) return thinkingLevels(provider, undefined, model)
  const conn = resolveConnection(provider.slice(5))
  return thinkingLevels(provider, conn, model)
}

export function isValidModelThinking(
  o: {
    home: string
    provider: ProviderId
    model?: string
    resolveConnection: (id: string) => ResolvedConnection | undefined
  },
  t: unknown,
): t is ThinkingLevel {
  return typeof t === 'string' && (modelLevelsFor(o) as string[]).includes(t)
}

/** Estimate `{ tokens, window, threshold }` for a cold stored session before `ensureSession` has built a live `Session`. */
export function coldContextUsage(o: {
  home: string
  cwd: string
  provider: string
  model: string
  messages: Parameters<typeof estimateMessagesTokens>[0]
  compactions?: CompactionRecord[]
  vision?: boolean
  resolveConnection?: (id: string) => ResolvedConnection | undefined
}): { tokens: number; window: number; threshold: number } {
  const settings = settingsForView(o.cwd, o.home)
  const modelId = `${o.provider}/${o.model}`
  const conn = o.provider.startsWith('conn:') ? o.resolveConnection?.(o.provider.slice(5)) : undefined
  const local = conn ? isSelfHosted(conn, o.model) : false
  const localCfg = localModelSettings(settings.localModels)
  const setWindow = settings.compaction?.contextWindow ?? cleanLocalModelSettings(settings.localModels)?.contextWindow
  const connWindow = conn?.modelContextWindows?.[o.model] ?? conn?.contextWindow
  const window = contextWindowFor(modelId, setWindow ?? connWindow ?? (local ? localCfg.contextWindow : undefined))
  const threshold = settings.compaction?.threshold ?? DEFAULT_COMPACT_THRESHOLD
  const ctxMsgs = contextMessages(o.messages, o.compactions)
  const maxImages = settings.vision?.maxImages ?? DEFAULT_MAX_IMAGES
  const imgTokens = o.vision ? Math.min(countToolImages(ctxMsgs), maxImages) * IMAGE_TOKEN_ESTIMATE : 0
  let encryptedReasoningChars = 0
  for (const m of ctxMsgs) {
    if (!Array.isArray(m.content)) continue
    for (const p of m.content as Array<Record<string, unknown>>) {
      const po = p?.providerOptions
      if (!po || typeof po !== 'object') continue
      const emptyReasoning = p?.type === 'reasoning' && !(typeof p?.text === 'string' && p.text.length > 0)
      for (const v of Object.values(po as Record<string, unknown>)) {
        if (!v || typeof v !== 'object') continue
        const rec = v as Record<string, unknown>
        for (const k of ['reasoningEncryptedContent', 'redactedData', 'signature', 'thoughtSignature']) {
          if (emptyReasoning && (k === 'reasoningEncryptedContent' || k === 'redactedData')) continue
          if (typeof rec[k] === 'string') encryptedReasoningChars += (rec[k] as string).length
        }
      }
    }
  }
  const basePromptTokens = local && localCfg.leanTools ? 3_200 : 4_800
  const tokens = basePromptTokens + estimateMessagesTokens(ctxMsgs) + Math.ceil(encryptedReasoningChars / 4) + imgTokens
  return { tokens, window, threshold }
}
