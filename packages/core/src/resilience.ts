import {
  CONTEXT_TEXT,
  hideKeyEcho,
  modelProblem,
  OVERFLOW_CODE_RE,
  problemMessage,
  type ModelProblem,
} from './model-errors'

export {
  hideKeyEcho,
  keptModelLimit,
  modelProblem,
  overflowAdvice,
  overflowHandler,
  parseContextLimitFromError,
  type ModelProblem,
  type OnOverflow,
  type OverflowOutcome,
} from './model-errors'

/**
 * Stream resilience: which model-call failures are worth retrying, how long to wait, a per-session
 * retry budget, and a guard against a model stuck repeating the same tool call.
 */

export interface StreamSettings {
  /** retries per model call (default 4; 0 turns retrying off) */
  maxRetries?: number
  /** give up on a call that sends nothing for this long after the request (default 90 000 ms; 0 = off) */
  headerTimeoutMs?: number
  /** give up on a stream that goes quiet for this long between chunks (default 120 000 ms; 0 = off) */
  chunkTimeoutMs?: number
  /** at most this many retries per session within `retryWindowMs` (default 6 per 60 000 ms) */
  retryBudget?: number
  retryWindowMs?: number
  /** first backoff delay (default 1000 ms, doubled per attempt, plus jitter) */
  baseDelayMs?: number
  /** longest backoff delay (default 30 000 ms; a server's Retry-After is honoured up to 60 000 ms) */
  maxDelayMs?: number
  /**
   * when the retries run out in the middle of a turn that already did work (step 2+), wait this many more times
   * for the connection to come back before giving up (default 2; 0 = off)
   */
  resumeTries?: number
  /** first of those longer waits, doubled each time (default 20 000 ms → 20 s, 40 s) */
  resumeDelayMs?: number
}

export interface LoopGuardSettings {
  /** identical calls (same tool, same input, same result) in one turn before the model is told it is looping (default 3) */
  warnAt?: number
  /** identical calls before the turn stops (default 5) */
  stopAt?: number
}

export const STREAM_DEFAULTS: Required<StreamSettings> = {
  maxRetries: 4,
  headerTimeoutMs: 90_000,
  chunkTimeoutMs: 120_000,
  retryBudget: 6,
  retryWindowMs: 60_000,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
  resumeTries: 2,
  resumeDelayMs: 20_000,
}
export const LOOP_GUARD_DEFAULTS: Required<LoopGuardSettings> = { warnAt: 3, stopAt: 5 }
const MAX_RETRY_AFTER_MS = 60_000

export type RetryKind = 'rate_limit' | 'server' | 'network' | 'timeout'

export interface ClassifiedError {
  retryable: boolean
  kind?: RetryKind
  status?: number
  /** server-requested wait (Retry-After / retry-after-ms) */
  retryAfterMs?: number
  /** true when the call exceeded the model's context window (auto-compact and retry) */
  contextOverflow?: true
  /** upstream context window parsed from the error text, when present */
  contextLimit?: number
  /** short human-readable cause */
  message: string
  /** a refused request the user has to act on (context too long, out of credit, key not accepted) */
  problem?: ModelProblem
  /** the model's context length when the server named it (problem 'context') */
  limit?: number
}

/** thrown by the loop when a call sends nothing for too long */
export class StreamTimeoutError extends Error {
  constructor(
    readonly phase: 'header' | 'chunk',
    readonly ms: number,
  ) {
    super(phase === 'header' ? `No response from the model after ${Math.round(ms / 1000)}s` : `The model stream went quiet for ${Math.round(ms / 1000)}s`)
    this.name = 'StreamTimeoutError'
  }
}

const NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])
const NETWORK_TEXT = /socket hang up|other side closed|\bterminated\b|fetch failed|network error|connection (reset|closed|refused)|ECONNRESET|premature close/i

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  if (typeof (headers as any).get === 'function') return (headers as any).get(name) ?? undefined
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) if (k.toLowerCase() === name) return typeof v === 'string' ? v : undefined
  return undefined
}

/** Retry-After (seconds or HTTP date) / retry-after-ms, in ms; undefined when absent or unparseable */
export function parseRetryAfter(headers: unknown, now = Date.now()): number | undefined {
  const ms = headerValue(headers, 'retry-after-ms')
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms))
  const ra = headerValue(headers, 'retry-after')
  if (!ra) return undefined
  if (/^\s*\d+(\.\d+)?\s*$/.test(ra)) return Math.max(0, Number(ra) * 1000)
  const at = Date.parse(ra)
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined
}

/** walk `cause` / `lastError` (AI_RetryError) / `errors` links, outermost first */
function chain(e: unknown): any[] {
  const out: any[] = []
  let c: any = e
  while (c && typeof c === 'object' && out.length < 8 && !out.includes(c)) {
    out.push(c)
    c = c.lastError ?? c.cause ?? (Array.isArray(c.errors) ? c.errors[c.errors.length - 1] : undefined)
  }
  return out
}

