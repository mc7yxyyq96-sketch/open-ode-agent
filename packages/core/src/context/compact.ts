import type { ModelMessage } from 'ai'
import { repairMessageToolPairs } from './message-integrity'

export { hasUnsignedAnthropicToolTurn, repairMessageToolPairs, sanitizeContextMessages, SUMMARY_BRIDGE_TEXT, type SanitizeContextOptions } from './message-integrity'

export interface GoalAnchor {
  firstRequest?: string
  latestRequest?: string
  todos: Array<{ content: string; status: string }>
  files: string[]
}

/** One compaction recorded in the session meta. Messages before `index` are replaced by `summary` in the model context. */
export interface CompactionRecord {
  /** number of stored messages covered by this summary (model context = summary + messages.slice(index)) */
  index: number
  /** the summarizer's text (shown in the UI) */
  summary: string
  /** the full user message that replaces the compacted history (summary + verbatim goal anchor) */
  message: string
  reason: 'auto' | 'manual'
  beforeTokens: number
  afterTokens: number
  at: string
  /** BL-307: goal anchor at compact time so the next pass only scans messages after `index` */
  anchor?: GoalAnchor
}

export interface CompactionSettings {
  /** compact automatically when the context crosses the threshold (default true) */
  auto?: boolean
  /** fraction of the context window that triggers auto compaction (default 0.8) */
  threshold?: number
  /** override the model's context window in tokens */
  contextWindow?: number
}

export const DEFAULT_CONTEXT_WINDOW = 128_000
export const DEFAULT_COMPACT_THRESHOLD = 0.8
export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384
export const THINKING_MAX_OUTPUT_TOKENS = 32_000
export const COMPACTION_MAX_OUTPUT_TOKENS = 2_048
export const COMPACTION_MAX_TRANSCRIPT_TOKENS = 24_000

/** Known context windows by model id substring (first match wins). Unknown models fall back to 128K. */
const WINDOWS: Array<[RegExp, number]> = [
  [/claude/i, 200_000],
  [/gpt-6|gpt-5|gpt-4\.1/i, 400_000],
  [/gpt-4o|o1|o3|o4/i, 128_000],
  [/gemini/i, 1_000_000],
  [/qwen3\.8-flash-next|qwen3-(?:max|coder|vl|235b|next)|qwen-max|qwen-plus|qwq/i, 262_144],
  [/qwen/i, 131_072],
  [/kimi|moonshot/i, 256_000],
  [/minimax/i, 200_000],
  [/glm-5|glm-4/i, 128_000],
  [/deepseek/i, 128_000],
]

export function contextWindowFor(modelId: string, override?: number): number {
  if (override && override > 0) return override
  return WINDOWS.find(([re]) => re.test(modelId))?.[1] ?? DEFAULT_CONTEXT_WINDOW
}

/**
 * Bounded `maxOutputTokens` for one model step so SDK defaults (e.g. `@ai-sdk/anthropic`'s 128K `max_tokens` on Claude 5.5)
 * never reserve 64% of the context window and trigger premature `input + max_tokens > context_window` 400s.
 */
export function maxOutputTokensFor(window: number, usedTokens: number, thinkingOn = false): number {
  const cap = thinkingOn ? THINKING_MAX_OUTPUT_TOKENS : DEFAULT_MAX_OUTPUT_TOKENS
  const scaled = window > 0 && window < 65_536 ? Math.max(1_024, Math.floor(window * 0.25)) : cap
  const want = Math.min(cap, scaled)
  if (window <= 0) return want
  const headroom = window - Math.max(0, usedTokens) - 1_024
  if (headroom >= 1_024) return Math.min(want, headroom)
  return Math.min(want, Math.max(256, Math.floor(window * 0.1)))
}

/** Input-token ceiling that triggers auto-compaction, reserving output budget + 2K safety headroom on high thresholds. */
export function autoCompactLimit(window: number, threshold: number, reservedOutput = DEFAULT_MAX_OUTPUT_TOKENS): number {
  const byThreshold = window * threshold
  if (window <= 0) return byThreshold
  const reserve = Math.min(reservedOutput + 2_048, Math.floor(window * 0.25))
  return Math.min(byThreshold, Math.max(window * 0.5, window - reserve))
}

/**
 * Rough token estimate: ~4 chars per token for ASCII, ~1 token per CJK / other wide char.
 * Only used when the provider hasn't reported usage for the current context.
 * BL-307: large pure-ASCII strings (tool I/O, code) use length/4 after a dense 1024-point sample —
 * exact walk up to 8 KB avoids missing localized CJK blocks while keeping 40 MB Write payloads < 5 ms.
 */
