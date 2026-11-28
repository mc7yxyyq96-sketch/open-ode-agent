/**
 * BL-050a: provider presets for the Connections page. Pure data + helpers (no node imports), so the
 * desktop renderer can use them too. Base URLs are the vendors' documented public endpoints.
 */
import { isDeprecatedListEntry, retiredChatModel } from './retired'

/** Wire protocol a connection speaks. */
export type ConnectionProtocol = 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini'
export const CONNECTION_PROTOCOLS: ConnectionProtocol[] = ['openai-chat', 'openai-responses', 'anthropic', 'gemini']

export const PROTOCOL_LABELS: Record<ConnectionProtocol, string> = {
  'openai-chat': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic Messages',
  gemini: 'Google Gemini',
}

export interface ProviderPreset {
  id: string
  label: string
  protocol: ConnectionProtocol
  baseURL: string
  /** environment variable that already holds a key for this vendor (used when no key is stored) */
  keyEnv?: string
  /** runs on this machine; no key needed */
  local?: boolean
  /** models offered before the first refresh (first = default) */
  models: string[]
  /** built-in provider this preset backs: a stored key makes that provider available */
  builtin?: 'openai' | 'anthropic' | 'deepseek'
  /** where to get a key */
  keyURL?: string
  /** short tagline for the gallery */
  blurb: string
  /** brand tint for the monogram (any CSS color) */
  tint: string
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', protocol: 'openai-chat', baseURL: 'https://api.deepseek.com/v1', keyEnv: 'DEEPSEEK_API_KEY', builtin: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro'], keyURL: 'https://platform.deepseek.com/api_keys', blurb: 'Strong coding models, low cost', tint: '#4d6bfe' },
  { id: 'openai', label: 'OpenAI', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', builtin: 'openai', models: ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna'], keyURL: 'https://platform.openai.com/api-keys', blurb: 'GPT models', tint: '#10a37f' },
  { id: 'anthropic', label: 'Anthropic', protocol: 'anthropic', baseURL: 'https://api.anthropic.com/v1', keyEnv: 'ANTHROPIC_API_KEY', builtin: 'anthropic', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], keyURL: 'https://console.anthropic.com/settings/keys', blurb: 'Claude models', tint: '#d97757' },
  { id: 'gemini', label: 'Google Gemini', protocol: 'gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta', keyEnv: 'GEMINI_API_KEY', models: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'], keyURL: 'https://aistudio.google.com/apikey', blurb: 'Long context, multimodal', tint: '#4285f4' },
  { id: 'qwen', label: 'Qwen (DashScope)', protocol: 'openai-chat', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyEnv: 'DASHSCOPE_API_KEY', models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-plus'], keyURL: 'https://bailian.console.aliyun.com/', blurb: 'Alibaba Cloud Qwen models', tint: '#615ced' },
  { id: 'glm', label: 'GLM (Zhipu)', protocol: 'openai-chat', baseURL: 'https://open.bigmodel.cn/api/paas/v4', keyEnv: 'ZHIPU_API_KEY', models: ['glm-5.3', 'glm-5.3-flash', 'glm-5.2'], keyURL: 'https://open.bigmodel.cn/usercenter/apikeys', blurb: 'Zhipu GLM models', tint: '#3859ff' },
  { id: 'kimi', label: 'Kimi (Moonshot)', protocol: 'openai-chat', baseURL: 'https://api.moonshot.cn/v1', keyEnv: 'MOONSHOT_API_KEY', models: ['kimi-k3.1-pro', 'kimi-k3'], keyURL: 'https://platform.moonshot.cn/console/api-keys', blurb: 'Moonshot Kimi K3', tint: '#4f6bed' },
  { id: 'minimax', label: 'MiniMax', protocol: 'openai-chat', baseURL: 'https://api.minimaxi.com/v1', keyEnv: 'MINIMAX_API_KEY', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'], keyURL: 'https://platform.minimaxi.com/', blurb: 'MiniMax M3', tint: '#e2445c' },
  { id: 'openrouter', label: 'OpenRouter', protocol: 'openai-chat', baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', models: ['anthropic/claude-sonnet-5.5', 'openai/gpt-6.1-sol', 'google/gemini-3.8-flash'], keyURL: 'https://openrouter.ai/keys', blurb: 'Hundreds of models, one key', tint: '#6467f2' },
  { id: 'ollama', label: 'Ollama', protocol: 'openai-chat', baseURL: 'http://localhost:11434/v1', local: true, models: [], blurb: 'Local models on this machine', tint: '#7c7c7c' },
  { id: 'lmstudio', label: 'LM Studio', protocol: 'openai-chat', baseURL: 'http://localhost:1234/v1', local: true, models: [], blurb: 'Local server from LM Studio', tint: '#5a4fcf' },
  { id: 'custom', label: 'Custom', protocol: 'openai-chat', baseURL: '', models: [], blurb: 'Any OpenAI- or Anthropic-compatible endpoint', tint: '#8b8b8b' },
]


/**
 * BL-MINIMAX-M3: MiniMax retired the M2 family (error 2069 "model is no longer available").
 * Current OpenAI-compatible LLMs (platform.minimax.io / platform.minimaxi.com, 2026-11):
 * MiniMax-M3.1-Flash (default) and MiniMax-M3. Map saved picks so old chats keep working.
 */
export const RETIRED_MODEL_REPLACEMENTS: Readonly<Record<string, string>> = {
  'MiniMax-M2': 'MiniMax-M3.1-Flash',
  'MiniMax-M2.1': 'MiniMax-M3.1-Flash',
  'MiniMax-M2.1-highspeed': 'MiniMax-M3.1-Flash',
  'MiniMax-M2.5': 'MiniMax-M3.1-Flash',
  'MiniMax-M2.5-highspeed': 'MiniMax-M3.1-Flash',
  'MiniMax-M2.7': 'MiniMax-M3.1-Flash',
  'MiniMax-M2.7-highspeed': 'MiniMax-M3.1-Flash',
  'M2-her': 'MiniMax-M3.1-Flash',
}

const OFFICIAL_VENDOR_HOST: Readonly<Record<string, RegExp>> = {
  deepseek: /(^|\.)deepseek\.com$/i,
  openai: /(^|\.)openai\.com$/i,
  anthropic: /(^|\.)anthropic\.com$/i,
  gemini: /(^|\.)googleapis\.com$/i,
  qwen: /(^|\.)(aliyuncs|alibabacloud)\.com$/i,
  glm: /(^|\.)(bigmodel\.cn|z\.ai|chatglm\.cn)$/i,
  kimi: /(^|\.)moonshot\.(cn|ai)$/i,
  minimax: /(^|\.)minimaxi?\.(com|io|chat)$/i,
  openrouter: /(^|\.)openrouter\.ai$/i,
}

/** True when `baseURL` is unset or points at the preset vendor's own official API host (false for third-party relays). */
export function isOfficialVendorURL(presetId: string | undefined, baseURL: string | undefined): boolean {
  if (!presetId || !baseURL) return true
  const re = OFFICIAL_VENDOR_HOST[presetId]
  if (!re) {
    const preset = presetById(presetId)
    if (!preset?.baseURL) return false
    try {
      return new URL(baseURL).hostname.toLowerCase() === new URL(preset.baseURL).hostname.toLowerCase()
    } catch {
      return false
    }
  }
  try {
    return re.test(new URL(baseURL).hostname)
  } catch {
    return false
  }
}

/**
 * Rewrite a retired vendor model id to its current replacement (unchanged when unknown). With a preset, that
 * vendor's retired chat models (retired.ts) count too; an id retired without a successor stays as is here
 * (`isRetiredChatModel` says so; lists drop it). Custom third-party relay `baseURL`s keep their own model ids.
 */
export function rewriteModelId(id: string, preset?: string, baseURL?: string): string {
  if (baseURL !== undefined && !isOfficialVendorURL(preset, baseURL)) return id
  const g = RETIRED_MODEL_REPLACEMENTS[id]
  if (g) return g
  return retiredChatModel(preset, id) ?? id
}

/** the vendor retired this id and named no successor */
export const isRetiredChatModel = (preset: string | undefined, id: string, baseURL?: string) =>
  (baseURL === undefined || isOfficialVendorURL(preset, baseURL)) && retiredChatModel(preset, id) === null
/** t186u: a model list as the vendor serves it today: retired ids dropped, renamed ones rewritten (vendor-scoped; relays keep theirs) */
export const currentChatModels = (preset: string | undefined, ids: readonly string[], baseURL?: string): string[] => [
  ...new Set(ids.filter((id) => !isRetiredChatModel(preset, id, baseURL)).map((id) => rewriteModelId(id, preset, baseURL))),
]

/**
 * Migrate a saved model list: rewrite retired ids, keep the enabled flag, drop duplicates after
 * rewrite. When at least one id was rewritten and the connection uses a known preset, also add any
 * current preset models that are still missing (so MiniMax users see M3 alongside M3.1-Flash).
 */
export function migrateModelList<M extends { id: string; enabled: boolean; contextWindow?: number }>(
  models: M[],
  presetId?: string,
  baseURL?: string,
): { models: Array<{ id: string; enabled: boolean; contextWindow?: number }>; changed: boolean } {
  const official = baseURL === undefined || isOfficialVendorURL(presetId, baseURL)
  const out: Array<{ id: string; enabled: boolean; contextWindow?: number }> = []
  const byId = new Map<string, { id: string; enabled: boolean; contextWindow?: number }>()
  let changed = false
  for (const m of models) {
    if (official && isRetiredChatModel(presetId, m.id, baseURL)) {
      changed = true
      continue
    }
    const id = official ? rewriteModelId(m.id, presetId, baseURL) : m.id
    if (id !== m.id) changed = true
    const prev = byId.get(id)
    if (prev) {
      if (m.enabled && !prev.enabled) {
        prev.enabled = true
        changed = true
      }
      if (m.contextWindow && !prev.contextWindow) prev.contextWindow = m.contextWindow
      continue
    }
    const row = { id, enabled: m.enabled !== false, ...(typeof m.contextWindow === 'number' && m.contextWindow > 0 ? { contextWindow: m.contextWindow } : {}) }
    byId.set(id, row)
    out.push(row)
  }
  const preset = official && presetId ? presetById(presetId) : undefined
  if (changed && preset && !preset.local && preset.models.length) {
    for (const id of preset.models) {
      if (byId.has(id)) continue
      const row = { id, enabled: true }
      byId.set(id, row)
      out.push(row)
      changed = true
    }
  }
  return { models: out, changed }
}

export function presetById(id: string | undefined): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id)
}

/** Trim, drop trailing slashes; returns undefined when it isn't an http(s) URL. */
export function normalizeBaseURL(raw: string): string | undefined {
  const s = raw.trim().replace(/\/+$/, '')
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    if (u.username || u.password) return undefined
    return s
  } catch {
    return undefined
  }
}