const GENERIC_SDK_ERROR = /^(Failed to process (?:error|successful) response|Invalid JSON response|Unknown error|Bad Request|Unauthorized|Forbidden|Not Found|Method Not Allowed|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)$/i
const HTML_BODY_RE = /^\s*<(?:!doctype|html|head|body|title|h1\b)|<\/(?:html|body|head)>/i

function extractResponseBodyMessage(body: string, contentType: string | undefined, status: number | undefined): string | undefined {
  const trimmed = body.trim()
  if (!trimmed) return undefined
  if ((contentType && /text\/html/i.test(contentType)) || HTML_BODY_RE.test(trimmed)) {
    return `HTTP ${status ?? 'error'} (HTML page instead of JSON API — check /v1 in Base URL)`
  }
  try {
    const j = JSON.parse(trimmed) as any
    if (j && typeof j === 'object') {
      const errObj = j.error && typeof j.error === 'object' ? j.error : undefined
      const detail = Array.isArray(j.detail)
        ? j.detail.map((d: any) => (typeof d?.msg === 'string' ? d.msg.trim() : '')).filter(Boolean).join('; ')
        : typeof j.detail === 'string'
          ? j.detail
          : undefined
      const candidates = [
        errObj?.message,
        errObj?.msg,
        errObj?.detail,
        typeof j.error === 'string' ? j.error : undefined,
        j.message,
        j.msg,
        detail,
        j.error_description,
        errObj?.code != null ? String(errObj.code) : undefined,
        j.code != null ? String(j.code) : undefined,
      ]
      for (const c of candidates) if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 400)
    }
  } catch {
    return trimmed.replace(/\s+/g, ' ').slice(0, 240)
  }
  return undefined
}

function extractUpstreamCode(links: any[]): string | undefined {
  for (const l of links) {
    const code = l?.code ?? l?.error?.code ?? l?.data?.error?.code ?? l?.error?.type
    if (typeof code === 'string' && code.trim()) return code.trim()
    if (typeof l?.responseBody === 'string') {
      try {
        const j = JSON.parse(l.responseBody)
        const jc = j?.error?.code ?? j?.code ?? j?.error?.type
        if (typeof jc === 'string' && jc.trim()) return jc.trim()
      } catch {
        // non-JSON body
      }
    }
  }
  return undefined
}

/** Extract a concise, secret-redacted upstream error message from an SDK / relay error (inspecting `responseBody` on generic SDK failures). */
export function extractUpstreamErrorMessage(e: unknown): string {
  const links = chain(e)
  const api = links.find((l) => typeof l.statusCode === 'number' || typeof l.responseBody === 'string')
  const status: number | undefined = typeof api?.statusCode === 'number' ? api.statusCode : undefined
  const raw = typeof api?.message === 'string' ? api.message.trim() : typeof (e as any)?.message === 'string' ? (e as any).message.trim() : ''
  let out = raw
  if ((!raw || GENERIC_SDK_ERROR.test(raw)) && typeof api?.responseBody === 'string') {
    const fromBody = extractResponseBodyMessage(api.responseBody, headerValue(api.responseHeaders, 'content-type'), status)
    if (fromBody) out = fromBody
  }
  if (!out) out = status !== undefined ? `HTTP ${status}` : String(e ?? 'Unknown error')
  return hideKeyEcho(out)
}

/** True when an SDK / relay / SSE stream error indicates the prompt (+ max_tokens) exceeded the context window. */
export function isContextOverflowError(e: unknown, extractedMessage?: string): boolean {
  const code = extractUpstreamCode(chain(e))
  if (code && OVERFLOW_CODE_RE.test(code)) return true
  const text = extractedMessage ?? extractUpstreamErrorMessage(e)
  return CONTEXT_TEXT.test(text)
}

