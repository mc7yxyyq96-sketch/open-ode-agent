import type { ModelMessage } from 'ai'
import type { VendorId } from '../provider/vendors'
import { INTERRUPTED_RESULT } from '../session/run-state'

export const SUMMARY_BRIDGE_TEXT = 'Understood. Continuing from the context summary above.'

export interface SanitizeContextOptions {
  /** target vendor wire format (strips foreign providerOptions & repairs cross-vendor reasoning blocks) */
  vendor?: VendorId
  /** true when extended thinking / reasoning is active on this call */
  thinking?: boolean
  /** insert an assistant acknowledgment between <context-summary> and a following user message (default true) */
  bridgeSummary?: boolean
  /** merge consecutive user messages left by earlier failed step-1 turns (default true) */
  coalesceUsers?: boolean
}

const VENDOR_NS: Readonly<Record<string, VendorId>> = {
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'gemini',
}

function isSummaryUserMessage(m: ModelMessage): boolean {
  if (m.role !== 'user') return false
  if (typeof m.content === 'string') return m.content.startsWith('<context-summary>')
  if (!Array.isArray(m.content)) return false
  const first = (m.content as any[]).find((p) => p?.type === 'text')
  return typeof first?.text === 'string' && first.text.startsWith('<context-summary>')
}

function toUserParts(content: ModelMessage['content']): any[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? [...content] : []
}

function mergeUserMessages(a: ModelMessage, b: ModelMessage): ModelMessage {
  if (typeof a.content === 'string' && typeof b.content === 'string') {
    return { ...a, content: a.content && b.content ? `${a.content}\n\n${b.content}` : a.content || b.content } as ModelMessage
  }
  const pa = toUserParts(a.content)
  const pb = toUserParts(b.content)
  if (!pa.length) return { ...a, content: pb } as ModelMessage
  if (!pb.length) return { ...a, content: pa } as ModelMessage
  return { ...a, content: [...pa, { type: 'text', text: '\n\n' }, ...pb] } as ModelMessage
}

function needsToolPairRepair(messages: readonly ModelMessage[]): boolean {
  let pending: Set<string> | undefined
  for (const m of messages) {
    if (m.role === 'tool') {
      if (!pending || !pending.size || !Array.isArray(m.content)) return true
      for (const p of m.content as any[]) {
        if (p?.type !== 'tool-result' || typeof p.toolCallId !== 'string' || !pending.has(p.toolCallId)) return true
        pending.delete(p.toolCallId)
      }
      continue
    }
    if (pending && pending.size > 0) return true
    pending = undefined
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      const calls = (m.content as any[]).filter((p) => p?.type === 'tool-call' && typeof p.toolCallId === 'string')
      if (calls.length) pending = new Set(calls.map((c) => c.toolCallId as string))
    }
  }
  return !!pending && pending.size > 0
}

/**
 * Repair mid-history or trailing tool-call / tool-result mismatches so neither `@ai-sdk`'s
 * `AI_MissingToolResultsError` nor strict upstream APIs (`unexpected tool_use_id`) reject the conversation.
 * Returns the input reference unchanged when every tool call and result already pairs cleanly.
 */
export function repairMessageToolPairs(messages: ModelMessage[]): ModelMessage[] {
  if (!needsToolPairRepair(messages)) return messages
  const out: ModelMessage[] = []
  let pending = new Map<string, string>()
  const flushPending = () => {
    if (!pending.size) return
    out.push({
      role: 'tool',
      content: [...pending].map(([toolCallId, toolName]) => ({
        type: 'tool-result' as const,
        toolCallId,
        toolName,
        output: { type: 'text' as const, value: INTERRUPTED_RESULT },
      })),
    })
    pending = new Map()
  }
  for (const m of messages) {
    if (m.role === 'tool') {
      if (!pending.size || !Array.isArray(m.content)) continue
      const kept: any[] = []
      for (const p of m.content as any[]) {
        if (p?.type === 'tool-result' && typeof p.toolCallId === 'string' && pending.has(p.toolCallId)) {
          pending.delete(p.toolCallId)
          kept.push(p)
        }
      }
      if (kept.length) out.push(kept.length === m.content.length ? m : ({ ...m, content: kept } as ModelMessage))
      continue
    }
    flushPending()
    out.push(m)
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const p of m.content as any[]) {
        if (p?.type === 'tool-call' && typeof p.toolCallId === 'string') {
          pending.set(p.toolCallId, typeof p.toolName === 'string' ? p.toolName : 'unknown')
        }
      }
    }
  }
  flushPending()
  return out
}

