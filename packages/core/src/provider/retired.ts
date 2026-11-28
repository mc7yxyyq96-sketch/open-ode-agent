/**
 * Chat models the vendor has retired or deprecated (checked against the vendors' deprecation pages and model lists, 2026-11-10).
 * Scoped by preset: a relay or local server that still serves an old id is left alone; the official endpoints are
 * not. `null` = no successor (the id is dropped). Saved picks and lists are moved to the successor, and live model
 * lists never show these ids.
 *
 * Sources: Anthropic model-deprecations (Sonnet 4.5 retires 2026-11-30 → Sonnet 5.5; Opus 4/4.1, Sonnet 4, 3.x
 * retired); OpenAI deprecations (gpt-5 / -mini / -nano / -pro, o3 → GPT-5.6 Sol / Terra / Luna, shutdown 2026-12-11;
 * gpt-4o / gpt-4.1 snapshots → gpt-6-luna); DeepSeek updates (deepseek-chat / -reasoner gone 2026-07-24,
 * deepseek-v4-flash* retired 2026-09-10 → deepseek-flash); Gemini deprecations (2.5 Pro / Flash reroute 2026-12-01 to
 * 3.8 Flash / 3.5 Flash-Lite; 3.5 / 3.7 Flash route to 3.6 / 3.8 Flash); Moonshot model list (kimi-k2*, k2.5,
 * moonshot-v1*, kimi-latest deprecated); Zhipu (GLM-4.5 family superseded).
 */
