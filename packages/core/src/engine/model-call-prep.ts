import type { JSONObject } from '@ai-sdk/provider'
import type { LanguageModel, ModelMessage } from 'ai'
import { hasUnsignedAnthropicToolTurn, maxOutputTokensFor, sanitizeContextMessages, contextMessages } from '../context/compact'
import { attachToolImages } from '../context/images'
import { dropOldReasoning, freshImages, withImageHint, type localModelSettings } from '../context/local-model'
import type { ImageDescription } from '../context/vision-relay'
import { resolveRootSessionId } from '../provider/affinity'
import { THINKING_OPTION_NS } from '../provider/connection-model'
import { mergeProviderMeta, type ThinkingLevel, type VendorId } from '../provider/vendors'
import type { SessionStore } from '../session/store'

export interface ReportedUsage {
  tokens: number
  outputTokens?: number
  count: number
}

export interface StepPrepInput {
  model: LanguageModel
  modelId: string
  id: string
  store: SessionStore
  local: boolean
  localCfg: ReturnType<typeof localModelSettings>
  vision: boolean
  maxImages: number
  maxPixels: number
  compactImages: boolean
  window: () => number
  currentTokens: () => number
}

export function inferModelVendor(model: LanguageModel, modelId: string): VendorId | undefined {
  const m = model as any
  if (typeof m?.vendorId === 'string') return m.vendorId as VendorId
  const p = String(m?.provider ?? '').toLowerCase()
  if (p === 'mock') return undefined
  if (p.includes('anthropic') || /^anthropic\//i.test(modelId)) return 'anthropic'
  if (p.includes('openai.responses') || /^openai\//i.test(modelId)) return 'openai'
  if (p.includes('google') || /gemini/i.test(modelId)) return 'gemini'
  if (p.includes('deepseek') || /^deepseek\//i.test(modelId)) return 'deepseek'
  if (/qwen/i.test(modelId)) return 'qwen'
  if (/kimi|moonshot/i.test(modelId)) return 'kimi'
  if (/glm/i.test(modelId)) return 'glm'
  return 'generic'
}

export function isModelThinkingActive(model: LanguageModel): boolean {
  const t = (model as any)?.configuredThinking as ThinkingLevel | undefined
  return t !== undefined && t !== 'off'
}

export function isOpenAIChatModel(model: LanguageModel): boolean {
  const m = model as any
  if (typeof m?.wireProtocol === 'string') return m.wireProtocol === 'openai-chat'
  return String(m?.provider ?? '').toLowerCase().endsWith('.chat')
}

export function prepareStepCall(d: StepPrepInput, descriptions: Map<string, ImageDescription> | undefined) {
  const stored = d.store.get(d.id)!
  const callCount = stored.messages.length
  const ctx = contextMessages(stored.messages, stored.meta.compactions)
  const fastLook = d.local && d.localCfg.fastVision && d.vision ? freshImages(ctx) : undefined
  let sent: ModelMessage[] = attachToolImages(d.local ? dropOldReasoning(ctx) : ctx, {
    vision: d.vision,
    maxImages: d.maxImages,
    descriptions,
    maxPixels: d.maxPixels,
    compactImages: d.compactImages,
    toolImagePlacement: isOpenAIChatModel(d.model) ? 'user' : 'tool',
  }).messages
  if (fastLook === 'user') sent = withImageHint(sent)

  const isMock = (d.model as any)?.provider === 'mock'
  const vendor = inferModelVendor(d.model, d.modelId)
  const configuredThinking = isModelThinkingActive(d.model) && !fastLook
  const forceNoThinking = !isMock && vendor === 'anthropic' && configuredThinking && hasUnsignedAnthropicToolTurn(sent)
  if (!isMock) {
    sent = sanitizeContextMessages(sent, { vendor, thinking: configuredThinking && !forceNoThinking })
  }

  let providerOptions: Record<string, JSONObject> | undefined
  if (!isMock && d.id) {
    const rootSessionId = resolveRootSessionId(d.store, d.id)
    providerOptions = mergeProviderMeta(providerOptions, { [THINKING_OPTION_NS]: { sessionId: rootSessionId } }) as Record<string, JSONObject>
  }
  if (fastLook || forceNoThinking) {
    providerOptions = mergeProviderMeta(providerOptions, { [THINKING_OPTION_NS]: { thinking: 'off' } }) as Record<string, JSONObject>
  }
  const maxOutputTokens = maxOutputTokensFor(d.window(), d.currentTokens(), configuredThinking && !forceNoThinking)
  return { callCount, sent, maxOutputTokens, providerOptions }
}
