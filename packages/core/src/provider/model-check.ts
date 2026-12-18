import { randomBytes } from 'node:crypto'
import { jsonSchema, streamText, tool } from 'ai'
import { connectionModel, type ResolvedConnection } from './connection-model'
import type { UsageRecord } from '../session/usage-ledger'

export type ModelCheckStatus = 'ok' | 'mismatch' | 'truncated' | 'auth' | 'rate' | 'timeout' | 'error' | 'skipped' | 'budget'
export interface ModelCheck {
  text: ModelCheckStatus
  tool: ModelCheckStatus
  latencyMs: number
}
type Usage = Pick<UsageRecord, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoningTokens' | 'durationMs'>
interface Options {
  fetch?: typeof globalThis.fetch
  signal?: AbortSignal
  timeoutMs?: number
  blocked(): boolean
  onUsage(usage: Usage): void
}

// No execute callback, session, system prompt, history, registered tools or arbitrary input.
const echo = tool({
  description: 'Echo one test code.',
  inputSchema: jsonSchema<{ code: string }>({
    type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false,
  }),
})
function exactCode(input: unknown, code: string) {
  return typeof input === 'object' && input !== null && !Array.isArray(input) &&
    Object.keys(input).length === 1 && Object.hasOwn(input, 'code') && (input as { code: unknown }).code === code
}

/** Stream two bounded challenges through the saved provider. Never return provider text or errors. */
export async function checkConnectionModel(c: ResolvedConnection, modelId: string, o: Options): Promise<ModelCheck> {
  if (!c.enabled || c.keySource === 'missing' || !c.models.includes(modelId)) throw new Error('Model unavailable')
  const start = Date.now()
  const fetch = o.fetch ?? globalThis.fetch
  const model = connectionModel(c, modelId, { fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }) })
  async function check(asTool: boolean): Promise<ModelCheckStatus> {
    if (o.signal?.aborted) return 'skipped'
    if (o.blocked()) return 'budget'
    const code = 'ODE-' + randomBytes(3).toString('hex').toUpperCase()
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 30_000)
    const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout
    const began = Date.now()
    try {
      const result = streamText({
        model,
        prompt: asTool
          ? `Call EchoCode exactly once with code "${code}". Do not output text.`
          : `Reply with exactly ${code} and nothing else.`,
        ...(asTool ? { tools: { EchoCode: echo } } : {}),
        maxOutputTokens: 256, maxRetries: 0, abortSignal: signal, onError: () => {},
      })
      let text = '', calls = 0, valid = false, finish: string | undefined
      for await (const part of result.fullStream) {
        if (part.type === 'error') throw part.error
        if (part.type === 'abort') return timeout.aborted ? 'timeout' : 'skipped'
        if (part.type === 'text-delta') text += part.text
        if (part.type === 'tool-call') {
          calls++
          valid = part.toolName === 'EchoCode' && !!part.toolCallId?.trim() && !part.invalid && !part.providerExecuted && exactCode(part.input, code)
        }
        if (part.type === 'finish-step') {
          finish = part.finishReason
          o.onUsage({
            inputTokens: part.usage.inputTokens ?? 0,
            outputTokens: part.usage.outputTokens ?? 0,
            cacheReadTokens: part.usage.inputTokenDetails?.cacheReadTokens,
            cacheWriteTokens: part.usage.inputTokenDetails?.cacheWriteTokens,
            reasoningTokens: part.usage.outputTokenDetails?.reasoningTokens,
            durationMs: Date.now() - began,
          })
        }
      }
      if (signal.aborted) return timeout.aborted ? 'timeout' : 'skipped'
      if (finish === 'length') return 'truncated'
      if (finish !== 'stop' && finish !== 'tool-calls') return 'error'
      const ok = asTool ? calls === 1 && valid && !text.trim() : finish === 'stop' && calls === 0 && text.trim() === code
      return ok ? 'ok' : 'mismatch'
    } catch (e) {
      if (signal.aborted) return timeout.aborted ? 'timeout' : 'skipped'
      const status = (e as { statusCode?: unknown })?.statusCode
      if (status === 401 || status === 403) return 'auth'
      if (status === 429) return 'rate'
      return 'error'
    }
  }
  const text = await check(false)
  const tool = text === 'ok' || text === 'mismatch' || text === 'truncated' ? await check(true) : 'skipped'
  return { text, tool, latencyMs: Date.now() - start }
}