/**
 * `@ai-sdk/anthropic` appends `/messages` directly to `baseURL` (unlike `@anthropic-ai/sdk` / Claude Code where
 * `ANTHROPIC_BASE_URL=https://relay.example.com` appends `/v1/messages`). Add `/v1` when given a bare origin.
 */
export function anthropicBaseURL(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const clean = normalizeBaseURL(raw)
  if (!clean) return raw
  try {
    const u = new URL(clean)
    if (u.pathname === '' || u.pathname === '/') return `${u.origin}/v1`
  } catch {}
  return clean
}

/** True for loopback hosts (local servers may run without a key). */
export function isLocalURL(url: string): boolean {
  try {
    const h = new URL(url).hostname
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1'
  } catch {
    return false
  }
}

/** Allowed single model id: letters, digits and `. : / @ + - _` (1–160 chars; no whitespace, wildcards like `*`, or control chars). */
export const MODEL_ID_RE = /^[\w.:/@+-]{1,160}$/

/** True when `id` is a valid single model id (not a wildcard routing pattern like `gemini-2.5-flash-thinking-*`, blank, or malformed). */
export function isValidModelId(id: unknown): boolean {
  return typeof id === 'string' && MODEL_ID_RE.test(id)
}

/** The model-list request for a protocol: URL + headers (the key goes only into headers). */
export function modelsRequest(protocol: ConnectionProtocol, baseURL: string, key?: string): { url: string; headers: Record<string, string> } {
  const base = baseURL.replace(/\/+$/, '')
  if (protocol === 'anthropic') return { url: `${base}/models?limit=100`, headers: { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) } }
  if (protocol === 'gemini') return { url: `${base}/models?pageSize=200`, headers: key ? { 'x-goog-api-key': key } : {} }
  return { url: `${base}/models`, headers: key ? { authorization: `Bearer ${key}` } : {} }
}

