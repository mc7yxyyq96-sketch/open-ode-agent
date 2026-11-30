/**
 * Local masking model proxy (`ode proxy`): an OpenAI-compatible (optionally Anthropic-compatible) HTTP endpoint for
 * external tools on this machine, e.g. GEPA or OpenEvolve written in Python. Their model calls would otherwise leave
 * without masking and outside the outbound allowlist (the in-process guard does not cover other processes).
 *
 * - listens on 127.0.0.1 only; requests from other addresses, or with a Host header that is not loopback
 *   (DNS rebinding), are refused
 * - every request needs the random token (`Authorization: Bearer <token>` or `x-api-key`), compared in constant time
 * - prompts are masked (脱敏) before they are forwarded; the provider endpoint must pass the outbound allowlist
 * - placeholders in the answer are put back by default (`restorePlaceholders: false` keeps them)
 * - nothing about a request's content is logged or stored; each request gets its own placeholder table
 * - off by default (settings `proxy.enabled`), a managed policy can forbid it (`proxy.allowed: false`)
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { generateText, streamText, type LanguageModel, type ModelMessage } from 'ai'
import { REDACTION_KINDS } from '../enterprise/config'
import { assertRemoteAllowed, EgressBlockedError, type EgressPolicyMatcher } from '../enterprise/egress'
import { Redactor, type RedactorOptions } from '../enterprise/redaction'

export const PROXY_HOST = '127.0.0.1'
export const PROXY_DEFAULT_PORT = 11435
export const PROXY_MAX_BODY = 8 * 1024 * 1024

export interface ProxyModel {
  model: LanguageModel
  /** the id reported back (`provider/model`) */
  id: string
  /** the provider endpoint (checked against the outbound allowlist before each request) */
  baseURL?: string
}

export interface LocalProxyOptions {
  /** only 127.0.0.1 (also accepted: 'localhost'); anything else throws */
  host?: string
  /** 0 = any free port */
  port?: number
  /** default: 32 random bytes, base64url */
  token?: string
  /** the configured model for a requested name (undefined = the default); throw to refuse */
  resolveModel: (name: string | undefined) => ProxyModel
  /** model names listed by GET /v1/models */
  models?: string[]
  /** masking setup (dictionary terms, internal domains); default: every kind */
  redaction?: RedactorOptions
  /** put the original values back into answers (default true) */
  restorePlaceholders?: boolean
  /** also serve POST /v1/messages (Anthropic-compatible; default false) */
  anthropic?: boolean
  /** allowlist matcher (default: the process-wide one) */
  egress?: EgressPolicyMatcher
}

export interface LocalProxy {
  url: string
  port: number
  token: string
  close(): Promise<void>
}

export const newProxyToken = () => randomBytes(32).toString('base64url')

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
export const isLoopbackRemote = (a: string | undefined) => !!a && (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || /^127\./.test(a) || /^::ffff:127\./.test(a))

/** the Host header names this machine (blocks DNS rebinding from a web page) */
export function isLoopbackHostHeader(h: string | undefined): boolean {
  if (!h) return false
  const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.replace(/:\d+$/, '')
  return LOOPBACK_HOSTS.has(name.toLowerCase())
}

export function tokenMatches(req: Pick<http.IncomingMessage, 'headers'>, token: string): boolean {
  const auth = req.headers.authorization
  const given = typeof auth === 'string' && /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : ''
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly type = 'invalid_request_error',
  ) {
    super(message)
  }
}

const textOf = (c: unknown): string => {
  if (typeof c === 'string') return c
  if (Array.isArray(c))
    return c
      .map((p: any) => {
        if (p?.type === 'text' && typeof p.text === 'string') return p.text
        throw new HttpError(400, 'only text content is supported')
      })
      .join('')
  if (c == null) return ''
  throw new HttpError(400, 'message content must be text')
}

export interface ChatRequest {
  model?: string
  system?: string
  messages: ModelMessage[]
  stream: boolean
  maxOutputTokens?: number
  temperature?: number
  topP?: number
  stopSequences?: string[]
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const stops = (v: unknown) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 4) : undefined)

