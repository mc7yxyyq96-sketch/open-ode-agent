/**
 * BL-052: vendor quirks for saved connections (Qwen, GLM, Kimi, Gemini, Anthropic, OpenAI, DeepSeek).
 * Pure data + helpers (no node imports): the server reports thinking levels per connection from here,
 * and the model factories turn a ThinkingLevel into each vendor's own request fields.
 *
 * Reasoning history: the agent loop keeps every assistant turn's reasoning (with the provider's
 * signatures in `providerOptions`), so tool-call follow-ups always carry what each vendor needs:
 * `reasoning_content` for OpenAI-compatible thinking models (DeepSeek, Kimi, GLM, Qwen), thinking
 * block signatures for Anthropic, `thoughtSignature` on Gemini function calls. Earlier turns' reasoning
 * is sent too; vendors without "preserved thinking" turned on ignore it, so we never switch that on
 * (it would bill the old thinking again).
 */
import { isOllamaConnection, isSelfHosted, type ConnectionProtocol } from './presets'

/** Shown as 不思考 / 低 / 中 / 高 / 超高 / 极高 (Off / Low / Medium / High / Extra high / Max). */
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** Every level, in order. */
export const THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
/** Adaptive reasoning models that always think and support xhigh + max (GPT-6 adaptive, Claude 5.x / Fable). */
export const FIVE_NO_OFF_LEVELS: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
/** Vendors whose effort scale has no separate "medium" / "xhigh" (DeepSeek, Gemini 2.5 budgets). */
export const FOUR_LEVELS: ThinkingLevel[] = ['off', 'low', 'high', 'max']

/**
 * OpenAI-style effort names (an upstream's `supported_efforts`) as levels, in order.
 * none → off, minimal/low → low, medium, high, xhigh, max.
 */
export function levelsFromEfforts(efforts: readonly string[] | undefined): ThinkingLevel[] | undefined {
  if (!Array.isArray(efforts)) return undefined
  const got = new Set(efforts.map(effortLevel).filter((l): l is ThinkingLevel => !!l))
  return THINKING_LEVELS.filter((l) => got.has(l))
}

export function effortLevel(e: string | undefined): ThinkingLevel | undefined {
  switch (e) {
    case 'none':
    case 'off':
      return 'off'
    case 'minimal':
    case 'low':
      return 'low'
    case 'medium':
      return 'medium'
    case 'high':
      return 'high'
    case 'xhigh':
      return 'xhigh'
    case 'max':
      return 'max'
    default:
      return undefined
  }
}


/**
 * BL-282: 'ollama' = an Ollama server (reasoning_effort, "none" turns thinking off); 'local' = another
 * self-hosted OpenAI-compatible server (BL-282b: vLLM, SGLang, LM Studio, llama.cpp, Xinference, a relay in
 * front of them; on this machine, the LAN or the internet): thinking off via the chat template's enable_thinking.
 */
export type VendorId = 'deepseek' | 'qwen' | 'glm' | 'kimi' | 'gemini' | 'anthropic' | 'openai' | 'openrouter' | 'ollama' | 'local' | 'generic'

/** OpenRouter model ids are `<vendor>/<model>`: the routed vendor's model limits apply. */
const ROUTED_VENDOR: Record<string, VendorId> = {
  anthropic: 'anthropic',
  google: 'gemini',
  'z-ai': 'glm',
  zhipu: 'glm',
  moonshotai: 'kimi',
  qwen: 'qwen',
  openai: 'openai',
  deepseek: 'deepseek',
}

/** Infer a vendor's thinking capability profile from a bare or `<vendor>/<model>` id on custom OpenAI-chat relays. */
export function inferVendorFromModel(model: string | undefined): VendorId | undefined {
  if (!model) return undefined
  const trimmed = model.trim().toLowerCase()
  if (!trimmed) return undefined
  const slash = trimmed.indexOf('/')
  if (slash > 0) {
    const routed = ROUTED_VENDOR[trimmed.slice(0, slash)]
    if (routed) return routed
  }
  const bare = slash >= 0 ? trimmed.slice(slash + 1) : trimmed
  if (/^(?:gpt-[56789]|gpt-\d{2}|o[134](?:-|$)|codex-)/.test(bare)) return 'openai'
  if (/^claude-/.test(bare)) return 'anthropic'
  if (/^(?:models\/)?gemini-/.test(bare)) return 'gemini'
  if (/^(?:qwen|qwq)/.test(bare)) return 'qwen'
  if (/^deepseek/.test(bare)) return 'deepseek'
  if (/^glm-/.test(bare)) return 'glm'
  if (/^(?:kimi-|moonshot-)/.test(bare)) return 'kimi'
  return undefined
}

