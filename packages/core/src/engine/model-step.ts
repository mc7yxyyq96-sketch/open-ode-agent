// one model call of a turn (stream, stall timers, retry with backoff, reactive overflow recovery)
import { streamText, type ToolSet } from 'ai'
import type { localModelSettings } from '../context/local-model'
import type { ImageDescription } from '../context/vision-relay'
import type { AgentEvent } from '../events'
import { mergeProviderMeta } from '../provider/vendors'
import { abortableSleep, backoffDelay, classifyStreamError, overflowAdvice, StreamTimeoutError, type OnOverflow, type OverflowOutcome, type RetryBudget, type StreamSettings } from '../resilience'
import type { SessionStore } from '../session/store'
import { noteReasoning, type ProviderMeta, type ReasoningBlock } from './helpers'
import { PLAN_OPENING, PLAN_EXECUTION } from './plan-first'
import { workPlanningCall, type WorkPlanning } from './work-plan'
import { developmentPlanningCall, type DevelopmentPlan } from './development-plan'
import { teamPlanningCall } from './team-planner'
import { isModelThinkingActive, prepareStepCall, type ReportedUsage } from './model-call-prep'
import { slowChat, type OnSlow } from './slow-chat'
import type { SessionOptions } from './types'

export interface ModelStepDeps {
  o: SessionOptions
  modelId?: string
  id: string
  store: SessionStore
  streamCfg: Required<StreamSettings>
  retryBudget: RetryBudget
  systemText: () => string
  toolSet: () => ToolSet
  local: boolean
  localCfg: ReturnType<typeof localModelSettings>
  vision: boolean
  maxImages: number
  maxPixels: number
  compactImages: boolean
  window: () => number
  currentTokens?: () => number
  threshold: number
  setReported: (r: ReportedUsage) => void
  onGiveUp?: (message: string) => void
  /** reactive context-window overflow recovery: clamp window, compact once or twice, and retry the step */
  onOverflow?: OnOverflow
  onSlow?: OnSlow // a long chat the model does not start answering in time: compact it once and send the step again
}

export interface ModelStepResult {
  textOut: string
  reasoningOut: string
  reasoningBlocks: ReasoningBlock[]
  textMeta: ProviderMeta | undefined
  calls: Array<{ toolCallId: string; toolName: string; input: any; meta?: ProviderMeta }>
}

type StepPolicy = { work: WorkPlanning } | { development: DevelopmentPlan } | { summary: string } | { planTeam: number; brief: string } | 'plan' | 'execute'