/** OpenAI `/v1/chat/completions` body → one masked request (system messages are joined). */
export function parseOpenAIChat(b: any, r: Redactor): ChatRequest {
  if (!b || typeof b !== 'object' || !Array.isArray(b.messages) || !b.messages.length) throw new HttpError(400, 'messages must be a non-empty list')
  if (Array.isArray(b.tools) && b.tools.length) throw new HttpError(400, 'tools are not supported by the local proxy')
  const system: string[] = []
  const messages: ModelMessage[] = []
  for (const m of b.messages) {
    const t = r.mask(textOf(m?.content))
    if (m?.role === 'system' || m?.role === 'developer') system.push(t)
    else if (m?.role === 'user' || m?.role === 'assistant') messages.push({ role: m.role, content: t })
    else throw new HttpError(400, `role "${String(m?.role)}" is not supported`)
  }
  if (!messages.length) throw new HttpError(400, 'at least one user message is needed')
  const max = num(b.max_completion_tokens) ?? num(b.max_tokens)
  return {
    ...(typeof b.model === 'string' ? { model: b.model } : {}),
    ...(system.length ? { system: system.join('\n\n') } : {}),
    messages,
    stream: b.stream === true,
    ...(max ? { maxOutputTokens: Math.floor(max) } : {}),
    ...(num(b.temperature) !== undefined ? { temperature: num(b.temperature) } : {}),
    ...(num(b.top_p) !== undefined ? { topP: num(b.top_p) } : {}),
    ...(stops(b.stop) ? { stopSequences: stops(b.stop) } : {}),
  }
}

/** Anthropic `/v1/messages` body → one masked request. */
export function parseAnthropicMessages(b: any, r: Redactor): ChatRequest {
  if (!b || typeof b !== 'object' || !Array.isArray(b.messages) || !b.messages.length) throw new HttpError(400, 'messages must be a non-empty list')
  if (Array.isArray(b.tools) && b.tools.length) throw new HttpError(400, 'tools are not supported by the local proxy')
  const messages: ModelMessage[] = b.messages.map((m: any) => {
    if (m?.role !== 'user' && m?.role !== 'assistant') throw new HttpError(400, `role "${String(m?.role)}" is not supported`)
    return { role: m.role, content: r.mask(textOf(m.content)) }
  })
  const system = b.system === undefined ? undefined : r.mask(textOf(b.system))
  return {
    ...(typeof b.model === 'string' ? { model: b.model } : {}),
    ...(system ? { system } : {}),
    messages,
    stream: b.stream === true,
    ...(num(b.max_tokens) ? { maxOutputTokens: Math.floor(num(b.max_tokens)!) } : {}),
    ...(num(b.temperature) !== undefined ? { temperature: num(b.temperature) } : {}),
    ...(num(b.top_p) !== undefined ? { topP: num(b.top_p) } : {}),
    ...(stops(b.stop_sequences) ? { stopSequences: stops(b.stop_sequences) } : {}),
  }
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of req) {
    n += (c as Buffer).length
    if (n > PROXY_MAX_BODY) throw new HttpError(413, 'request body too large')
    chunks.push(c as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw new HttpError(400, 'body must be JSON')
  }
}

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  const s = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(s) })
  res.end(s)
}

const finishOf = (r: string | undefined) => (r === 'length' ? 'length' : r === 'content-filter' ? 'content_filter' : 'stop')

