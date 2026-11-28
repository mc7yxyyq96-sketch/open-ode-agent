/**
 * BL-282b: self-hosted OpenAI-compatible model servers (Ollama, vLLM, SGLang, LM Studio, llama.cpp,
 * Xinference, or a one-api/new-api relay in front of them), on this machine, the LAN or the internet.
 *
 * - `probeServer`: what server it is and the context length it was started with (cached).
 * - `selfHostedFetch`: request wrapper that sends the thinking-off switches the server understands,
 *   retries once without a switch the server refuses (400/422) and remembers that per connection,
 *   and falls back to Qwen3's `/no_think` when the switches are refused or ignored.
 */

import { BoundedMap } from './bounded-map'

export type ServerKind = 'ollama' | 'vllm' | 'sglang' | 'lmstudio' | 'llamacpp' | 'xinference' | 'unknown'

export interface ServerInfo {
  kind: ServerKind
  /** context length the server runs the model with (tokens), when the server says */
  contextWindow?: number
  /** where contextWindow came from, for the UI */
  contextSource?: string
}

type Fetch = typeof globalThis.fetch

const PROBE_TIMEOUT_MS = 3000
const PROBE_TTL_MS = 10 * 60_000
const PROBE_FAIL_TTL_MS = 2 * 60_000
/** most servers/models kept per process (BL-340a: bounded, least recently used goes first) */
export const MAX_CACHED_SERVERS = 64
const probes = new BoundedMap<string, { at: number; ttl: number; info: Promise<ServerInfo> }>(MAX_CACHED_SERVERS)

/** server root: the base URL without a trailing /v1 (Ollama, llama.cpp and LM Studio APIs live there) */
export function serverRoot(baseURL: string): string {
  return baseURL.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

const posInt = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n >= 256 && n <= 50_000_000 ? Math.floor(n) : undefined
}

async function getJSON(f: Fetch, url: string, key: string | undefined, init?: { method?: string; body?: string }): Promise<any> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), PROBE_TIMEOUT_MS)
  try {
    const r = await f(url, {
      method: init?.method ?? 'GET',
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      ...(init?.body ? { body: init.body } : {}),
      signal: ctl.signal,
    })
    if (!r.ok) return undefined
    return await r.json().catch(() => undefined)
  } catch {
    return undefined
  } finally {
    clearTimeout(t)
  }
}

/** server kind from /v1/models `owned_by` (each server writes its own name there) */
export function kindFromModels(list: any): ServerKind {
  const items: any[] = Array.isArray(list?.data) ? list.data : []
  const owners = items.map((m) => String(m?.owned_by ?? '').toLowerCase())
  if (owners.some((o) => o === 'vllm')) return 'vllm'
  if (owners.some((o) => o === 'sglang')) return 'sglang'
  if (owners.some((o) => o === 'llamacpp' || o === 'llama.cpp')) return 'llamacpp'
  if (owners.some((o) => o === 'xinference')) return 'xinference'
  if (owners.some((o) => o === 'library') && items.some((m) => m?.object === 'model')) return 'ollama'
  if (owners.some((o) => o === 'organization_owner')) return 'lmstudio'
  return 'unknown'
}

/** context length of `model` in a /v1/models answer (vLLM/SGLang: max_model_len; others: context_length …) */
export function contextFromModels(list: any, model: string): number | undefined {
  const items: any[] = Array.isArray(list?.data) ? list.data : []
  const m = items.find((x) => x?.id === model) ?? (items.length === 1 ? items[0] : undefined)
  if (!m) return undefined
  return posInt(m.max_model_len) ?? posInt(m.context_length) ?? posInt(m.context_window) ?? posInt(m.max_context_length) ?? posInt(m.meta?.n_ctx_train)
}

/** Ollama /api/show: the num_ctx the model was configured with (Modelfile parameters) */
export function ollamaShowContext(show: any): number | undefined {
  const params = typeof show?.parameters === 'string' ? show.parameters : ''
  const m = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(params)
  return m ? posInt(m[1]) : undefined
}

/**
 * What server is behind a connection and the context length it runs `model` with. Never throws:
 * an unreachable or unknown server gives { kind: 'unknown' }. Cached per base URL + model.
 */
export function probeServer(c: { baseURL: string; key?: string }, model: string, o: { fetch?: Fetch; now?: () => number; fresh?: boolean } = {}): Promise<ServerInfo> {
  const now = (o.now ?? Date.now)()
  const k = `${c.baseURL}\n${model}`
  const hit = probes.get(k)
  if (hit && !o.fresh && now - hit.at < hit.ttl) return hit.info
  const entry = { at: now, ttl: PROBE_TTL_MS, info: Promise.resolve<ServerInfo>({ kind: 'unknown' }) }
  entry.info = runProbe(o.fetch ?? globalThis.fetch, c, model).then((info) => {
    if (info.kind === 'unknown' && !info.contextWindow) entry.ttl = PROBE_FAIL_TTL_MS
    return info
  })
  probes.set(k, entry)
  return entry.info
}

