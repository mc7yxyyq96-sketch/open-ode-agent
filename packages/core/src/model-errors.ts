/**
 * What a refused model request means for the user (a 4xx the retries cannot fix): the conversation is longer than
 * the model takes, the account is out of credit, or the API key was not accepted. Used by classifyStreamError
 * (resilience.ts) so the chat says what to do instead of the server's bare words; the server's text is kept after
 * "Server said:". A context overflow is also handled: the session compacts the chat once and sends the step again.
 */

import { REDACTED, redactSecrets } from './secrets/redact'

export type ModelProblem = 'context' | 'balance' | 'key'

export const OVERFLOW_CODE_RE = /^(context_length_exceeded|model_context_window_exceeded|prompt_too_long|input_too_long|context_window_exceeded|tokens_exceeded)$/i
const BALANCE_CODE_RE = /^(insufficient_quota|insufficient_balance|billing_hard_limit_reached|arrearage|account_overdue)$/i
const KEY_CODE_RE = /^(invalid_api_key|authentication_error|unauthorized|invalid_token)$/i

export const CONTEXT_TEXT =
  /maximum (?:context|model) length|context[_ ]length[_ ]exceeded|context window (?:is )?(?:exceed\w*|full)|max_model_len|max_seq_len|prompt is too long|input is too long|input length and max_tokens exceed|input_tokens.*exceed.*context|too many (?:input |prompt )?tokens|exceeds? (?:the )?(?:model'?s? )?(?:maximum |max )?(?:context|token limit|tokens allowed|input|prompt|number of tokens)|exceeded model token limit|context length [\d,]+ exceeds|token count.*exceeds|range of input length|reduce the length of the (?:messages|prompt|input)|request too large.*tokens|上下文.{0,6}(?:超|过长|超出|上限)|输入.{0,6}(?:过长|超过|超出)|超过模型上下文/i

const LIMIT_PATTERNS = [
  /input length and max_tokens exceed[^:]*:\s*[\d,]+\s*\+\s*[\d,]+\s*>\s*(\d[\d,]*)/i,
  /prompt is too long:\s*[\d,]+\s*tokens?\s*>\s*(\d[\d,]*)/i,
  /> ?(\d[\d,]*) maximum/i,
  /maximum (?:context|model) length (?:is|of)\s*\(?(\d[\d,]*)\)?/i,
  /maximum number of (?:input )?tokens allowed\s*\(?(\d[\d,]*)\)?/i,
  /range of input length should be \[\d+,\s*(\d[\d,]*)\]/i,
  /max_(?:model|seq)_len[=\s:]+(\d[\d,]*)/i,
  /context length [\d,]+ exceeds\s*(\d[\d,]*)/i,
  /exceeds? (?:the )?(?:model'?s? )?(?:maximum )?context (?:window|length|limit)(?: of)?\s*\(?(\d[\d,]*)\)?/i,
  /context (?:window|length) (?:is|of|:)\s*\(?(\d[\d,]*)\)?/i,
]

const BALANCE_TEXT =
  /insufficient[_ ]?(?:balance|quota|funds|credit)|credit balance is too low|exceeded your current quota|out of credit|arrearage|account (?:is )?(?:in )?(?:arrears|overdue)|payment required|余额不足|欠费|额度(?:已)?用(?:完|尽)/i
/** Transient RPM/TPM rate-window phrasing on 429 that must keep retrying rather than aborting as out-of-credit. */
const TRANSIENT_RATE_429_RE =
  /\b(?:per\s+(?:minute|second|hour|day)|requests?\s*\/\s*(?:min|sec|hr|s|m)|tokens?\s*\/\s*(?:min|m)|rpm\b|tpm\b|rps\b|qps\b|retry\s+(?:in|after)\s+\d)/i
const KEY_TEXT =
  /api[_ ]?key|authenticat|unauthori[sz]ed|invalid[_ ](?:token|key|x-api-key)|incorrect api key|permission denied|密钥|鉴权|认证失败/i

/** Parse the upstream's actual context-window limit out of a context-overflow error message, when reported. */
export function parseContextLimitFromError(text: string): number | undefined {
  for (const re of LIMIT_PATTERNS) {
    const raw = text.match(re)?.[1]?.replace(/,/g, '')
    if (!raw) continue
    const n = Number(raw)
    if (Number.isInteger(n) && n >= 1_024 && n <= 10_000_000) return n
  }
  return undefined
}

/** the user-facing problem behind a refused request, with the model's limit when the server named it */
export function modelProblem(
  status: number | undefined,
  text: string,
  code?: string,
): { problem: ModelProblem; limit?: number } | undefined {
  if (status !== undefined && status >= 500) return undefined
  const trimmedCode = code?.trim() ?? ''
  if (
    (status === undefined || status === 400 || status === 413 || status === 422) &&
    ((trimmedCode && OVERFLOW_CODE_RE.test(trimmedCode)) || CONTEXT_TEXT.test(text))
  ) {
    const limit = parseContextLimitFromError(text)
    return limit !== undefined ? { problem: 'context', limit } : { problem: 'context' }
  }
  if (status === 402 || (trimmedCode && BALANCE_CODE_RE.test(trimmedCode))) return { problem: 'balance' }
  if ((status === undefined || status === 400 || status === 403 || status === 429) && BALANCE_TEXT.test(text)) {
    if (!(status === 429 && TRANSIENT_RATE_429_RE.test(text))) return { problem: 'balance' }
  }
  if (status === 401 || (trimmedCode && KEY_CODE_RE.test(trimmedCode)) || (status === 403 && KEY_TEXT.test(text))) {
    return { problem: 'key' }
  }
  return undefined
}

/** the chat line for a refused request (English: the model and the CLI read it; the desktop matches it to show it in Chinese) */
export function problemMessage(p: { problem: ModelProblem; limit?: number }, status: number | undefined, text: string): string {
  const code = status !== undefined ? ` (${status})` : ''
  const said = text.trim() ? ` Server said: ${text.trim()}` : ''
  if (p.problem === 'context') {
    return `This chat is longer than the model can read at once${p.limit ? ` (its limit is ${p.limit.toLocaleString('en-US')} tokens)` : ''}${code}.${said}`
  }
  if (p.problem === 'balance') {
    return `The model account has run out of credit or quota${code}. Top it up with the provider, or pick another model.${said}`
  }
  return `The model service did not accept the API key${code}: it may be wrong, expired or for another service. Check the key of this connection in Connections.${said}`
}

/** what the session did about a context overflow: compacted the chat (and sent the step again), could not, or compaction is off */
export type OverflowOutcome = 'compacted' | 'failed' | 'off'
/** the session's answer to a context overflow: lower its context length to the model's and compact once */
export type OnOverflow = (limit: number | undefined, signal?: AbortSignal) => AsyncGenerator<import('./events').AgentEvent, OverflowOutcome>

/** the advice after an overflow the step could not get past */
export function overflowAdvice(o: OverflowOutcome | undefined, before = '.'): string {
  const advice = adviceFor(o)
  return advice && !/[.!?。)\]]$/.test(before) ? `.${advice}` : advice
}
function adviceFor(o: OverflowOutcome | undefined): string {
  if (o === 'compacted') {
    return ' Compacted the earlier part of the chat and it still did not fit: the newest message or a tool result is too big. Shorten it or attach less, start a new chat, or pick a model with a longer context.'
  }
  if (o === 'failed') return ' Could not compact the chat to make room. Start a new chat, shorten the message, or pick a model with a longer context.'
  if (o === 'off') return ' Automatic compaction is off: run /compact, start a new chat, or pick a model with a longer context.'
  return ''
}