export const RETIRED_CHAT_MODELS: Readonly<Record<string, Readonly<Record<string, string | null>>>> = {
  deepseek: {
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash',
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-v4-flash-vision-exp': 'deepseek-flash',
    'deepseek-coder': 'deepseek-flash',
  },
  anthropic: {
    'claude-sonnet-4-5': 'claude-sonnet-5-5',
    'claude-sonnet-4': 'claude-sonnet-5-5',
    'claude-sonnet-4-0': 'claude-sonnet-5-5',
    'claude-3-7-sonnet': 'claude-sonnet-5-5',
    'claude-3-7-sonnet-latest': 'claude-sonnet-5-5',
    'claude-3-5-sonnet': 'claude-sonnet-5-5',
    'claude-3-5-sonnet-latest': 'claude-sonnet-5-5',
    'claude-opus-4-1': 'claude-opus-4-8',
    'claude-opus-4': 'claude-opus-4-8',
    'claude-opus-4-0': 'claude-opus-4-8',
    'claude-3-opus': 'claude-opus-4-8',
    'claude-3-opus-latest': 'claude-opus-4-8',
    'claude-3-5-haiku': 'claude-haiku-5-5',
    'claude-3-5-haiku-latest': 'claude-haiku-5-5',
    'claude-3-haiku': 'claude-haiku-5-5',
    'claude-mythos-preview': null,
  },
  openai: {
    'gpt-5': 'gpt-5.6-sol',
    'gpt-5-mini': 'gpt-5.6-terra',
    'gpt-5-nano': 'gpt-5.6-luna',
    'gpt-5-pro': 'gpt-5.6-sol',
    o3: 'gpt-5.6-sol',
    'o3-pro': 'gpt-5.6-sol',
    'gpt-4.1': 'gpt-6-luna',
    'gpt-4.1-mini': 'gpt-6-luna',
    'gpt-4o': 'gpt-6-luna',
    'gpt-4o-mini': 'gpt-6-luna',
    'gpt-4-turbo': 'gpt-6-luna',
    'gpt-4': 'gpt-6-luna',
    'gpt-3.5-turbo': 'gpt-6-luna',
    'chatgpt-4o-latest': 'gpt-6-luna',
    // 2026-10-01 deprecations (shutdown 2027-04-01) and the 2025–2026 shutdowns
    'gpt-5.1': 'gpt-6.1-sol',
    'gpt-5.3-codex': 'gpt-6.1-sol',
    'gpt-5.4-nano': 'gpt-6-luna',
    'gpt-4.1-nano': 'gpt-6-luna',
    'gpt-4.5-preview': 'gpt-6.1-sol',
    o1: 'gpt-6.1-sol',
    'o1-pro': 'gpt-6.1-sol',
    'o1-mini': 'gpt-6-luna',
    'o1-preview': 'gpt-6.1-sol',
    'o3-mini': 'gpt-6-luna',
    'o4-mini': 'gpt-6-luna',
    'o3-deep-research': 'gpt-6.1-sol',
    'o4-mini-deep-research': 'gpt-6.1-sol',
    'codex-mini-latest': 'gpt-6.1-sol',
    'gpt-5-codex': 'gpt-6.1-sol',
    'gpt-5.1-codex': 'gpt-6.1-sol',
    'gpt-5.1-codex-max': 'gpt-6.1-sol',
    'gpt-5.1-codex-mini': 'gpt-6-luna',
    'gpt-5.2-codex': 'gpt-6.1-sol',
    'gpt-5-chat-latest': 'gpt-6.1-sol',
    'gpt-5.1-chat-latest': 'gpt-6.1-sol',
    'gpt-5.2-chat-latest': 'gpt-6.1-sol',
    'gpt-5.3-chat-latest': 'gpt-6.1-sol',
    'computer-use-preview': 'gpt-6.1-sol',
  },
  gemini: {
    'gemini-2.5-pro': 'gemini-3.8-flash',
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.0-flash': 'gemini-3.6-flash',
    'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite',
    'gemini-1.5-pro': 'gemini-3.8-flash',
    'gemini-1.5-flash': 'gemini-3.5-flash-lite',
    'gemini-3.5-flash': 'gemini-3.6-flash',
    'gemini-3.7-flash': 'gemini-3.8-flash',
    'gemini-3.1-flash-lite': 'gemini-3.5-flash-lite',
    'gemini-3-flash-preview': 'gemini-3.6-flash',
  },
  kimi: {
    'kimi-k2-0905-preview': 'kimi-k3.1-pro',
    'kimi-k2-0711-preview': 'kimi-k3.1-pro',
    'kimi-k2-turbo-preview': 'kimi-k3.1-pro-highspeed',
    'kimi-k2-thinking': 'kimi-k3.1-pro',
    'kimi-k2-thinking-turbo': 'kimi-k3.1-pro-highspeed',
    'kimi-k2.5': 'kimi-k3.1-pro',
    'kimi-latest': 'kimi-k3.1-pro',
    'kimi-thinking-preview': 'kimi-k3.1-pro',
    'moonshot-v1-8k': 'kimi-k3.1-pro',
    'moonshot-v1-32k': 'kimi-k3.1-pro',
    'moonshot-v1-128k': 'kimi-k3.1-pro',
    'moonshot-v1-auto': 'kimi-k3.1-pro',
    'moonshot-v1-8k-vision-preview': 'kimi-k3.1-pro',
    'moonshot-v1-32k-vision-preview': 'kimi-k3.1-pro',
    'moonshot-v1-128k-vision-preview': 'kimi-k3.1-pro',
  },
  // Zhipu: only what it shut down (GLM-4.5-Flash, 2026-01-30; requests now route to GLM-4.7-Flash). The rest of
  // GLM-4.5 / GLM-4 is superseded but still served, so it stays listed (see SUPERSEDED_CHAT_MODELS).
  glm: {
    'glm-4.5-flash': 'glm-5.3-flash',
  },
  // Alibaba Model Studio retirements (2026-10-10 notices); DeepSeek / GLM / Kimi ids it hosted went with them
  qwen: {
    'qwen3-coder-plus': 'qwen3.8-max',
    'qwen3-coder-next': 'qwen3-coder-flash',
    'qwen3-coder-480b-a35b-instruct': 'qwen3-coder-flash',
    'qwen3-coder-30b-a3b-instruct': 'qwen3-coder-flash',
    'qwen-coder-plus': 'qwen3-coder-flash',
    'qwen-coder-turbo': 'qwen3-coder-flash',
    'qwen3-max': 'qwen3.8-max',
    'qwen3-max-preview': 'qwen3.8-max',
    'qwen3.6-max-preview': 'qwen3.8-max',
    'qwen-turbo': 'qwen-flash',
    'qwq-plus': 'qwen3.8-max',
    'qwen-math-turbo': 'qwen3.8-flash',
    'qwen-vl-max': null,
    'qwen-vl-plus': null,
    'qvq-max': null,
    'qvq-plus': null,
    'qwen3-vl-flash': null,
    'qwen3-235b-a22b': null,
    'qwen3-30b-a3b': null,
    'qwen3-32b': null,
    'qwen3-14b': null,
    'qwen3-8b': null,
    'qwen3-next-80b-a3b-instruct': null,
    'qwen3-next-80b-a3b-thinking': null,
    'deepseek-r1': 'deepseek-v4-pro',
    'deepseek-v3': 'deepseek-v4-pro',
    'deepseek-v3.1': 'deepseek-v4-pro',
    'deepseek-v3.2': 'deepseek-v4-pro',
    'deepseek-v3.2-exp': 'deepseek-v4-pro',
    'glm-4.5': 'glm-5.3',
    'glm-4.6': 'glm-5.3',
    'glm-4.7': 'glm-5.3',
    'kimi-k2-thinking': 'kimi-k3.1-pro',
    'Moonshot-Kimi-K2-Instruct': 'kimi-k3.1-pro',
  },
  // MiniMax model list: M2 / M2.1 / M2.5 / M2.7 (and -highspeed) retired; the API routes them to M3.1 Flash
  minimax: {
    'MiniMax-M2': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.1': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.1-highspeed': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.5': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.5-highspeed': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.7': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.7-highspeed': 'MiniMax-M3.1-Flash',
    'M2-her': 'MiniMax-M3.1-Flash',
  },
}