/** drop cached probes (tests, or after a connection's URL changed) */
export function clearServerProbes(): void {
  probes.clear()
}

async function runProbe(f: Fetch, c: { baseURL: string; key?: string }, model: string): Promise<ServerInfo> {
  const base = c.baseURL.replace(/\/+$/, '')
  const root = serverRoot(base)
  const [list, version] = await Promise.all([getJSON(f, `${base}/models`, c.key), getJSON(f, `${root}/api/version`, c.key)])
  let kind = kindFromModels(list)
  if (typeof version?.version === 'string' && (kind === 'unknown' || kind === 'ollama')) kind = 'ollama'
  let ctx = contextFromModels(list, model)
  let source = ctx ? `${kind === 'unknown' ? 'server' : kind} /v1/models` : undefined
  if (kind === 'ollama') {
    // the model as loaded now (its real num_ctx), else the Modelfile's num_ctx
    const ps = await getJSON(f, `${root}/api/ps`, c.key)
    const running = (Array.isArray(ps?.models) ? ps.models : []).find((m: any) => m?.name === model || m?.model === model)
    ctx = posInt(running?.context_length)
    source = ctx ? 'Ollama /api/ps' : undefined
    if (!ctx) {
      ctx = ollamaShowContext(await getJSON(f, `${root}/api/show`, c.key, { method: 'POST', body: JSON.stringify({ model }) }))
      source = ctx ? 'Ollama /api/show' : undefined
    }
  }
  if (!ctx && (kind === 'llamacpp' || kind === 'unknown')) {
    const props = await getJSON(f, `${root}/props`, c.key)
    const n = posInt(props?.default_generation_settings?.n_ctx) ?? posInt(props?.n_ctx)
    if (n) {
      ctx = n
      kind = 'llamacpp'
      source = 'llama.cpp /props'
    }
  }
  if (!ctx && (kind === 'lmstudio' || kind === 'unknown')) {
    const v0 = await getJSON(f, `${root}/api/v0/models`, c.key)
    const items: any[] = Array.isArray(v0?.data) ? v0.data : []
    const m = items.find((x) => x?.id === model)
    const n = posInt(m?.loaded_context_length) ?? posInt(m?.max_context_length)
    if (items.length) kind = 'lmstudio'
    if (n) {
      ctx = n
      source = 'LM Studio /api/v0/models'
    }
  }
  return { kind, ...(ctx ? { contextWindow: ctx, contextSource: source } : {}) }
}

/* ---------------- thinking switches ---------------- */

/** request fields that switch thinking on/off on some server; a server may refuse any of them */
export const THINKING_KNOBS = ['chat_template_kwargs', 'enable_thinking', 'reasoning_effort', 'think'] as const
type Knob = (typeof THINKING_KNOBS)[number]

interface ConnMemory {
  /** knobs this server refused with a 400 */
  refused: Set<Knob>
  /** thinking-off knobs were accepted but the reply still had reasoning */
  ignored: boolean
}
const memory = new BoundedMap<string, ConnMemory>(MAX_CACHED_SERVERS)
const mem = (k: string): ConnMemory => {
  let m = memory.get(k)
  if (!m) memory.set(k, (m = { refused: new Set(), ignored: false }))
  return m
}

/** what this process learned about a connection's thinking switches (UI, tests) */
export function thinkingKnobMemory(key: string): { refused: string[]; ignored: boolean } {
  const m = memory.get(key)
  return { refused: m ? [...m.refused] : [], ignored: !!m?.ignored }
}
export function clearThinkingKnobMemory(): void {
  memory.clear()
}

/** Qwen3 hybrid-thinking models understand `/no_think` in the user message (not -Instruct/-Thinking-2507 variants) */
export function isQwen3Hybrid(model: string): boolean {
  const id = model.toLowerCase()
  return /qwen3/.test(id) && !/2507|instruct|thinking|coder|omni/.test(id)
}

const thinkingOff = (b: any): boolean =>
  b?.chat_template_kwargs?.enable_thinking === false || b?.enable_thinking === false || b?.reasoning_effort === 'none' || b?.think === false

