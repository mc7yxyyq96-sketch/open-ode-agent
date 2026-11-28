// A long chat the model does not start answering in time.
//
// "The model stopped responding" is a model call that sent nothing for `headerTimeoutMs`, or went quiet for
// `chunkTimeoutMs`. A retry sends the same request again. When the size of the chat is the reason (a slow or
// self-hosted model, a cold prompt cache, a queue in front of the model), every retry and every later message times
// out the same way: the chat is dead although nothing in it is broken. So after two timeouts in a row the earlier
// part of a long chat is compacted, once per step, and the step is sent again.
import { autoCompactLimit } from '../context/compact'
import type { AgentEvent } from '../events'
import type { ClassifiedError, StreamSettings } from '../resilience'
import type { RunCompactionOptions } from './compaction'

/** timeouts in a row before a long chat is compacted (one alone may be a hiccup) */
export const SLOW_CHAT_TIMEOUTS = 2
/** a chat is long from this many tokens, or from half of where it would be compacted anyway (a small context window) */
export const SLOW_CHAT_TOKENS = 64_000
const OFF_ADVICE = 'This chat is long, which can keep the model from answering in time, and automatic compaction is off: run /compact or start a new chat.'

/** what the session did about it: compacted the chat, could not, automatic compaction is off, or the chat is short */
export type SlowOutcome = 'compacted' | 'failed' | 'off' | 'short'
export type OnSlow = (signal?: AbortSignal) => AsyncGenerator<AgentEvent, SlowOutcome>

export function slowChatFloor(window: number, threshold: number): number {
  return window > 0 ? Math.min(SLOW_CHAT_TOKENS, autoCompactLimit(window, threshold) / 2) : SLOW_CHAT_TOKENS
}

/** the session side (loop.ts) */
export function createSessionSlow(d: {
  window: () => number
  threshold: number
  autoCompact: boolean
  currentTokens: () => number
  canCompactAuto: () => boolean
  stream: Required<StreamSettings>
  compact: (signal: AbortSignal | undefined, opts: RunCompactionOptions) => AsyncGenerator<AgentEvent, boolean>
}): OnSlow {
  return async function* (signal) {
    // a short chat: the timeout is not about its length, and a summary would only lose detail
    if (d.currentTokens() < slowChatFloor(d.window(), d.threshold) || !d.canCompactAuto()) return 'short'
    if (!d.autoCompact) return 'off'
    // The summary request waits as long as a chat request does, and there is no rough fallback summary: when the
    // model answers nothing at all (an outage), the chat must keep its history.
    const stall = { headerMs: d.stream.headerTimeoutMs, chunkMs: d.stream.chunkTimeoutMs }
    return (yield* d.compact(signal, { cause: 'slow', stall })) ? 'compacted' : 'failed'
  }
}

/** one model step's count of timeouts in a row (model-step.ts) */
export function slowChat(onSlow: OnSlow | undefined) {
  let timeouts = 0
  let outcome: SlowOutcome | undefined
  return {
    /**
     * After a failed attempt: true when the chat was compacted and the step should be sent again. `streamed`: this
     * attempt already showed text, which only a retry event takes back, so it is left to the usual retry.
     */
    async *after(c: ClassifiedError, streamed: boolean, signal?: AbortSignal): AsyncGenerator<AgentEvent, boolean> {
      timeouts = c.kind === 'timeout' ? timeouts + 1 : 0
      if (!onSlow || outcome !== undefined || streamed || timeouts < SLOW_CHAT_TIMEOUTS) return false
      outcome = yield* onSlow(signal)
      if (outcome !== 'compacted') return false
      timeouts = 0
      return true
    },
    /** for the error of a step that gave up on a timeout */
    advice: (c: ClassifiedError): string => (c.kind === 'timeout' && outcome === 'off' ? `. ${OFF_ADVICE}` : ''),
  }
}