export function estimateTokens(text: string): number {
  const n = text.length
  if (n === 0) return 0
  if (n <= 8_192) {
    let ascii = 0
    let wide = 0
    for (let i = 0; i < n; i++) (text.charCodeAt(i) < 128 ? ascii++ : wide++)
    return Math.ceil(ascii / 4 + wide)
  }
  const samples = 1_024
  const step = Math.floor(n / samples) || 1
  let wideHits = 0
  for (let i = 0; i < n; i += step) if (text.charCodeAt(i) >= 128) wideHits++
  if (wideHits === 0) return Math.ceil(n / 4)
  let ascii = 0
  let wide = 0
  for (let i = 0; i < n; i++) (text.charCodeAt(i) < 128 ? ascii++ : wide++)
  return Math.ceil(ascii / 4 + wide)
}

/** Estimate tokens for a JSON-like value without allocating a giant stringify (Write inputs). */
function estimateValueTokens(v: unknown): number {
  if (v == null) return 0
  if (typeof v === 'string') return estimateTokens(v)
  if (typeof v === 'number' || typeof v === 'boolean') return estimateTokens(String(v))
  if (Array.isArray(v)) {
    let n = 2
    for (const x of v) n += estimateValueTokens(x) + 1
    return n
  }
  if (typeof v === 'object') {
    let n = 2
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) n += estimateTokens(k) + estimateValueTokens(val) + 2
    return n
  }
  return estimateTokens(String(v))
}

function estimateEncryptedReasoningTokens(p: any): number {
  const enc = p?.providerOptions?.openai?.reasoningEncryptedContent ?? p?.providerOptions?.anthropic?.redactedData
  if (typeof enc === 'string' && enc.length > 0 && !(typeof p?.text === 'string' && p.text.length > 0)) {
    return Math.ceil(enc.length / 6)
  }
  return 0
}

/** Per-message estimate without building a full messageText() string (BL-307). */
export function estimateMessageTokens(m: ModelMessage): number {
  const c: unknown = (m as { content?: unknown }).content
  if (typeof c === 'string') return estimateTokens(c) + 4
  if (!Array.isArray(c)) return 4
  let n = 4
  for (const p of c as any[]) {
    if (p?.type === 'text') n += estimateTokens(p.text ?? '')
    else if (p?.type === 'reasoning') n += estimateTokens(p.text ?? '') + estimateEncryptedReasoningTokens(p)
    else if (p?.type === 'tool-call') n += estimateTokens(p.toolName ?? '') + estimateValueTokens(p.input) + 4
    else if (p?.type === 'tool-result') {
      const v = p.output?.value
      n += estimateTokens(p.toolName ?? '') + (typeof v === 'string' ? estimateTokens(v) : estimateValueTokens(v)) + 4
    }
  }
  return n
}

export function estimateMessagesTokens(messages: ModelMessage[]): number {
  return messages.reduce((n, m) => n + estimateMessageTokens(m), 0)
}

/** Estimate tokens consumed by tool definitions (`name` + `description` + JSON schema) when `reported` is unset. */
export function estimateToolsTokens(tools: ReadonlyArray<{ name: string; description?: string; schema?: unknown }>): number {
  let n = 0
  for (const t of tools) n += estimateTokens(t.name) + estimateTokens(t.description ?? '') + estimateValueTokens(t.schema) + 8
  return n
}

/** Marker the summarizer system prompt starts with (the mock provider keys off it). */
export const COMPACTION_SYSTEM_PROMPT = `You are compacting a coding-agent conversation so it can continue in a fresh context window.
Write a concise, dense, factual summary (~400–900 words, terse bullets) another instance of the agent can resume from. Use these sections:
1. Goal: what the user asked for, in their words where possible, plus any constraints or preferences they stated.
2. Progress: what has been done (files read, edited or created, commands run and their results).
3. Current state: what was happening right before this point, including errors still unresolved.
4. Next steps: the remaining work, in order.
5. Key facts: exact paths, function names, error messages, decisions and values that must not be lost (for fiction/novel tasks: immutable world canon, timeline dates/ages, character voice fingerprints, current chapter/location/props, and unpaid plot threads).
Efficiency rules:
- Never copy long file contents, code blocks, scripts, tables, or asset/character sheets that already exist on disk — cite their exact file paths instead.
- Drop superseded debugging attempts and redundant chatter; keep only outcomes and unresolved issues.
- If an earlier <context-summary> is present, condense and update it in place rather than repeating or expanding it.
Do not invent anything. Do not address the user. Plain Markdown, no preamble.`