/**
 * The session side of an overflow (loop.ts): the model's own limit becomes this session's context length when it is
 * smaller (so later turns compact in time), then the chat is compacted once unless automatic compaction is off.
 */
export function overflowHandler(d: {
  window: () => number
  setWindow: (n: number) => void
  /** keep the model's limit with the chat (reopened after a restart it starts from it) */
  keep?: (n: number) => void
  autoCompact: boolean
  compact: (signal?: AbortSignal) => AsyncGenerator<import('./events').AgentEvent, boolean>
}): OnOverflow {
  return async function* (limit, signal) {
    if (limit && limit < d.window()) (d.setWindow(limit), d.keep?.(limit))
    if (!d.autoCompact) return 'off'
    return (yield* d.compact(signal)) ? 'compacted' : 'failed'
  }
}

/** the limit a refusal named for this chat's model, when it is below the context length the session would use */
export function keptModelLimit(meta: { modelLimit?: { model: string; tokens: number } } | undefined, model: string, window: number): number {
  const k = meta?.modelLimit
  return k && k.model === model && Number.isFinite(k.tokens) && k.tokens >= 1024 && k.tokens < window ? k.tokens : window
}

// Masked keys echoed back by providers ('sk-proj-ab12****wxyz', DeepSeek '****1234', 'sk-ab12...wxyz', 'AIzaSy...9z8y')
// without matching Markdown bold-italics (***word***), glob paths, or C pointers (char***).
const PREFIXED_KEY_ECHO =
  /\b(?:(?:sk|ak|key|pk|rk|gh[pousr]|github_pat|glpat|xox[abposr]|hf|npm)[-_][A-Za-z0-9_-]*|AIza[A-Za-z0-9_-]{2,})(?:\*{2,}|•{2,}|·{2,}|\.{3,}|…)[A-Za-z0-9_*•·…-]*/g
const UNPREFIXED_KEY_ECHO =
  /(?<![/*•A-Za-z0-9_-])(?:[A-Za-z0-9][A-Za-z0-9_-]{1,24}(?:\*{3,}|•{3,})[A-Za-z0-9]{2,16}|(?:\*{4,}|•{4,})[A-Za-z0-9]{2,16})(?![*•/A-Za-z0-9_-])/g

export function hideKeyEcho(text: string): string {
  return redactSecrets(text).replace(PREFIXED_KEY_ECHO, REDACTED).replace(UNPREFIXED_KEY_ECHO, REDACTED)
}