/** Model ids out of a model-list response (OpenAI/Anthropic `data[].id`, Gemini `models[].name`, Ollama `models[].model`). Skips deprecated, wildcard, and malformed entries. */
export function parseModelList(protocol: ConnectionProtocol, body: unknown): string[] {
  const b = body as any
  const ids: string[] = []
  const add = (raw: unknown) => {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (isValidModelId(id)) ids.push(id)
  }
  if (protocol === 'gemini' && Array.isArray(b?.models)) {
    for (const m of b.models) {
      if (isDeprecatedListEntry(m)) continue
      if (Array.isArray(m?.supportedGenerationMethods) && !m.supportedGenerationMethods.includes('generateContent')) continue
      if (typeof m?.name === 'string') add(m.name.trim().replace(/^models\//, ''))
    }
  } else if (Array.isArray(b?.data)) {
    for (const m of b.data) if (!isDeprecatedListEntry(m)) add(m?.id)
  } else if (Array.isArray(b?.models)) {
    for (const m of b.models) {
      if (isDeprecatedListEntry(m)) continue
      add(typeof m?.model === 'string' ? m.model : m?.name)
    }
  } else if (Array.isArray(b)) {
    for (const m of b) if (!isDeprecatedListEntry(m)) add(m?.id)
  }
  return [...new Set(ids)].sort((x, y) => x.localeCompare(y))
}

/** "••••abcd" style hint for a key: only the last 4 characters, and none for short keys. */
export function keyHint(key: string): string {
  const k = key.trim()
  if (k.length < 12) return '••••'
  return `••••${k.slice(-4)}`
}

/* BL-282: which connections are served by a local model server (pure: the renderer imports this file) */
const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[?f[cd][0-9a-f]{2}:[0-9a-f:]*\]?|\[?fe80:[0-9a-f:]*\]?|[\w.-]+\.(local|lan|home|internal|intranet|localdomain|home\.arpa)|[a-z0-9-]+|host\.docker\.internal)$/i

/** a connection served by a model server on this machine or the LAN: the Ollama / LM Studio presets, a private or .local/.lan address, a bare host name */
export function isLocalConnection(c: { preset?: string; baseURL?: string } | undefined): boolean {
  if (!c) return false
  if (c.preset === 'ollama' || c.preset === 'lmstudio') return true
  if (!c.baseURL) return false
  try {
    const u = new URL(c.baseURL)
    return PRIVATE_HOST.test(u.hostname) || u.port === '11434'
  } catch {
    return false
  }
}

/** true for a loopback base URL (same machine: upload size does not matter) */
export function isLoopbackURL(url: string | undefined): boolean {
  try {
    const h = new URL(url ?? '').hostname
    return /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal)$/i.test(h)
  } catch {
    return false
  }
}