export function classifyStreamError(e: unknown): ClassifiedError {
  const links = chain(e)
  const timeout = links.find((l) => l instanceof StreamTimeoutError) as StreamTimeoutError | undefined
  if (timeout) return { retryable: true, kind: 'timeout', message: timeout.message }
  const api = links.find((l) => typeof l.statusCode === 'number')
  const status: number | undefined = api?.statusCode
  const net = links.find((l) => (typeof l.code === 'string' && NETWORK_CODES.has(l.code)) || (typeof l.message === 'string' && NETWORK_TEXT.test(l.message) && !(typeof l.statusCode === 'number')))
  // a 200 whose body broke off mid-stream (socket reset) is a network failure, not an HTTP one
  if (net && (status === undefined || status === 200)) {
    const why = hideKeyEcho(String(links.map((l) => l.code ?? '').find((c) => c) || (net.message as string)))
    return { retryable: true, kind: 'network', message: `Connection dropped (${why})` }
  }
  // Unwrap generic SDK errors via responseBody AND hide any echoed/whole API keys before anything reaches chat/phone/channels
  const text = extractUpstreamErrorMessage(e)
  const errCode = extractUpstreamCode(links)
  if (status !== undefined) {
    const retryAfterMs = parseRetryAfter(api.responseHeaders)
    const p = modelProblem(status, text, errCode)
    if (p) {
      return {
        retryable: false,
        status,
        ...(p.problem === 'context' ? { contextOverflow: true as const, ...(p.limit !== undefined ? { contextLimit: p.limit } : {}) } : {}),
        ...p,
        message: problemMessage(p, status, text),
      }
    }
    if (status === 429) return { retryable: true, kind: 'rate_limit', status, retryAfterMs, message: `Rate limited (429): ${text}` }
    if (status === 408 || status === 409 || status === 425) return { retryable: true, kind: 'server', status, retryAfterMs, message: `HTTP ${status}: ${text}` }
    if (status >= 500) return { retryable: true, kind: 'server', status, retryAfterMs, message: `Server error (${status}): ${text}` }
    return { retryable: false, status, message: text }
  }
  const p = modelProblem(undefined, text, errCode)
  if (p) {
    return {
      retryable: false,
      ...(p.problem === 'context' ? { contextOverflow: true as const, ...(p.limit !== undefined ? { contextLimit: p.limit } : {}) } : {}),
      ...p,
      message: problemMessage(p, undefined, text),
    }
  }
  return { retryable: false, message: text }
}

/** exponential backoff with ±25% jitter, or the server's Retry-After when it asked for one */
export function backoffDelay(attempt: number, c: Pick<ClassifiedError, 'retryAfterMs'>, s: Pick<Required<StreamSettings>, 'baseDelayMs' | 'maxDelayMs'>, rand = Math.random): number {
  if (c.retryAfterMs !== undefined) return Math.min(c.retryAfterMs, MAX_RETRY_AFTER_MS)
  const exp = Math.min(s.baseDelayMs * 2 ** (attempt - 1), s.maxDelayMs)
  return Math.round(Math.min(exp * (0.75 + rand() * 0.5), s.maxDelayMs))
}

/** sliding-window retry budget shared by all calls of a session (stops retry storms) */
export class RetryBudget {
  private stamps: number[] = []
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}
  take(): boolean {
    const t = this.now()
    this.stamps = this.stamps.filter((s) => t - s < this.windowMs)
    if (this.stamps.length >= this.max) return false
    this.stamps.push(t)
    return true
  }
}

/** sleep that wakes early (returns false) when the signal aborts */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(t)
      signal?.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = () => done(false)
    const t = setTimeout(() => done(true), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** JSON with sorted keys, so {a,b} and {b,a} count as the same call */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'undefined'
}

export type LoopVerdict = { action: 'ok' } | { action: 'warn' | 'stop'; count: number }

/**
 * Counts, per turn, repeats of the same tool call with the same input that also got the same result.
 * A call whose result changed (a file being edited, a test that now passes) starts the count again.
 */
export class LoopGuard {
  private seen = new Map<string, { count: number; output: string }>()
  readonly warnAt: number
  readonly stopAt: number
  constructor(s: LoopGuardSettings = {}) {
    this.stopAt = Math.max(2, s.stopAt ?? LOOP_GUARD_DEFAULTS.stopAt)
    this.warnAt = Math.min(Math.max(2, s.warnAt ?? LOOP_GUARD_DEFAULTS.warnAt), this.stopAt)
  }
  reset(): void {
    this.seen.clear()
  }
  record(tool: string, input: unknown, output: string): LoopVerdict {
    const key = `${tool}\u0000${stableStringify(input)}`
    // Every Task generates a new session id and fresh runtime counters. Strip
    // only our complete trailing receipt, preserving role, outcome and report.
    if (tool === 'Task') output = output.replace(/\n\n\[([\w-]+) agent · (done|failed|interrupted) · \d+ tool calls? · \d+\.\dk tokens · \d+\.\ds · session [\w-]+\]$/, '\n\n[$1 agent · $2]')
    const prev = this.seen.get(key)
    const count = prev && prev.output === output ? prev.count + 1 : 1
    this.seen.set(key, { count, output })
    if (count >= this.stopAt) return { action: 'stop', count }
    if (count >= this.warnAt) return { action: 'warn', count }
    return { action: 'ok' }
  }
}

export function loopWarning(tool: string, count: number, stopAt: number): string {
  return `[loop guard] This is the ${count}th identical ${tool} call with the same input and the same result in this turn. Repeating it will not change anything: use what you already have, try a different approach, or explain what is blocking you. The turn stops at ${stopAt} identical calls.`
}