/**
 * Superseded but still served by the vendor: listed as usual (never hidden or rewritten), with the newer model to
 * suggest. Retired (above) means the vendor shut it down.
 */
export const SUPERSEDED_CHAT_MODELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  glm: {
    'glm-4.5': 'glm-5.3',
    'glm-4.5-x': 'glm-5.3',
    'glm-4.5-air': 'glm-5.3-flash',
    'glm-4.5-airx': 'glm-5.3-flash',
    'glm-4': 'glm-5.3',
    'glm-4-plus': 'glm-5.3',
    'glm-4-air': 'glm-5.3-flash',
    'glm-4-airx': 'glm-5.3-flash',
    'glm-4-flash': 'glm-5.3-flash',
  },
}

/** the newer model a still-served one was superseded by (undefined = current or unknown) */
export const supersededChatModel = (preset: string | undefined, id: string): string | undefined => (preset ? SUPERSEDED_CHAT_MODELS[preset]?.[id] : undefined)

/** dated snapshots follow their alias (claude-sonnet-4-5-20250929, gpt-5-2025-08-07, gemini-2.5-flash-preview-09-2025) */
const undated = (id: string) => id.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '').replace(/-preview-\d{2}-\d{4}$/, '').replace(/-preview-\d{2}-\d{2}$/, '')

/** the preset's table for an id (dated snapshots too): undefined = not retired, null = retired without successor */
export function retiredChatModel(preset: string | undefined, id: string): string | null | undefined {
  const t = preset ? RETIRED_CHAT_MODELS[preset] : undefined
  if (!t) return undefined
  if (id in t) return t[id]
  const u = undated(id)
  if (u !== id && u in t) return t[u]
  // Gemini previews of a retired family (gemini-2.5-flash-preview-…) and 1.x / 2.x ids in general
  if (preset === 'gemini' && /^gemini-(1\.|2\.)/.test(id) && !/^gemini-2\.5-flash-lite$/.test(id)) return /pro/.test(id) ? 'gemini-3.8-flash' : 'gemini-3.5-flash-lite'
  return undefined
}

/** list entries the vendor marks as deprecated / shut down / offline (OpenAI-style, Gemini-style, relays) */
export function isDeprecatedListEntry(m: any): boolean {
  if (!m || typeof m !== 'object') return false
  if (m.deprecated === true || m.is_deprecated === true || m.retired === true) return true
  const st = typeof m.status === 'string' ? m.status.toLowerCase() : typeof m.state === 'string' ? m.state.toLowerCase() : ''
  if (/^(deprecated|retired|offline|shutdown|shut_down|sunset|disabled|unavailable)$/.test(st)) return true
  for (const k of ['shutdown_date', 'deprecation_date', 'sunset_date', 'retirement_date', 'deprecated_at']) {
    const v = m[k]
    if (v === undefined || v === null || v === '') continue
    // a scheduled shutdown counts: the vendor already deprecated it
    return true
  }
  return false
}