/** add the switches a server of this kind reads (an unknown server or relay gets them all; refusals are dropped later) */
export function withKnobsFor(kind: ServerKind | undefined, body: any): any {
  if (!thinkingOff(body)) return body
  const b = { ...body }
  if (kind === 'ollama') {
    delete b.chat_template_kwargs
    delete b.enable_thinking
    b.reasoning_effort = 'none'
    b.think = false
  } else if (kind === 'vllm' || kind === 'sglang' || kind === 'lmstudio' || kind === 'llamacpp' || kind === 'xinference') {
    b.chat_template_kwargs = { ...(b.chat_template_kwargs ?? {}), enable_thinking: false }
    if (b.reasoning_effort === 'none') delete b.reasoning_effort
    delete b.think
    delete b.enable_thinking
  } else {
    // unknown server or relay: the template switch, the DashScope-style top-level one, Ollama's effort
    b.chat_template_kwargs = { ...(b.chat_template_kwargs ?? {}), enable_thinking: false }
    b.enable_thinking = false
    b.reasoning_effort = 'none'
  }
  return b
}

/** append ` /no_think` to the last user message (a copy) */
export function withNoThink(body: any): any {
  const msgs: any[] = Array.isArray(body?.messages) ? body.messages : []
  const i = msgs.map((m) => m?.role).lastIndexOf('user')
  if (i < 0) return body
  const m = msgs[i]
  let content = m.content
  if (typeof content === 'string') {
    if (content.includes('/no_think')) return body
    content = `${content} /no_think`
  } else if (Array.isArray(content)) {
    if (content.some((p: any) => typeof p?.text === 'string' && p.text.includes('/no_think'))) return body
    content = [...content, { type: 'text', text: '/no_think' }]
  } else return body
  const out = [...msgs]
  out[i] = { ...m, content }
  return { ...body, messages: out }
}

/** which of the knobs in `body` an error text names; all of them when it complains about unknown fields without naming one */
export function refusedKnobs(body: any, error: string): Knob[] {
  const sent = THINKING_KNOBS.filter((k) => body?.[k] !== undefined)
  if (!sent.length) return []
  const named = sent.filter((k) => error.includes(k))
  if (named.length) return named
  return /unknown|unrecogni[sz]ed|extra|not permitted|not allowed|unexpected|invalid|unsupported|additional propert/i.test(error) ? sent : []
}

const REASONING_SEEN = /"(reasoning_content|reasoning)"\s*:\s*"(?!")/

/**
 * fetch for a self-hosted openai-chat connection. `key` identifies the connection for what is
 * learned (refused / ignored switches); `kind` is the detected server kind (may still be unknown).
 */
export function selfHostedFetch(inner: Fetch, o: { key: string; model: string; kind: () => ServerKind | undefined }): Fetch {
  return (async (input: any, init?: any) => {
    if (!init || typeof init.body !== 'string' || (init.method && init.method.toUpperCase() !== 'POST')) return inner(input, init)
    let body: any
    try {
      body = JSON.parse(init.body)
    } catch {
      return inner(input, init)
    }
    if (!body || !Array.isArray(body.messages)) return inner(input, init)
    const m = mem(o.key)
    const off = thinkingOff(body)
    const hybrid = isQwen3Hybrid(String(body.model ?? o.model))
    const prepare = (b: any): any => {
      let x = withKnobsFor(o.kind(), b)
      for (const k of m.refused) delete x[k]
      if (off && hybrid && (m.ignored || !THINKING_KNOBS.some((k) => x[k] !== undefined))) x = withNoThink(x)
      return x
    }
    let sent = prepare(body)
    let r = await inner(input, { ...init, body: JSON.stringify(sent) })
    if ((r.status === 400 || r.status === 422) && THINKING_KNOBS.some((k) => sent[k] !== undefined)) {
      const text = await r.clone().text().catch(() => '')
      const bad = refusedKnobs(sent, text)
      if (bad.length) {
        for (const k of bad) m.refused.add(k)
        sent = prepare(body)
        r = await inner(input, { ...init, body: JSON.stringify(sent) })
        if (r.status === 400 || r.status === 422) {
          // refused again: when it names other switches, those are learned too (the next request is clean);
          // otherwise the switch was not the problem
          const more = THINKING_KNOBS.some((k) => sent[k] !== undefined) ? refusedKnobs(sent, await r.clone().text().catch(() => '')) : []
          if (more.length) for (const k of more) m.refused.add(k)
          else for (const k of bad) m.refused.delete(k)
        }
      }
    }
    if (off && r.ok && !m.ignored && r.body && THINKING_KNOBS.some((k) => sent[k] !== undefined)) return sniffReasoning(r, () => (m.ignored = true))
    return r
  }) as Fetch
}

/** pass the response through, calling `seen` when it carries reasoning text (the off switch was ignored) */
function sniffReasoning(r: Response, seen: () => void): Response {
  const dec = new TextDecoder()
  let tail = ''
  let done = false
  const t = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      ctl.enqueue(chunk)
      if (done) return
      const s = tail + dec.decode(chunk, { stream: true })
      if (REASONING_SEEN.test(s)) {
        done = true
        seen()
      }
      tail = s.slice(-64)
    },
  })
  return new Response(r.body!.pipeThrough(t), { status: r.status, statusText: r.statusText, headers: r.headers })
}