export function createModelStep({
  o, modelId: rawModelId, id, store, streamCfg, retryBudget, systemText, toolSet, local, localCfg,
  vision, maxImages, maxPixels, compactImages, window, currentTokens = () => 0, threshold, setReported, onGiveUp, onOverflow, onSlow,
}: ModelStepDeps) {
  const modelId = rawModelId ?? (typeof o.model === 'string' ? o.model : `${o.model.provider}/${o.model.modelId}`)
  async function* modelStep(signal: AbortSignal | undefined, descriptions: Map<string, ImageDescription> | undefined, step = 1, policy?: StepPolicy): AsyncGenerator<AgentEvent, ModelStepResult | undefined> {
    const planner = typeof policy === 'object' && 'planTeam' in policy
      ? teamPlanningCall(policy.planTeam, policy.brief, window(), isModelThinkingActive(o.model))
      : typeof policy === 'object' && 'work' in policy
        ? workPlanningCall(policy.work, window(), isModelThinkingActive(o.model))
        : typeof policy === 'object' && 'development' in policy
        ? developmentPlanningCall(policy.development, window(), isModelThinkingActive(o.model)) : undefined
    const suffix = policy === 'plan' ? PLAN_OPENING : policy === 'execute' ? PLAN_EXECUTION : policy && 'summary' in policy ? policy.summary : undefined
    let stepT0 = Date.now()
    let textOut = ''
    let reasoningOut = ''
    let reasoningSeg = ''
    let reasoningBlocks: ReasoningBlock[] = []
    let textMeta: ProviderMeta | undefined
    let calls: Array<{ toolCallId: string; toolName: string; input: any; meta?: ProviderMeta }> = []
    let retries = 0, resumed = 0, overflowTries = 0, overflow: OverflowOutcome | undefined
    const slow = slowChat(onSlow)
    for (let attempt = 0; ; attempt++) {
      stepT0 = Date.now()
      textOut = ''
      reasoningOut = ''
      reasoningSeg = ''
      reasoningBlocks = []
      textMeta = undefined
      calls = []
      const timeout = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const arm = (phase: 'header' | 'chunk') => {
        clearTimeout(timer)
        const ms = phase === 'header' ? streamCfg.headerTimeoutMs : streamCfg.chunkTimeoutMs
        if (ms > 0) timer = setTimeout(() => timeout.abort(new StreamTimeoutError(phase, ms)), ms)
      }
      let started = false
      let invalidPlan = false
      let completePlan = false
      try {
        arm('header')
        const prep = planner ?? prepareStepCall(
          { model: o.model, modelId, id, store, local, localCfg, vision, maxImages, maxPixels, compactImages, window, currentTokens },
          descriptions,
        )
        const tools: ToolSet = planner?.tools ?? (typeof policy === 'object' ? {} : toolSet())
        const result = streamText({
          model: o.model,
          system: planner?.system ?? (suffix ? systemText() + "\n\n" + suffix : systemText()),
          messages: prep.sent,
          ...(policy && typeof policy === 'object' && 'work' in policy && policy.work.retry
            ? { toolChoice: { type: 'tool' as const, toolName: policy.work.phase } } : {}),
          tools: policy === 'plan' ? { TodoWrite: tools.TodoWrite! } : tools,
          maxOutputTokens: prep.maxOutputTokens,
          ...(prep.providerOptions ? { providerOptions: prep.providerOptions } : {}),
          abortSignal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
          maxRetries: 0,
          onError: () => {},
        })
        for await (const part of result.fullStream) {
          if (part.type !== 'start' && part.type !== 'start-step') {
            started = true
            arm('chunk')
          }
          // The planner is a private, one-off tool selection. Only emit usage, retries
          // and errors. Never expose its draft as an assistant answer or child result.
          if (planner && (part.type === 'reasoning-start' || part.type === 'reasoning-end' || part.type === 'reasoning-delta')) continue
          if (part.type === 'reasoning-start' || part.type === 'reasoning-end') {
            noteReasoning(reasoningBlocks, part.id, '', (part as any).providerMetadata)
          } else if (part.type === 'reasoning-delta') {
            noteReasoning(reasoningBlocks, part.id, part.text, (part as any).providerMetadata)
            reasoningOut += part.text
            reasoningSeg += part.text
            if (part.text) yield { type: 'reasoning.delta', text: part.text }
          } else if (part.type === 'text-start' || part.type === 'text-end') {
            textMeta = mergeProviderMeta(textMeta, (part as any).providerMetadata)
          } else if (part.type === 'text-delta') {
            textMeta = mergeProviderMeta(textMeta, (part as any).providerMetadata)
            if (reasoningSeg) {
              yield { type: 'reasoning.done', text: reasoningSeg }
              reasoningSeg = ''
            }
            textOut += part.text
            if (policy !== 'plan' && !planner) yield { type: 'message.delta', text: part.text }
          } else if (part.type === 'tool-call') {
            if (planner && (part.invalid || part.providerExecuted || !part.toolCallId?.trim())) invalidPlan = true
            if (reasoningSeg) {
              yield { type: 'reasoning.done', text: reasoningSeg }
              reasoningSeg = ''
            }
            const meta = (part as any).providerMetadata as ProviderMeta | undefined
            calls.push({ toolCallId: part.toolCallId, toolName: part.toolName, input: part.input, ...(meta && Object.keys(meta).length ? { meta } : {}) })
          } else if (part.type === 'finish-step') {
            completePlan = part.finishReason === 'tool-calls' || part.finishReason === 'stop'
            yield {
              type: 'usage',
              inputTokens: part.usage.inputTokens ?? 0,
              outputTokens: part.usage.outputTokens ?? 0,
              cacheReadTokens: part.usage.inputTokenDetails?.cacheReadTokens,
              ...(part.usage.inputTokenDetails?.cacheWriteTokens ? { cacheWriteTokens: part.usage.inputTokenDetails.cacheWriteTokens } : {}),
              reasoningTokens: part.usage.outputTokenDetails?.reasoningTokens,
              durationMs: Date.now() - stepT0,
            }
            stepT0 = Date.now()
            if (part.usage.inputTokens && !planner) {
              setReported({ tokens: part.usage.inputTokens, outputTokens: part.usage.outputTokens ?? 0, count: prep.callCount })
              yield { type: 'context.usage', tokens: part.usage.inputTokens + (part.usage.outputTokens ?? 0), window: window(), threshold }
            }
          } else if (part.type === 'error') {
            throw part.error
          } else if (part.type === 'abort') {
            if (timeout.signal.aborted && !signal?.aborted) throw timeout.signal.reason
            { yield { type: 'done', reason: 'aborted' }; return undefined }
          }
        }
        if (timeout.signal.aborted && !signal?.aborted) throw timeout.signal.reason
        if (planner) {
          if (invalidPlan || !completePlan || textOut.trim()) calls = []
          textOut = ''
        }
        if (retries > 0) yield { type: 'stream.recovered', attempts: retries }
        break
      } catch (e: any) {
        clearTimeout(timer)
        if (signal?.aborted) { yield { type: 'done', reason: 'aborted' }; return undefined }
        const c = classifyStreamError(timeout.signal.aborted ? timeout.signal.reason : e)
        if (!planner && (c.contextOverflow || c.problem === 'context') && overflowTries < 2 && onOverflow) {
          overflowTries++
          const next = yield* onOverflow(c.limit ?? c.contextLimit, signal)
          if (next === 'compacted' || !overflow) overflow = next
          if (signal?.aborted) { yield { type: 'done', reason: 'aborted' }; return undefined }
          if (next === 'compacted') { attempt = -1; continue }
        }
        const discarded = !planner && started && (textOut.length > 0 || reasoningOut.length > 0)
        if (!planner && (yield* slow.after(c, discarded, signal))) { attempt = -1; continue }
        if (signal?.aborted) { yield { type: 'done', reason: 'aborted' }; return undefined }
        const out = !c.retryable || attempt >= streamCfg.maxRetries || !retryBudget.take()
        const resume = out && c.retryable && step > 1 && resumed < streamCfg.resumeTries
        if (out && !resume) {
          const gaveUp = c.retryable && attempt > 0 ? ` (gave up after ${attempt} ${attempt === 1 ? 'retry' : 'retries'})` : c.retryable && streamCfg.maxRetries > 0 && attempt < streamCfg.maxRetries ? ' (retry budget used up)' : ''
          const base = `${c.message}${gaveUp}`
          if (c.retryable) onGiveUp?.(base)
          yield { type: 'error', message: `${base}${c.problem === 'context' || c.contextOverflow ? overflowAdvice(overflow, base) : ''}${slow.advice(c)}` }
          { yield { type: 'done', reason: 'error' }; return undefined }
        }
        const delayMs = resume ? streamCfg.resumeDelayMs * 2 ** resumed++ : backoffDelay(attempt + 1, c, streamCfg)
        retries++
        yield {
          type: 'stream.retry',
          ...(resume ? { attempt: resumed, maxAttempts: streamCfg.resumeTries } : { attempt: attempt + 1, maxAttempts: streamCfg.maxRetries }),
          delayMs, kind: c.kind!, ...(c.status !== undefined ? { status: c.status } : {}),
          message: c.message, discarded, ...(resume ? { resume: true as const } : {}),
        }
        if (!(await abortableSleep(delayMs, signal))) { yield { type: 'done', reason: 'aborted' }; return undefined }
        if (resume) attempt = -1
      } finally { clearTimeout(timer) }
    }
    if (reasoningSeg) yield { type: 'reasoning.done', text: reasoningSeg }
    if (policy === 'plan') textOut = ''
    if (textOut) yield { type: 'message.done', text: textOut }
    return { textOut, reasoningOut, reasoningBlocks, textMeta, calls }
  }
  return modelStep
}