const userText = (m: ModelMessage) =>
  typeof m.content === 'string' ? m.content : (m.content as any[]).filter((p) => p.type === 'text').map((p) => p.text).join('')

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/**
 * Facts kept verbatim across compactions (not left to the summarizer): the original request,
 * the latest request, open todos and every file touched by an edit/write tool.
 */
export function goalAnchor(messages: ModelMessage[], prev?: GoalAnchor, todos?: GoalAnchor['todos']): GoalAnchor {
  const users = messages.filter((m) => m.role === 'user').map(userText).filter((t) => t.trim() && !t.startsWith('<context-summary>'))
  const files = new Set(prev?.files ?? [])
  let lastTodos = prev?.todos ?? []
  for (const m of messages) {
    if (m.role !== 'assistant' || typeof m.content === 'string') continue
    for (const p of m.content as any[]) {
      if (p.type !== 'tool-call') continue
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(p.toolName) && typeof p.input?.file_path === 'string') files.add(p.input.file_path)
      if (p.toolName === 'TodoWrite' && Array.isArray(p.input?.todos)) lastTodos = p.input.todos
    }
  }
  return {
    firstRequest: prev?.firstRequest ?? (users[0] ? clip(users[0], 2000) : undefined),
    latestRequest: users.length ? clip(users[users.length - 1], 2000) : prev?.latestRequest,
    todos: (todos ?? lastTodos).filter((t) => t.status !== 'completed'),
    files: [...files],
  }
}

/** Render history as plain text for the summarizer: tool outputs clipped, oldest middle elided if over budget. */
export interface TranscriptOptions {
  /** characters kept per tool call input / tool result (default 1500 / 2000) */
  clip?: { call: number; result: number }
  /** BL-282: also keep the transcript within this many estimated tokens (CJK text is ~1 token per character) */
  maxTokens?: number
}

export function renderTranscript(messages: ModelMessage[], maxChars = 240_000, opts: TranscriptOptions = {}): string {
  const recencyClip = !opts.clip && messages.length > 16
  const oldCut = messages.length - 12
  const lines: string[] = []
  for (let mi = 0; mi < messages.length; mi++) {
    const m = messages[mi]!
    if (m.role === 'system') continue
    const callClip = opts.clip?.call ?? (recencyClip && mi < oldCut ? 300 : 1500)
    const resultClip = opts.clip?.result ?? (recencyClip && mi < oldCut ? 500 : 2000)
    if (typeof m.content === 'string') {
      lines.push(`[${m.role}] ${m.content}`)
      continue
    }
    for (const p of m.content as any[]) {
      if (p.type === 'text' && p.text) lines.push(`[${m.role}] ${p.text}`)
      // BL-054: attached images stay on disk; the summary keeps where they are
      if (p.type === 'text' && Array.isArray(p.providerOptions?.agent?.images))
        for (const i of p.providerOptions.agent.images) if (typeof i?.path === 'string') lines.push(`[${m.role} attached image] ${i.path}`)
      if (p.type === 'text') continue
      else if (p.type === 'tool-call') lines.push(`[tool call] ${p.toolName} ${clip(JSON.stringify(p.input ?? {}), callClip)}`)
      else if (p.type === 'tool-result') {
        const v = typeof p.output?.value === 'string' ? p.output.value : JSON.stringify(p.output?.value ?? '')
        lines.push(`[tool result] ${p.toolName}: ${clip(v, resultClip)}`)
      }
      // reasoning is dropped: it is long and the summary captures its conclusions
    }
  }
  let text = lines.join('\n')
  const sliceMiddle = (src: string, cap: number) => {
    if (src.length <= cap) return src
    const head = Math.floor(cap * 0.25)
    return src.slice(0, head) + '\n[… earlier part of the conversation elided …]\n' + src.slice(src.length - (cap - head))
  }
  const fullText = text
  if (opts.maxTokens && opts.maxTokens > 0) {
    const tokens = estimateTokens(fullText)
    if (tokens > opts.maxTokens) maxChars = Math.min(maxChars, Math.floor((fullText.length * opts.maxTokens) / tokens))
  }
  text = sliceMiddle(fullText, maxChars)
  if (opts.maxTokens && opts.maxTokens > 0) {
    for (let pass = 0; pass < 4; pass++) {
      const tok = estimateTokens(text)
      if (tok <= opts.maxTokens || maxChars <= 64) break
      maxChars = Math.max(64, Math.floor((maxChars * opts.maxTokens) / tok) - 32)
      text = sliceMiddle(fullText, maxChars)
    }
  }
  return text
}

