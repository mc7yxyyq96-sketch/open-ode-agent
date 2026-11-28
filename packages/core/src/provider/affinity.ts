/**
 * BL-291: Smart privacy-preserving session affinity & sticky cache engine.
 *
 * - Derives non-reversible per-endpoint `aff_<32 hex>` keys (`SHA-256(scope + ":" + sessionId)`) so
 *   relays can pin a conversation to one upstream account/cache pool without ever seeing raw local
 *   session IDs or correlating sessions across different endpoints.
 * - Resolves sub-agent `parentId` chains (up to 4 hops) so parallel sub-agents reuse their parent
 *   chat's sticky upstream cache pool.
 * - Injects `x-session-affinity` + `x-conversation-id` headers and protocol-aware sticky body fields
 *   (`prompt_cache_key`, relay `conversationAffinity`, or Anthropic `metadata.user_id`), guarded by
 *   a bounded per-origin `400`/`422` unknown-field auto-strip & single-turn retry wrapper.
 */
import { createHash } from 'node:crypto'
import { BoundedMap } from './bounded-map'

type FetchInput = Parameters<typeof globalThis.fetch>[0]
type FetchHeaders = NonNullable<RequestInit['headers']>
import { normalizeBaseURL, type ConnectionProtocol } from './presets'

export const AFFINITY_KEY_PREFIX = 'aff_'
export const AFFINITY_HEADER = 'x-session-affinity'
export const CONVERSATION_HEADER = 'x-conversation-id'
export const MAX_AFFINITY_ORIGINS = 256

export const AFFINITY_BODY_FIELDS = ['prompt_cache_key', 'conversationAffinity', 'metadata.user_id'] as const
export type AffinityBodyField = (typeof AFFINITY_BODY_FIELDS)[number]

/**
 * Derive a privacy-preserving, non-reversible session affinity key scoped to a single endpoint/connection:
 * `'aff_' + sha256(scope + ':' + sessionId).slice(0, 32)`.
 */
export function deriveAffinityKey(scope: string, sessionId: string): string {
  const digest = createHash('sha256').update(`${scope}:${sessionId}`).digest('hex').slice(0, 32)
  return `${AFFINITY_KEY_PREFIX}${digest}`
}

/** Build a stable endpoint scope so distinct connections/URLs never share the same derived affinity key. */
export function affinityScopeOf(o: { id?: string; provider?: string; baseURL?: string; protocol?: string }): string {
  const who = (o.id || o.provider || 'provider').trim()
  const cleanUrl = o.baseURL ? (normalizeBaseURL(o.baseURL) ?? o.baseURL.trim()) : ''
  let endpoint = cleanUrl
  if (cleanUrl) {
    try {
      const u = new URL(cleanUrl)
      endpoint = `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`
    } catch {
      endpoint = cleanUrl.toLowerCase()
    }
  }
  return `${who}@${endpoint || o.protocol || 'default'}`
}

export interface ParentLookupStore {
  get(id: string): { meta?: { parentId?: string } } | undefined
}

/**
 * Walk `meta.parentId` up to `maxHops` (default 4) so child/grandchild sub-agents share their root
 * conversation's sticky upstream cache pool. Cycle-safe.
 */
export function resolveRootSessionId(store: ParentLookupStore | undefined, sessionId: string, maxHops = 4): string {
  if (!store || !sessionId) return sessionId
  let cur = sessionId
  const seen = new Set<string>([cur])
  for (let hop = 0; hop < maxHops; hop++) {
    const parentId = store.get(cur)?.meta?.parentId
    if (!parentId || seen.has(parentId)) break
    seen.add(parentId)
    cur = parentId
  }
  return cur
}

/** Return a new headers map carrying `x-session-affinity` and `x-conversation-id` (caller headers win if already set). */
export function withAffinityHeaders(
  existing: Record<string, string | undefined> | undefined,
  affKey: string,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...(existing ?? {}) }
  const lower = new Set(Object.keys(out).map((k) => k.toLowerCase()))
  if (!lower.has(AFFINITY_HEADER)) out[AFFINITY_HEADER] = affKey
  if (!lower.has(CONVERSATION_HEADER)) out[CONVERSATION_HEADER] = affKey
  return out
}

const STRICT_OFFICIAL_HOST_RE =
  /(^|\.)(openai\.com|openai\.azure\.com|ai\.azure\.com|deepseek\.com|anthropic\.com|claude\.ai|googleapis\.com|aliyuncs\.com|alibabacloud\.com|bigmodel\.cn|z\.ai|chatglm\.cn|moonshot\.(cn|ai)|minimaxi?\.(com|io|chat)|openrouter\.ai|x\.ai|groq\.com|mistral\.ai|cohere\.(ai|com)|together\.(xyz|ai)|fireworks\.ai)$/i

const STRICT_OFFICIAL_PRESETS = new Set([
  'openai',
  'deepseek',
  'anthropic',
  'gemini',
  'qwen',
  'glm',
  'kimi',
  'minimax',
  'openrouter',
])