function cleanPartOptions(p: any, vendor: VendorId): any {
  const opts = p?.providerOptions
  if (!opts || typeof opts !== 'object') return p
  let changed = false
  const nextOpts: Record<string, any> = {}
  for (const [ns, val] of Object.entries(opts)) {
    const owner = VENDOR_NS[ns]
    if (owner && owner !== vendor) {
      changed = true
      continue
    }
    if (ns === 'openai' && val && typeof val === 'object') {
      // Stateless OpenAI Responses (`store: false`): strip stateful `itemId` references except when paired with `reasoningEncryptedContent`
      const keepItemId = p.type === 'reasoning' && typeof (val as any).reasoningEncryptedContent === 'string' && (val as any).reasoningEncryptedContent.length > 0
      if ('itemId' in (val as any) && !keepItemId) {
        const { itemId: _drop, ...rest } = val as Record<string, unknown>
        changed = true
        if (Object.keys(rest).length) nextOpts[ns] = rest
        continue
      }
    }
    nextOpts[ns] = val
  }
  if (!changed) return p
  const copy = { ...p }
  if (Object.keys(nextOpts).length) copy.providerOptions = nextOpts
  else delete copy.providerOptions
  return copy
}

function normalizeVendorAssistant(m: ModelMessage, vendor: VendorId, thinking: boolean): ModelMessage {
  if (m.role !== 'assistant' || !Array.isArray(m.content)) return m
  let parts = (m.content as any[]).map((p) => cleanPartOptions(p, vendor))
  let changed = parts.some((p, i) => p !== (m.content as any[])[i])

  if (vendor === 'anthropic') {
    const filtered = parts.filter((p) => {
      if (p?.type !== 'reasoning') return true
      const a = p.providerOptions?.anthropic
      return !!(a?.signature || a?.redactedData)
    })
    if (filtered.length !== parts.length) {
      parts = filtered.length ? filtered : [{ type: 'text', text: '(continued)' }]
      changed = true
    }
  } else if (vendor === 'deepseek' || vendor === 'kimi' || vendor === 'glm') {
    const hasToolCall = parts.some((p) => p?.type === 'tool-call')
    const hasNonEmptyReasoning = parts.some((p) => p?.type === 'reasoning' && typeof p.text === 'string' && p.text.length > 0)
    // Drop empty-text encrypted reasoning blocks left by OpenAI/Anthropic switches
    const nonEmpty = parts.filter((p) => !(p?.type === 'reasoning' && (!p.text || !String(p.text).length)))
    if (nonEmpty.length !== parts.length) {
      parts = nonEmpty
      changed = true
    }
    if (thinking && hasToolCall && !hasNonEmptyReasoning) {
      parts = [{ type: 'reasoning', text: '...' }, ...parts]
      changed = true
    }
  } else if (vendor === 'openai') {
    const filtered = parts.filter((p) => {
      if (p?.type !== 'reasoning') return true
      const hasText = typeof p.text === 'string' && p.text.length > 0
      const hasEnc = typeof p.providerOptions?.openai?.reasoningEncryptedContent === 'string' && p.providerOptions.openai.reasoningEncryptedContent.length > 0
      return hasText || hasEnc
    })
    if (filtered.length !== parts.length) {
      parts = filtered.length ? filtered : [{ type: 'text', text: '(continued)' }]
      changed = true
    }
  } else {
    const nonEmpty = parts.filter((p) => !(p?.type === 'reasoning' && (!p.text || !String(p.text).length)))
    if (nonEmpty.length !== parts.length) {
      parts = nonEmpty.length ? nonEmpty : [{ type: 'text', text: '(continued)' }]
      changed = true
    }
  }

  return changed ? ({ ...m, content: parts } as ModelMessage) : m
}

/** True when any assistant tool-use message in context lacks a signed Anthropic thinking block. */
export function hasUnsignedAnthropicToolTurn(messages: readonly ModelMessage[]): boolean {
  for (const m of messages) {
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue
    const parts = m.content as any[]
    if (!parts.some((p) => p?.type === 'tool-call')) continue
    const first = parts[0]
    const signed = first?.type === 'reasoning' && !!(first.providerOptions?.anthropic?.signature || first.providerOptions?.anthropic?.redactedData)
    if (!signed) return true
  }
  return false
}

/**
 * Full wire-level context sanitizer: repairs tool-call/result pairs, bridges `<context-summary>` before a `user` turn,
 * coalesces consecutive failed `user` messages, and strips/repairs cross-vendor `providerOptions` & reasoning blocks.
 */
export function sanitizeContextMessages(messages: ModelMessage[], opts: SanitizeContextOptions = {}): ModelMessage[] {
  const repaired = repairMessageToolPairs(messages)
  const bridge = opts.bridgeSummary !== false
  const coalesce = opts.coalesceUsers !== false
  const out: ModelMessage[] = []

  for (const raw of repaired) {
    const m = opts.vendor ? normalizeVendorAssistant(raw, opts.vendor, !!opts.thinking) : raw
    const prev = out[out.length - 1]
    if (prev && prev.role === 'user' && m.role === 'user') {
      if (bridge && isSummaryUserMessage(prev)) {
        out.push({ role: 'assistant', content: SUMMARY_BRIDGE_TEXT })
        out.push(m)
        continue
      }
      if (coalesce) {
        out[out.length - 1] = mergeUserMessages(prev, m)
        continue
      }
    }
    out.push(m)
  }
  return out
}