/**
 * BL-282b: how a connection is deployed. 'self-hosted' = the user's own model server (Ollama, vLLM, SGLang,
 * LM Studio, llama.cpp, Xinference… on this machine, the LAN or a server on the internet, also behind a
 * one-api/new-api relay); 'cloud' = an official vendor API. Saved per connection; absent = decide automatically.
 */
export type DeployMode = 'auto' | 'self-hosted' | 'cloud'
export const DEPLOY_MODES: DeployMode[] = ['auto', 'self-hosted', 'cloud']

/** hosts of official cloud model APIs (and big hosted inference platforms): never self-hosted in auto mode */
const CLOUD_HOST =
  /(^|\.)(deepseek\.com|aliyuncs\.com|alibabacloud\.com|bigmodel\.cn|z\.ai|moonshot\.(cn|ai)|minimaxi?\.(com|chat|io)|openrouter\.ai|openai\.com|azure\.com|anthropic\.com|claude\.ai|googleapis\.com|x\.ai|groq\.com|together\.(xyz|ai)|fireworks\.ai|siliconflow\.(cn|com)|volces\.com|volcengine\.com|baidubce\.com|tencentcloudapi\.com|hunyuan\.cloud\.tencent\.com|mistral\.ai|perplexity\.ai|cohere\.(ai|com)|deepinfra\.com|novita\.ai|sambanova\.ai|cerebras\.ai|lingyiwanwu\.com|01\.ai|stepfun\.com|baichuan-ai\.com|xf-yun\.com|sensenova\.cn|ppinfra\.com|modelscope\.cn|infini-ai\.com|nvidia\.com|huggingface\.co|github\.ai|amazonaws\.com|cloudflare\.com|hyperbolic\.xyz|nebius\.(ai|com)|ai\.azure\.com|chatglm\.cn|xiaomimimo\.com)$/i