/**
 * True when `urlOrBase` targets an official first-party cloud API host that rejects non-standard
 * relay fields like `conversationAffinity` (false for custom / third-party relay domains).
 */
export function isStrictOfficialAffinityHost(urlOrBase: string | undefined, preset?: string): boolean {
  if (!urlOrBase || !urlOrBase.trim()) return !preset || STRICT_OFFICIAL_PRESETS.has(preset)
  try {
    return STRICT_OFFICIAL_HOST_RE.test(new URL(urlOrBase).hostname)
  } catch {
    return false
  }
}

export interface AffinityRouteContext {
  protocol: ConnectionProtocol
  baseURL?: string
  preset?: string
  selfHosted?: boolean
}

/** Which JSON body fields session affinity injects for a given protocol/endpoint before any 400 fallback. */
export function plannedAffinityBodyFields(o: AffinityRouteContext): AffinityBodyField[] {
  if (o.selfHosted) return []
  if (o.protocol === 'anthropic') return ['metadata.user_id']
  if (o.protocol === 'openai-chat' || o.protocol === 'openai-responses') {
    const fields: AffinityBodyField[] = ['prompt_cache_key']
    if (!isStrictOfficialAffinityHost(o.baseURL, o.preset)) fields.push('conversationAffinity')
    return fields
  }
  return []
}

const rejectedByOrigin = new BoundedMap<string, Set<AffinityBodyField>>(MAX_AFFINITY_ORIGINS)

export function originKeyOf(urlOrBase: string | undefined): string {
  if (!urlOrBase) return ''
  try {
    return new URL(urlOrBase).origin.toLowerCase()
  } catch {
    return urlOrBase.trim().toLowerCase()
  }
}

function rememberRefused(originKey: string, fields: readonly AffinityBodyField[]): void {
  if (!originKey || !fields.length) return
  let set = rejectedByOrigin.get(originKey)
  if (!set) {
    set = new Set<AffinityBodyField>()
    rejectedByOrigin.set(originKey, set)
  }
  for (const f of fields) set.add(f)
}

/** Affinity body fields learned to be rejected (`400`/`422`) by a given URL or origin in this process. */
export function affinityMemoryForOrigin(urlOrOrigin: string | undefined): AffinityBodyField[] {
  const key = originKeyOf(urlOrOrigin)
  const set = key ? rejectedByOrigin.get(key) : undefined
  return set ? [...set] : []
}

/** Clear learned origin field rejections (for tests or connection resets). */
export function clearAffinityMemory(): void {
  rejectedByOrigin.clear()
}

const GENERIC_UNKNOWN_FIELD_RE =
  /extra_forbidden|unknown[\s_-]*(?:field|param|parameter|property|key)|unrecogni[sz]ed|additional\s+propert|unexpected\s+(?:field|property|parameter)|not\s+permitted/i

/**
 * Determine which injected affinity body field(s) a `400`/`422` error response complains about.
 * Returns `[]` for unrelated 400s (e.g. context length overflow) so they are never retried here.
 */
export function refusedAffinityFields(injected: readonly AffinityBodyField[], errorText: string): AffinityBodyField[] {
  if (!injected.length || !errorText) return []
  const named: AffinityBodyField[] = []
  if (injected.includes('conversationAffinity') && /conversationAffinity|conversation_affinity/i.test(errorText)) {
    named.push('conversationAffinity')
  }
  if (injected.includes('prompt_cache_key') && /prompt_cache_key|promptCacheKey/i.test(errorText)) {
    named.push('prompt_cache_key')
  }
  if (injected.includes('metadata.user_id') && /\buser_id\b|\bmetadata\b/i.test(errorText)) {
    named.push('metadata.user_id')
  }
  if (named.length) return named
  return GENERIC_UNKNOWN_FIELD_RE.test(errorText) ? [...injected] : []
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function requestUrlOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  if (input && typeof (input as { url?: unknown }).url === 'string') return (input as { url: string }).url
  return ''
}

function readHeader(headers: FetchHeaders | undefined, name: string): string | undefined {
  if (!headers) return undefined
  try {
    const v = new Headers(headers).get(name)?.trim()
    return v || undefined
  } catch {
    return undefined
  }
}

const MAX_SAME_ORIGIN_REDIRECTS = 3

