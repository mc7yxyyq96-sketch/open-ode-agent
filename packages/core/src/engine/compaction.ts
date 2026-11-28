import { generateText, streamText, type LanguageModel, type ModelMessage } from 'ai'
import {
  COMPACTION_MAX_OUTPUT_TOKENS,
  COMPACTION_MAX_TRANSCRIPT_TOKENS,
  COMPACTION_SYSTEM_PROMPT,
  contextMessages,
  deterministicSummary,
  estimateMessagesTokens,
  estimateTokens,
  goalAnchor,
  renderTranscript,
  safeCompactionIndex,
  summaryMessage,
  type CompactionRecord,
} from '../context/compact'
import { LOCAL_COMPACTION_CLIP, LOCAL_COMPACTION_MAX_OUTPUT, LOCAL_COMPACTION_MAX_TRANSCRIPT_TOKENS, LOCAL_COMPACTION_SHARE } from '../context/local-model'
import type { AgentEvent } from '../events'
import { resolveRootSessionId } from '../provider/affinity'
import { THINKING_OPTION_NS } from '../provider/connection-model'
import { vendorThinkingLevels, type ThinkingLevel } from '../provider/vendors'
import { classifyStreamError, StreamTimeoutError } from '../resilience'
import { type SessionStore } from '../session/store'
import { type ToolContext } from '../tools'
import { inferModelVendor } from './model-call-prep'

/** what one compaction pass needs from its session (kept as getters where the session changes them) */
export interface CompactionDeps {
  store: SessionStore
  id: string
  model: LanguageModel
  modelId?: string
  /** a local / self-hosted model: its summary is written without thinking, from a transcript that fits its context */
  local: boolean
  fastCompaction: boolean
  window: () => number
  threshold: number
  todos: () => ToolContext['todos']
  systemText: () => string
  toolTokens?: () => number
  imageTokens?: (msgs: ModelMessage[]) => number
  currentTokens: () => number
  /** close orphan tool calls from a crashed turn before manual compaction slices history */
  repairRun?: () => string
  /** the provider-reported token count no longer matches the context */
  resetReported: () => void
}

export interface RunCompactionOptions {
  /** fall back to a deterministic summary when LLM summarization fails (e.g. reactive overflow recovery) */
  allowFallback?: boolean
  /** why an automatic compaction runs on a chat that is not full (engine/slow-chat.ts); goes out on `context.compacting` */
  cause?: 'slow'
  /** give up on a summary request that sends nothing for `headerMs`, or goes quiet for `chunkMs` (unset: it waits) */
  stall?: { headerMs: number; chunkMs: number }
}


function compactionThinkingFor(model: LanguageModel, modelId?: string): ThinkingLevel {
  if ((model as any)?.provider === 'mock') return 'off'
  const vendor = inferModelVendor(model, modelId ?? '')
  if (!vendor) return 'off'
  const bare = modelId && modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId
  const levels = vendorThinkingLevels(vendor, bare)
  if (levels.length > 0 && !levels.includes('off') && levels.includes('low')) return 'low'
  return 'off'
}

async function runSummaryModelCall(
  model: LanguageModel,
  prompt: string,
  fast: boolean,
  thinking: ThinkingLevel,
  sessionId?: string,
  signal?: AbortSignal,
  stall?: RunCompactionOptions['stall'],
) {
  // with `stall`, the same two timers a chat request has (engine/model-step.ts)
  const quiet = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (phase: 'header' | 'chunk') => {
    clearTimeout(timer)
    const ms = stall ? (phase === 'header' ? stall.headerMs : stall.chunkMs) : 0
    if (ms > 0) timer = setTimeout(() => quiet.abort(new StreamTimeoutError(phase, ms)), ms)
  }
  const wentQuiet = () => quiet.signal.aborted && !signal?.aborted
  const callOpts = {
    model,
    maxOutputTokens: fast ? LOCAL_COMPACTION_MAX_OUTPUT : COMPACTION_MAX_OUTPUT_TOKENS,
    providerOptions: { [THINKING_OPTION_NS]: { thinking, ...(sessionId ? { sessionId } : {}) } },
    system: COMPACTION_SYSTEM_PROMPT,
    messages: [{ role: 'user' as const, content: prompt }],
    abortSignal: stall ? (signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal) : signal,
    maxRetries: stall ? 0 : 1,
  }
  const useStream = (model as any)?.provider !== 'mock' && typeof (model as any)?.doStream === 'function'
  try {
    arm('header')
    if (!useStream) {
      const r = await generateText(callOpts)
      return { text: r.text, usage: r.usage }
    }
    const r = streamText({ ...callOpts, onError: () => {} })
    let text = ''
    let usage: any
    for await (const part of r.fullStream) {
      if (part.type !== 'start' && part.type !== 'start-step') arm('chunk')
      if (part.type === 'text-delta') text += part.text
      else if (part.type === 'finish-step') usage = part.usage
      else if (part.type === 'error') throw part.error
      else if (part.type === 'abort') throw Object.assign(new Error('Interrupted.'), { name: 'AbortError' })
    }
    return { text, usage: usage ?? (await r.usage) }
  } catch (e) {
    throw wentQuiet() ? quiet.signal.reason : e
  } finally {
    clearTimeout(timer)
  }
}