export function anchorText(a: GoalAnchor): string {
  const out: string[] = []
  if (a.firstRequest) out.push(`Original request: ${a.firstRequest}`)
  if (a.latestRequest && a.latestRequest !== a.firstRequest) out.push(`Latest request: ${a.latestRequest}`)
  if (a.todos.length) out.push('Open todos:\n' + a.todos.map((t) => `- [${t.status === 'in_progress' ? '~' : ' '}] ${t.content}`).join('\n'))
  if (a.files.length) out.push('Files touched so far: ' + a.files.join(', '))
  return out.join('\n')
}

const NOVEL_FILE_ANCHOR_RE = /(?:^|[\\/])(?:novels|小说)[\\/]|(?:^|[\\/])(?:00-世界观铁律表\.json|00-大纲\.md|01-人物档案\.md|02-情绪曲线\.md|03-黄金开篇\.md|第0*\d+章.*\.md)$/

export function isNovelGoalAnchor(a: GoalAnchor): boolean {
  return a.files.some((f) => NOVEL_FILE_ANCHOR_RE.test(f))
}

/** The user-role message that replaces compacted history in the model context. */
export function summaryMessage(summary: string, anchor: GoalAnchor): ModelMessage {
  const a = anchorText(anchor)
  const novelReminder = isNovelGoalAnchor(anchor)
    ? '\nNovel continuity guard: before writing the next chapter, call NovelCheck (mode: "brief") or re-read 00-世界观铁律表.json and the last chapter\'s ending so timeline dates, character voices, and unpaid clues stay exact.'
    : ''
  return {
    role: 'user',
    content:
      `<context-summary>\nEarlier messages in this conversation were compacted to save context. Summary:\n\n${summary.trim()}\n` +
      (a ? `\nKept verbatim:\n${a}\n` : '') +
      `</context-summary>\nContinue from here. If a task was in progress, carry on with the next step; do not repeat finished work.` +
      novelReminder,
  }
}

/**
 * Move a compaction cut so a tool-call / tool-result pair is never split.
 * Kept context is `messages.slice(index)`; if that would start on orphan tool
 * results, pull the cut back to the assistant that issued the calls. If the
 * assistant is not available (index already at 0), skip leading tool messages
 * so the model never sees orphan results first.
 */
export function safeCompactionIndex(messages: ModelMessage[], index: number): number {
  let i = Math.max(0, Math.min(index, messages.length))
  while (i > 0 && messages[i]?.role === 'tool') i--
  if (i < messages.length && messages[i]?.role === 'tool') {
    while (i < messages.length && messages[i]?.role === 'tool') i++
  }
  return i
}

/** Deterministic local summary used when the conversation already overflows the upstream window and LLM summarization fails. */
export function deterministicSummary(messages: ModelMessage[], anchor?: GoalAnchor, maxTailChars = 6_000): string {
  const a = anchor ?? goalAnchor(messages)
  const tail = renderTranscript(messages.slice(-16), maxTailChars, { clip: { call: 300, result: 500 }, maxTokens: 2_000 })
  return [
    `## 1. Goal\n${a.firstRequest ?? '(see latest request)'}${a.latestRequest && a.latestRequest !== a.firstRequest ? `\nLatest: ${a.latestRequest}` : ''}`,
    `## 2. Progress\nCompacted ${messages.length} earlier messages deterministically after upstream context overflow.${a.files.length ? `\nTouched files: ${a.files.join(', ')}` : ''}`,
    `## 3. Current state\n${tail || '(no recent transcript)'}`,
    `## 4. Next steps\n${a.todos.length ? a.todos.map((t) => `- [${t.status}] ${t.content}`).join('\n') : 'Continue from the latest user request above.'}`,
  ].join('\n\n')
}

/** Model-facing context: the latest summary followed by everything stored after it (with tool pairs repaired). */
export function contextMessages(messages: ModelMessage[], compactions: CompactionRecord[] | undefined): ModelMessage[] {
  const last = compactions?.[compactions.length - 1]
  if (!last) return repairMessageToolPairs(messages)
  const index = safeCompactionIndex(messages, last.index)
  return repairMessageToolPairs([{ role: 'user', content: last.message }, ...messages.slice(index)])
}