async function sendSameOriginPost(
  f: typeof globalThis.fetch,
  input: FetchInput,
  init: RequestInit,
  originKey: string,
  bodyOverride?: string,
): Promise<{ res: Response; finalInput: FetchInput; crossOriginBlocked: boolean }> {
  let curInput: FetchInput = input
  let curUrl = requestUrlOf(input)
  const reqInit: RequestInit = {
    ...init,
    redirect: init.redirect ?? 'manual',
    ...(bodyOverride !== undefined ? { body: bodyOverride } : {}),
  }
  for (let hop = 0; hop <= MAX_SAME_ORIGIN_REDIRECTS; hop++) {
    const res = await f(curInput, reqInit)
    const resOrigin = res.url ? originKeyOf(res.url) : ''
    if (res.redirected || (resOrigin && originKey && resOrigin !== originKey)) {
      return { res, finalInput: curInput, crossOriginBlocked: true }
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')?.trim()
      if (!loc || !curUrl) return { res, finalInput: curInput, crossOriginBlocked: true }
      let nextUrl: string
      try {
        nextUrl = new URL(loc, curUrl).toString()
      } catch {
        return { res, finalInput: curInput, crossOriginBlocked: true }
      }
      if (originKey && originKeyOf(nextUrl) !== originKey) {
        throw new Error('Refusing cross-origin redirect on authenticated model request')
      }
      if (res.status !== 307 && res.status !== 308) {
        return { res, finalInput: curInput, crossOriginBlocked: true }
      }
      curInput = nextUrl
      curUrl = nextUrl
      continue
    }
    return { res, finalInput: curInput, crossOriginBlocked: false }
  }
  throw new Error('Too many redirects on model request')
}

/**
 * Wrap `fetch` so outbound model POST requests carrying `x-session-affinity` receive protocol-aware
 * sticky cache body fields, and transparently strip + retry once if an upstream returns `400`/`422`
 * for an unsupported field (remembering the origin in `BoundedMap` so later turns skip it immediately).
 * Never follows or replays credentials across cross-origin redirects.
 */
export function affinityFetch(inner: typeof globalThis.fetch | undefined, opts: AffinityRouteContext): typeof globalThis.fetch {
  return (async (input: FetchInput, init?: RequestInit) => {
    const f = inner ?? globalThis.fetch
    const method = (init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (method !== 'POST' || typeof init?.body !== 'string') return f(input, init)

    const targetUrl = requestUrlOf(input) || opts.baseURL || ''
    const originKey = originKeyOf(targetUrl)

    const affKey = readHeader(init.headers ?? (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined), AFFINITY_HEADER)
    if (!affKey) return (await sendSameOriginPost(f, input, init, originKey)).res

    let origBody: unknown
    try {
      origBody = JSON.parse(init.body)
    } catch {
      return (await sendSameOriginPost(f, input, init, originKey)).res
    }
    if (!isPlainObject(origBody)) return (await sendSameOriginPost(f, input, init, originKey)).res

    const knownRefused = originKey ? rejectedByOrigin.get(originKey) : undefined
    const candidates = plannedAffinityBodyFields({
      protocol: opts.protocol,
      baseURL: targetUrl || opts.baseURL,
      preset: opts.preset,
      selfHosted: opts.selfHosted,
    }).filter((field) => !knownRefused?.has(field))

    if (!candidates.length) return (await sendSameOriginPost(f, input, init, originKey)).res

    const buildBody = (skip: ReadonlySet<AffinityBodyField>): { body: Record<string, unknown>; injected: AffinityBodyField[] } => {
      const next: Record<string, unknown> = { ...origBody }
      const injected: AffinityBodyField[] = []
      if (candidates.includes('prompt_cache_key') && !skip.has('prompt_cache_key') && next.prompt_cache_key === undefined) {
        next.prompt_cache_key = affKey
        injected.push('prompt_cache_key')
      }
      if (candidates.includes('conversationAffinity') && !skip.has('conversationAffinity') && next.conversationAffinity === undefined) {
        next.conversationAffinity = affKey
        injected.push('conversationAffinity')
      }
      if (candidates.includes('metadata.user_id') && !skip.has('metadata.user_id')) {
        const meta = next.metadata
        if (meta === undefined || (isPlainObject(meta) && meta.user_id === undefined)) {
          next.metadata = { ...(isPlainObject(meta) ? meta : {}), user_id: affKey }
          injected.push('metadata.user_id')
        }
      }
      return { body: next, injected }
    }

    const skipped = new Set<AffinityBodyField>()
    let { body: sentBody, injected: activeInjected } = buildBody(skipped)
    if (!activeInjected.length) return (await sendSameOriginPost(f, input, init, originKey)).res

    let attempt = await sendSameOriginPost(f, input, init, originKey, JSON.stringify(sentBody))
    while (!attempt.crossOriginBlocked && (attempt.res.status === 400 || attempt.res.status === 422) && activeInjected.length > 0) {
      const errText = await attempt.res.clone().text().catch(() => '')
      const bad = refusedAffinityFields(activeInjected, errText)
      if (!bad.length) break
      rememberRefused(originKey, bad)
      for (const field of bad) skipped.add(field)
      const nextAttempt = buildBody(skipped)
      activeInjected = nextAttempt.injected
      attempt = await sendSameOriginPost(f, attempt.finalInput, init, originKey, JSON.stringify(nextAttempt.body))
    }
    return attempt.res
  }) as typeof globalThis.fetch
}