/** Which vendor's quirks apply to a connection: the wire protocol first, then the preset (or model id on custom relays). */
export function vendorOf(c: { preset?: string; protocol: ConnectionProtocol; baseURL?: string; deploy?: string; serverKind?: string }, model?: string): VendorId {
  if (c.protocol === 'gemini') return 'gemini'
  if (c.protocol === 'anthropic') return 'anthropic'
  if (c.protocol === 'openai-responses') return 'openai'
  switch (c.preset) {
    case 'deepseek':
    case 'qwen':
    case 'glm':
    case 'kimi':
    case 'openrouter':
      return c.preset
    case 'openai':
    case 'anthropic':
    case 'gemini':
      return inferVendorFromModel(model) ?? c.preset
    default:
      if (isOllamaConnection(c)) return 'ollama'
      // BL-282b: any self-hosted OpenAI-compatible server (the request wrapper drops knobs a server refuses)
      if (c.protocol === 'openai-chat' && isSelfHosted(c, model)) return 'local'
      if (c.protocol === 'openai-chat' && (!c.preset || c.preset === 'custom')) {
        const inferred = inferVendorFromModel(model)
        if (inferred) return inferred
      }
      return 'generic'
  }
}

/**
 * Thinking levels a vendor accepts (empty = no control; the API default is used).
 * BL-052b: with a model id, per-model limits apply (models that always think hide "off", Gemini 3 has
 * only low/high, old Claude models have no thinking, OpenRouter follows the routed model's vendor).
 */
export function vendorThinkingLevels(v: VendorId, model?: string): ThinkingLevel[] {
  const base = baseLevels(v)
  if (!model || !base.length) return base
  return modelLevels(v, model.trim().toLowerCase()) ?? base
}

function baseLevels(v: VendorId): ThinkingLevel[] {
  switch (v) {
    case 'deepseek':
    case 'gemini':
      // DeepSeek's efforts are high/max (low runs as high); Gemini 2.5 takes budgets
      return FOUR_LEVELS
    case 'qwen':
    case 'anthropic':
    case 'openai':
    case 'openrouter':
      return THINKING_LEVELS
    case 'ollama':
      // Ollama /v1 knows none/low/medium/high
      return ['off', 'low', 'medium', 'high']
    case 'local':
      // on/off through the chat template (Qwen, DeepSeek, GLM templates read enable_thinking)
      return ['off', 'high']
    case 'glm':
    case 'kimi':
      // on/off only (effort controls exist on a few newer models; the default effort is used)
      return ['off', 'high']
    default:
      return []
  }
}