export async function startLocalProxy(o: LocalProxyOptions): Promise<LocalProxy> {
  const host = o.host ?? PROXY_HOST
  if (host !== PROXY_HOST && host !== 'localhost') throw new Error(`The local proxy only listens on ${PROXY_HOST}.`)
  const token = o.token ?? newProxyToken()
  if (token.length < 16) throw new Error('The proxy token must be at least 16 characters.')
  const restore = o.restorePlaceholders !== false
  const newRedactor = () => new Redactor({ kinds: [...REDACTION_KINDS], ...o.redaction })

  const prepare = async (name: string | undefined) => {
    let m: ProxyModel
    try {
      m = o.resolveModel(name)
    } catch (e) {
      throw new HttpError(400, `model not available: ${(e as Error).message}`)
    }
    if (m.baseURL) await assertRemoteAllowed(m.baseURL, o.egress)
    return m
  }

  const run = async (req: ChatRequest, r: Redactor) => {
    const m = await prepare(req.model)
    const common = {
      model: m.model,
      ...(req.system ? { system: req.system } : {}),
      messages: req.messages,
      maxRetries: 1,
      ...(req.maxOutputTokens ? { maxOutputTokens: req.maxOutputTokens } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.topP !== undefined ? { topP: req.topP } : {}),
      ...(req.stopSequences ? { stopSequences: req.stopSequences } : {}),
    }
    const out = (s: string) => (restore ? r.unmask(s) : s)
    return { m, common, out }
  }

  async function openai(req: http.IncomingMessage, res: http.ServerResponse) {
    const r = newRedactor()
    const parsed = parseOpenAIChat(await readBody(req), r)
    const { m, common, out } = await run(parsed, r)
    const id = `chatcmpl-${randomBytes(8).toString('hex')}`
    const created = Math.floor(Date.now() / 1000)
    if (!parsed.stream) {
      const g = await generateText(common)
      return send(res, 200, {
        id,
        object: 'chat.completion',
        created,
        model: m.id,
        choices: [{ index: 0, message: { role: 'assistant', content: out(g.text) }, finish_reason: finishOf(g.finishReason) }],
        usage: { prompt_tokens: g.usage.inputTokens ?? 0, completion_tokens: g.usage.outputTokens ?? 0, total_tokens: (g.usage.inputTokens ?? 0) + (g.usage.outputTokens ?? 0) },
      })
    }
    const s = streamText(common)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: m.id, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    chunk({ role: 'assistant', content: '' })
    const st = restore ? r.stream() : { push: (d: string) => d, flush: () => '' }
    for await (const d of s.textStream) {
      const t = st.push(d)
      if (t) chunk({ content: t })
    }
    const rest = st.flush()
    if (rest) chunk({ content: rest })
    chunk({}, finishOf(await s.finishReason))
    res.end('data: [DONE]\n\n')
  }

  async function anthropic(req: http.IncomingMessage, res: http.ServerResponse) {
    const r = newRedactor()
    const parsed = parseAnthropicMessages(await readBody(req), r)
    const { m, common, out } = await run(parsed, r)
    const id = `msg_${randomBytes(8).toString('hex')}`
    const stopReason = (f: string | undefined) => (f === 'length' ? 'max_tokens' : 'end_turn')
    if (!parsed.stream) {
      const g = await generateText(common)
      return send(res, 200, { id, type: 'message', role: 'assistant', model: m.id, content: [{ type: 'text', text: out(g.text) }], stop_reason: stopReason(g.finishReason), stop_sequence: null, usage: { input_tokens: g.usage.inputTokens ?? 0, output_tokens: g.usage.outputTokens ?? 0 } })
    }
    const s = streamText(common)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    const ev = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    ev('message_start', { message: { id, type: 'message', role: 'assistant', model: m.id, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } })
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    const st = restore ? r.stream() : { push: (d: string) => d, flush: () => '' }
    for await (const d of s.textStream) {
      const t = st.push(d)
      if (t) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } })
    }
    const rest = st.flush()
    if (rest) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: rest } })
    ev('content_block_stop', { index: 0 })
    ev('message_delta', { delta: { stop_reason: stopReason(await s.finishReason) }, usage: { output_tokens: (await s.usage).outputTokens ?? 0 } })
    ev('message_stop', {})
    res.end()
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLoopbackRemote(req.socket.remoteAddress)) throw new HttpError(403, 'only this computer may use the proxy', 'permission_error')
      if (!isLoopbackHostHeader(req.headers.host)) throw new HttpError(403, 'Host must be 127.0.0.1 or localhost', 'permission_error')
      if (!tokenMatches(req, token)) throw new HttpError(401, 'missing or wrong proxy token', 'authentication_error')
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const p = url.pathname.replace(/\/+$/, '')
      if (req.method === 'GET' && p === '/v1/models') return send(res, 200, { object: 'list', data: (o.models ?? []).map((id) => ({ id, object: 'model', owned_by: 'ode-proxy' })) })
      if (req.method === 'POST' && p === '/v1/chat/completions') return await openai(req, res)
      if (req.method === 'POST' && p === '/v1/messages' && o.anthropic) return await anthropic(req, res)
      throw new HttpError(404, 'not found')
    } catch (e) {
      const err = e instanceof HttpError ? e : e instanceof EgressBlockedError ? new HttpError(403, 'blocked by the outbound allowlist', 'permission_error') : new HttpError(502, 'the model call failed', 'api_error')
      if (res.headersSent) return void res.end()
      // the error text never echoes the request
      send(res, err.status, { error: { message: err.message, type: err.type } })
    }
  })
  server.headersTimeout = 30_000
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(o.port ?? 0, PROXY_HOST, () => (server.off('error', reject), resolve()))
  })
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://${PROXY_HOST}:${port}`,
    port,
    token,
    close: () => new Promise<void>((resolve) => (server.closeAllConnections?.(), server.close(() => resolve()))),
  }
}
