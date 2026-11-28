// BL-342 part 12: GET /api/model-choices (the Auto-review model picker), moved out of createApp (app.ts).
import { deepSeekListPriceCny, isDeepSeekPeak } from '@ode/core'
import type { Hono } from 'hono'
import type { ConfigResponse, ModelChoiceModel, ModelChoicesResponse } from './protocol'

export interface StartRouteOptions {
  config: () => ConfigResponse
  warm?: () => Promise<unknown> // t261u: check keyless local model servers first
}

export function startRoutes(app: Hono, o: StartRouteOptions): void {
  app.get('/api/model-choices', async (c) => (await o.warm?.(), c.json(modelChoicesOf(o.config()))))
}

/** BL-146: the models usable right now, each with its own thinking levels (no key names or connection details) */
export function modelChoicesOf(cfg: ConfigResponse): ModelChoicesResponse {
  const choices = cfg.providers
    .filter((p) => p.available && p.reachable !== false && p.models.length) // t261u: a stopped local server is not connected
    .map((p) => ({
      provider: p.id,
      ...(p.label ? { label: p.label } : {}),
      defaultModel: p.defaultModel,
      models: p.models.map((m) => ({ id: m, thinking: p.modelThinking?.[m] ?? p.thinking, ...(p.modelInfo?.[m] ?? {}), ...modelPrice(p.id, p.connection?.preset, m) })),
    }))
  const def = choices.find((ch) => ch.provider === cfg.defaultProvider)
  const deepseekListed = choices.some((ch) => ch.models.some((m) => m.price) && (ch.provider === 'deepseek' || cfg.providers.find((p) => p.id === ch.provider)?.connection?.preset === 'deepseek'))
  return { choices, ...(def ? { defaultProvider: def.provider, defaultModel: def.defaultModel } : {}), ...(deepseekListed && isDeepSeekPeak(new Date()) ? { peakNow: true } : {}) }
}
/** BL-148: what a model costs, when we know (DeepSeek list prices; the mock is free; other connections unknown) */
function modelPrice(provider: string, preset: string | undefined, model: string): { price?: ModelChoiceModel['price']; free?: true } {
  if (provider === 'mock') return { free: true }
  if (provider !== 'deepseek' && preset !== 'deepseek') return {}
  const price = deepSeekListPriceCny(model)
  return price ? { price } : {}
}