/** Gemini 3 and later (and the moving "-latest" aliases) take a thinkingLevel, not a budget. */
export function isGemini3(model: string): boolean {
  const m = model.toLowerCase().replace(/^.*\//, '').replace(/^models\//, '')
  if (/^gemini-(flash|pro|flash-lite)-latest$/.test(m)) return true
  const v = /^gemini-(\d+)/.exec(m)
  return !!v && Number(v[1]) >= 3
}

function modelLevels(v: VendorId, m: string): ThinkingLevel[] | undefined {
  const bare = m.replace(/^.*\//, '')
  switch (v) {
    case 'glm':
      // GLM-5.x always reasons
      return /(^|\/)glm-5/.test(m) ? ['high'] : undefined
    case 'kimi':
      // coding/thinking variants can't switch thinking off
      return /kimi-k2\.7-code|kimi-k2[\w.-]*thinking/.test(m) ? ['high'] : undefined
    case 'gemini':
      if (isGemini3(m)) return ['low', 'high']
      // 2.5 Pro has a minimum budget (128 tokens): thinking can't be turned off
      return /gemini-2\.5-pro/.test(m) ? ['low', 'high', 'max'] : undefined
    case 'openai':
      // Non-reasoning GPT-3 / GPT-4 / -chat models take no reasoning effort
      if (/^(?:gpt-[34](?:o|[.-]|$)|chatgpt-|gpt-\d+-chat(?:-|$))/.test(bare)) return []
      if (/^o[134](?:-|$)/.test(bare)) return ['low', 'medium', 'high']
      // GPT-6 none-capable variants & GPT-5.1–5.9 support all 6 levels (off..max)
      if (/^(?:gpt-6-(?:sol|luna)(?:-|$)|gpt-6\.1-terra(?:-|$)|gpt-5\.[1-9](?:[.-]|$))/.test(bare)) return THINKING_LEVELS
      // Other GPT-6+ adaptive models always think and expose 5 levels (low/medium/high/xhigh/max)
      if (/^gpt-(?:[6-9]|\d{2,})(?:[.-]|$)/.test(bare)) return FIVE_NO_OFF_LEVELS
      // Original GPT-5.0 family tops out at high
      if (/^gpt-5(?:-|$)/.test(bare)) return ['off', 'low', 'medium', 'high']
      return undefined
    case 'anthropic':
      // Claude 3 / 3.5 models have no extended thinking (3.7 does)
      if (/claude-3-(?!7)|claude-3\.5|claude-(instant|2)/.test(bare)) return []
      // Claude 5.x & Fable adaptive models reject disabled thinking and support low/medium/high/xhigh/max
      if (/claude-(?:(?:sonnet|opus|haiku)-5|5(?:[.-]|$)|fable)/.test(bare)) return FIVE_NO_OFF_LEVELS
      return undefined
    case 'openrouter': {
      const slash = m.indexOf('/')
      const routed = slash > 0 ? ROUTED_VENDOR[m.slice(0, slash)] : undefined
      if (!routed) return undefined
      return vendorThinkingLevels(routed, m.slice(slash + 1))
    }
    default:
      return undefined
  }
}

const ORDER: ThinkingLevel[] = THINKING_LEVELS

/**
 * BL-052b: the level actually sent for a model. A level the model doesn't take moves to the nearest one it
 * does ("max" → "high" on Gemini 3); "off" on a model that always thinks means "send nothing" (API default).
 */
export function effectiveThinking(v: VendorId, model: string | undefined, level: ThinkingLevel | undefined): ThinkingLevel | undefined {
  if (!level) return undefined
  const levels = vendorThinkingLevels(v, model)
  if (levels.includes(level)) return level
  if (level === 'off') return undefined
  const on = levels.filter((l) => l !== 'off')
  if (!on.length) return undefined
  const want = ORDER.indexOf(level)
  // nearest; a tie goes to the higher level (medium → high when a vendor has low/high only)
  return on.reduce((best, l) => {
    const d = Math.abs(ORDER.indexOf(l) - want) - Math.abs(ORDER.indexOf(best) - want)
    return d < 0 || (d === 0 && ORDER.indexOf(l) > ORDER.indexOf(best)) ? l : best
  })
}

/** Thinking budget (tokens) for vendors that take one in the body (Qwen); undefined = model maximum. */
export const QWEN_THINKING_BUDGET: Record<Exclude<ThinkingLevel, 'off'>, number | undefined> = {
  low: 2048,
  medium: 4096,
  high: 8192,
  xhigh: 16384,
  max: undefined,
}

/**
 * Extra Chat Completions body fields for an OpenAI-compatible vendor at a thinking level
 * (undefined level = send nothing, the API default applies).
 */
export function thinkingBodyFields(v: VendorId, level: ThinkingLevel | undefined, model?: string): Record<string, unknown> | undefined {
  level = effectiveThinking(v, model, level)
  if (!level) return undefined
  const on = level !== 'off'
  switch (v) {
    case 'deepseek':
      return on ? { thinking: { type: 'enabled' }, reasoning_effort: level } : { thinking: { type: 'disabled' } }
    case 'qwen': {
      if (!on) return { enable_thinking: false }
      const budget = QWEN_THINKING_BUDGET[level as Exclude<ThinkingLevel, 'off'>]
      return { enable_thinking: true, ...(budget ? { thinking_budget: budget } : {}) }
    }
    case 'glm':
    case 'kimi':
      return { thinking: { type: on ? 'enabled' : 'disabled' } }
    case 'openai':
    case 'anthropic':
      return { reasoning_effort: on ? level : 'none' }
    case 'gemini':
      // OpenAI-compatible Gemini endpoints accept reasoning_effort none/low/medium/high
      return { reasoning_effort: on ? (level === 'max' || level === 'xhigh' ? 'high' : level) : 'none' }
    case 'ollama':
      // Ollama /v1: "none" = think false; older servers know low/medium/high only, so xhigh/max go as high
      return { reasoning_effort: on ? (level === 'max' || level === 'xhigh' ? 'high' : level) : 'none' }
    case 'local':
      // "on" is the template default: send nothing
      return on ? undefined : { chat_template_kwargs: { enable_thinking: false } }
    case 'openrouter':
      // OpenRouter's unified field; it maps effort onto each routed vendor ("none" turns reasoning off)
      return { reasoning: { effort: on ? level : 'none' } }
    default:
      return undefined
  }
}

/** The AI SDK's standard `reasoning` call option for native protocols (Anthropic, Gemini, OpenAI Responses). */
export type SdkReasoning = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export function sdkReasoningFor(v: VendorId, level: ThinkingLevel | undefined, model?: string): SdkReasoning | undefined {
  if (v !== 'anthropic' && v !== 'gemini' && v !== 'openai') return undefined
  level = effectiveThinking(v, model, level)
  if (!level) return undefined
  // Gemini 3 gets an explicit thinkingLevel in provider options instead (see below)
  if (v === 'gemini' && model && isGemini3(model)) return undefined
  if (level === 'off') return 'none'
  // Claude 4.6 adaptive models map 'xhigh' to 'max' with a warning in @ai-sdk/anthropic; send 'max' cleanly
  if (v === 'anthropic' && level === 'xhigh' && model && /claude-(?:sonnet|opus)-4[.-]6/i.test(model)) return 'max'
  return level
}

/** Whether an OpenAI Responses model supports `reasoning` / `reasoningSummary` (matches `@ai-sdk/openai` `isReasoningModel`). */
export function isOpenAIReasoningModel(model: string | undefined): boolean {
  if (!model) return false
  const id = model.trim()
  if (/^o\d+(?:-|$)/.test(id)) return true
  const gpt = /^gpt-(\d+)(?:\.(\d+))?(?:-(.+))?$/.exec(id)
  if (!gpt) return false
  const major = Number(gpt[1])
  const minor = gpt[2] === undefined ? undefined : Number(gpt[2])
  const variant = gpt[3]
  const isChatModel = minor === undefined && (variant?.startsWith('chat') ?? false)
  return major >= 5 && !isChatModel
}

/** Provider options merged into every call for a native protocol at a thinking level. */
export function thinkingProviderOptions(v: VendorId, level: ThinkingLevel | undefined, model?: string): Record<string, Record<string, unknown>> | undefined {
  if (v === 'openai') {
    const eff = effectiveThinking(v, model, level)
    const wantsSummary = isOpenAIReasoningModel(model) && level !== 'off' && eff !== 'off'
    return { openai: { store: false, ...(wantsSummary ? { reasoningSummary: 'auto' } : {}) } }
  }
  if (v !== 'gemini') return undefined
  level = effectiveThinking(v, model, level)
  if (!level || level === 'off') return undefined
  // Gemini 3: thinkingLevel low/high (no budget, can't be turned off)
  if (model && isGemini3(model)) return { google: { thinkingConfig: { thinkingLevel: level === 'low' ? 'low' : 'high', includeThoughts: true } } }
  // Gemini only streams thought summaries when asked; without them the thinking block stays empty
  return { google: { thinkingConfig: { includeThoughts: true } } }
}

/** Merge provider metadata/options objects one namespace deep (later wins inside a namespace). */
export function mergeProviderMeta(
  a: Record<string, Record<string, unknown>> | undefined,
  b: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> | undefined {
  if (!b || !Object.keys(b).length) return a
  if (!a) return { ...b }
  const out: Record<string, Record<string, unknown>> = { ...a }
  for (const [ns, v] of Object.entries(b)) out[ns] = { ...(out[ns] ?? {}), ...(v ?? {}) }
  return out
}

/** Strip internal `providerOptions.agent` keys (`thinking`, `sessionId`, …) so AI SDKs never see them. */
export function stripInternalAgentOptions<T extends Record<string, unknown> | undefined>(
  providerOptions: T,
  namespace = 'agent',
): T {
  if (!providerOptions || !(namespace in providerOptions)) return providerOptions
  const { [namespace]: _ours, ...rest } = providerOptions
  return (Object.keys(rest).length ? rest : undefined) as T
}

/**
 * BL-052b: Anthropic prompt caching. Marks up to three cache breakpoints on a call's prompt: the system
 * prompt (which also covers the tool definitions before it) and the last two conversation messages, so
 * each agent step reads the previous step's prefix from the cache and writes the new tail.
 * Messages that already carry a cacheControl keep theirs. Returns a new prompt array.
 */
export const ANTHROPIC_CACHE = { anthropic: { cacheControl: { type: 'ephemeral' } } } as const

export function withCacheBreakpoints<M extends { role: string; providerOptions?: Record<string, Record<string, unknown>> }>(prompt: M[]): M[] {
  if (!Array.isArray(prompt) || !prompt.length) return prompt
  const marks = new Set<number>()
  let lastSystem = -1
  for (let i = 0; i < prompt.length; i++) if (prompt[i]!.role === 'system') lastSystem = i
  if (lastSystem >= 0) marks.add(lastSystem)
  let tail = 0
  for (let i = prompt.length - 1; i >= 0 && tail < 2; i--) {
    if (prompt[i]!.role === 'system') continue
    marks.add(i)
    tail++
  }
  return prompt.map((m, i) => {
    if (!marks.has(i)) return m
    const a = m.providerOptions?.anthropic as Record<string, unknown> | undefined
    if (a && (a.cacheControl || a.cache_control)) return m
    return { ...m, providerOptions: mergeProviderMeta(m.providerOptions, ANTHROPIC_CACHE as unknown as Record<string, Record<string, unknown>>) }
  })
}