export interface DeployInfo {
  selfHosted: boolean
  /** why: the saved choice, a local preset, a LAN address, an official cloud host, a custom endpoint */
  reason: 'setting' | 'local-preset' | 'lan' | 'cloud-host' | 'cloud-preset' | 'cloud-model' | 'native-protocol' | 'custom-endpoint'
}

/**
 * BL-282b: is this connection (for this model) a self-hosted model server?
 * The saved `deploy` choice wins; otherwise: Ollama / LM Studio presets, LAN / localhost addresses,
 * plain-HTTP public IP literals, and servers probed as Ollama/vLLM/SGLang/LM Studio/llama.cpp/Xinference are;
 * public `https://` internet domains (including third-party OpenAI-compatible API relays) stay cloud unless
 * the user picks `deploy: 'self-hosted'` or the server probe detects a self-hosted engine.
 */
export function deployInfo(c: { preset?: string; baseURL?: string; protocol?: string; deploy?: DeployMode | string; serverKind?: string } | undefined, _model?: string): DeployInfo {
  if (!c) return { selfHosted: false, reason: 'cloud-host' }
  if (c.deploy === 'self-hosted') return { selfHosted: true, reason: 'setting' }
  if (c.deploy === 'cloud') return { selfHosted: false, reason: 'setting' }
  if (c.preset === 'ollama' || c.preset === 'lmstudio') return { selfHosted: true, reason: 'local-preset' }
  if (isLocalConnection(c)) return { selfHosted: true, reason: 'lan' }
  if (c.serverKind && c.serverKind !== 'unknown') return { selfHosted: true, reason: 'custom-endpoint' }
  let u: URL
  try {
    u = new URL(c.baseURL ?? '')
  } catch {
    return { selfHosted: false, reason: 'cloud-host' }
  }
  if (CLOUD_HOST.test(u.hostname)) return { selfHosted: false, reason: 'cloud-host' }
  if (c.protocol && c.protocol !== 'openai-chat') return { selfHosted: false, reason: 'native-protocol' }
  const preset = presetById(c.preset)
  // an official preset whose URL was pointed at a proxy still talks to that vendor
  if (preset && preset.id !== 'custom' && !preset.local) return { selfHosted: false, reason: 'cloud-preset' }
  if (u.protocol === 'http:' && /^(\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\])$/i.test(u.hostname)) return { selfHosted: true, reason: 'custom-endpoint' }
  return { selfHosted: false, reason: 'cloud-host' }
}

/** True when a custom OpenAI-compatible endpoint may be a remote self-hosted engine worth probing once. */
export function mayProbeSelfHosted(c: { preset?: string; baseURL?: string; protocol?: string; deploy?: DeployMode | string } | undefined): boolean {
  if (!c || c.deploy === 'cloud') return false
  if (c.protocol && c.protocol !== 'openai-chat') return false
  const preset = presetById(c.preset)
  if (preset && preset.id !== 'custom' && !preset.local) return false
  try {
    return !CLOUD_HOST.test(new URL(c.baseURL ?? '').hostname)
  } catch {
    return false
  }
}

export const isSelfHosted = (c: Parameters<typeof deployInfo>[0], model?: string): boolean => deployInfo(c, model).selfHosted

/** an Ollama server (its own thinking switch: reasoning_effort "none"): the preset, or a generic connection on port 11434 */
export function isOllamaConnection(c: { preset?: string; baseURL?: string; protocol?: string; serverKind?: string }): boolean {
  if (c.preset === 'ollama') return true
  if (c.protocol && c.protocol !== 'openai-chat') return false
  // BL-282b: detected from the server itself (any host or port)
  if (c.serverKind) return c.serverKind === 'ollama' 
  if (c.protocol && c.protocol !== 'openai-chat') return false
  if (c.preset && c.preset !== 'custom') return false
  try {
    return new URL(c.baseURL ?? '').port === '11434'
  } catch {
    return false
  }
}
