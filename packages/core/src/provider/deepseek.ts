import type { LanguageModelV4Usage } from '@ai-sdk/provider'
import { USD_TO_CNY } from '../session/spend-day'

/**
 * DeepSeek reports cache hits as `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`
 * (not OpenAI's `prompt_tokens_details.cached_tokens`), so the stock converter sees 0 cached tokens.
 */
export function convertDeepSeekUsage(usage: any): LanguageModelV4Usage {
  if (usage == null) {
    return {
      inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    }
  }
  const prompt = usage.prompt_tokens ?? 0
  const completion = usage.completion_tokens ?? 0
  const cacheRead = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0
  const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? 0
  return {
    inputTokens: { total: prompt, noCache: prompt - cacheRead, cacheRead, cacheWrite: undefined },
    outputTokens: { total: completion, text: Math.max(0, completion - reasoning), reasoning },
    raw: usage,
  }
}

/** USD per 1M tokens (off-peak; peak is 2x). api-docs.deepseek.com/quick_start/pricing, checked 2026-10-28. */
export const DEEPSEEK_PRICES: Record<string, { hit: number; miss: number; out: number }> = {
  'deepseek-flash': { hit: 0.003, miss: 0.15, out: 0.6 },
  'deepseek-v4-pro': { hit: 0.022, miss: 0.66, out: 1.98 },
}
// legacy names are served by deepseek-flash and billed at the Flash price
for (const alias of ['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-flash']) DEEPSEEK_PRICES[alias] = DEEPSEEK_PRICES['deepseek-flash']!

/** BL-148: a model's list price in CNY per 1M tokens (off-peak), for showing next to a model in a picker */
export interface ModelListPrice {
  /** input tokens that miss the cache */
  inCny: number
  /** input tokens served from the cache */
  cachedInCny: number
  outCny: number
}

/** BL-148: DeepSeek list price in CNY per 1M tokens (off-peak), or undefined for a model we have no price for */
export function deepSeekListPriceCny(model: string): ModelListPrice | undefined {
  const p = DEEPSEEK_PRICES[model]
  if (!p) return undefined
  const cny = (usd: number) => Math.round(usd * USD_TO_CNY * 1e4) / 1e4
  return { inCny: cny(p.miss), cachedInCny: cny(p.hit), outCny: cny(p.out) }
}

/** Peak: Mon–Fri 01:00–04:00 and 06:00–10:00 UTC (Chinese public holidays ignored). */
export function isDeepSeekPeak(d: Date): boolean {
  const day = d.getUTCDay()
  if (day === 0 || day === 6) return false
  const h = d.getUTCHours()
  return (h >= 1 && h < 4) || (h >= 6 && h < 10)
}

export function estimateDeepSeekCostUSD(
  model: string,
  u: { inputTokens: number; cacheReadTokens?: number; outputTokens: number },
  at = new Date(),
): number | undefined {
  const p = DEEPSEEK_PRICES[model]
  if (!p) return undefined
  const hit = u.cacheReadTokens ?? 0
  const k = isDeepSeekPeak(at) ? 2 : 1
  return (k * (hit * p.hit + (u.inputTokens - hit) * p.miss + u.outputTokens * p.out)) / 1e6
}