/** BL-020: summarize the older part of the conversation into a CompactionRecord and tell the clients */
export async function* runCompaction(
  d: CompactionDeps,
  reason: 'auto' | 'manual',
  signal?: AbortSignal,
  instructions?: string,
  opts: RunCompactionOptions = {},
): AsyncGenerator<AgentEvent, boolean> {
  const { store, id } = d
  if (reason === 'manual') d.repairRun?.()
  const s = store.get(id)!
  const all = s.messages
  const prev = s.meta.compactions ?? []
  // At the start of a turn keep the new user message verbatim and summarize everything before it.
  // Never cut between a tool-call and its results (orphan tool results break the next model call).
  const rawIndex = all.length && all[all.length - 1].role === 'user' && reason === 'auto' ? all.length - 1 : all.length
  const index = safeCompactionIndex(all, rawIndex)
  if (index - (prev[prev.length - 1]?.index ?? 0) < 2) {
    yield { type: 'context.compact_failed', reason, message: 'Nothing to compact yet.' }
    return false
  }
  const before = d.currentTokens()
  yield { type: 'context.compacting', reason, tokens: before, ...(opts.cause ? { cause: opts.cause } : {}) }
  const prevRec = prev[prev.length - 1]
  const sliceFrom = prevRec ? safeCompactionIndex(all, prevRec.index) : 0
  const anchor = goalAnchor(all.slice(sliceFrom, index), prevRec?.anchor, d.todos())
  const sourceMsgs = contextMessages(all.slice(0, index), prev)

  let summary = ''
  {
    const fast = d.local && d.fastCompaction
    const shares = fast ? [LOCAL_COMPACTION_SHARE, 0.25, 0.12] : [0.55, 0.25, 0.12]
    const tokenCaps = fast ? [LOCAL_COMPACTION_MAX_TRANSCRIPT_TOKENS, 6_000, 3_000] : [COMPACTION_MAX_TRANSCRIPT_TOKENS, 10_000, 4_500]
    const thinking = compactionThinkingFor(d.model, d.modelId)
    const sessionId = (d.model as any)?.provider !== 'mock' && d.id ? resolveRootSessionId(d.store, d.id) : undefined
    let lastErr: unknown
    for (let k = 0; k < shares.length; k++) {
      const share = shares[k]!
      const maxTokens = Math.min(tokenCaps[k]!, Math.max(512, Math.floor(d.window() * share)))
      const maxChars = Math.min(maxTokens * 4, d.window() * 3)
      const clip = fast || k > 0 ? LOCAL_COMPACTION_CLIP : undefined
      const transcript = renderTranscript(sourceMsgs, maxChars, { ...(clip ? { clip } : {}), maxTokens })
      const prompt =
        `Conversation so far:\n\n${transcript}\n\n` +
        (instructions?.trim() ? `Extra instructions for this summary: ${instructions.trim()}\n\n` : '') +
        'Write the summary now.'
      const t0 = Date.now()
      try {
        const r = await runSummaryModelCall(d.model, prompt, fast, thinking, sessionId, signal, opts.stall)
        yield {
          type: 'usage',
          inputTokens: r.usage?.inputTokens ?? 0,
          outputTokens: r.usage?.outputTokens ?? 0,
          cacheReadTokens: r.usage?.inputTokenDetails?.cacheReadTokens,
          ...(r.usage?.inputTokenDetails?.cacheWriteTokens ? { cacheWriteTokens: r.usage.inputTokenDetails.cacheWriteTokens } : {}),
          reasoningTokens: r.usage?.outputTokenDetails?.reasoningTokens,
          durationMs: Date.now() - t0,
        }
        summary = r.text.trim()
        if (!summary) throw new Error('the model returned an empty summary')
        lastErr = undefined
        break
      } catch (e: any) {
        lastErr = e
        if (signal?.aborted) {
          yield { type: 'context.compact_failed', reason, message: 'Interrupted.' }
          return false
        }
        if (classifyStreamError(e).contextOverflow && k + 1 < shares.length) continue
        break
      }
    }
    if (lastErr !== undefined) {
      if (opts.allowFallback || classifyStreamError(lastErr).contextOverflow) {
        summary = deterministicSummary(sourceMsgs, anchor)
      } else {
        yield { type: 'context.compact_failed', reason, message: (lastErr as any)?.message ?? String(lastErr) }
        return false
      }
    }
  }

  const msg = summaryMessage(summary, anchor)
  const kept = [msg, ...all.slice(index)]
  const rec: CompactionRecord = {
    index,
    summary,
    message: msg.content as string,
    reason,
    beforeTokens: before,
    afterTokens: estimateTokens(d.systemText()) + (d.toolTokens?.() ?? 0) + estimateMessagesTokens(kept) + (d.imageTokens?.(kept) ?? 0),
    at: new Date().toISOString(),
    anchor,
  }
  store.updateMeta(id, { compactions: [...prev, rec] })
  d.resetReported()
  yield {
    type: 'context.compacted',
    reason,
    beforeTokens: rec.beforeTokens,
    afterTokens: rec.afterTokens,
    messagesCompacted: index - (prev[prev.length - 1]?.index ?? 0),
    summary,
    index,
  }
  yield { type: 'context.usage', tokens: rec.afterTokens, window: d.window(), threshold: d.threshold }
  return true
}
