import { estimateDeepSeekCostUSD } from '../provider/deepseek'
import { isValidModelId } from '../provider/presets'
import { USD_TO_CNY } from './spend-day'

/**
 * INV-6d2 花钱心里有数: a relay or other OpenAI-compatible connection has no list price we know, so the user writes
 * its price on the connection (`prices` in connections.json: ¥ per 1M tokens in / cached in / out, per model or `*`
 * for all its models). With a price the forecast, the live spend, the per-turn budget and the daily limit treat that
 * connection like DeepSeek. Without one it stays unpriced (cost unknown, not zero). Pure: no file or network access.
 */
export interface ConnPrice {
  /** ¥ per 1M input tokens not served from the prompt cache */
  in: number
  /** ¥ per 1M input tokens served from the cache (defaults to `in`: no cache discount assumed) */
  cachedIn?: number
  /** ¥ per 1M output tokens */
  out: number
}

/** model id (or `*` for every model of the connection) → price */
export type ConnPrices = Record<string, ConnPrice>

/** a price above this (¥ per 1M tokens) is surely a typo */
export const CONN_PRICE_MAX = 10_000

const num = (v: unknown, what: string): number => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > CONN_PRICE_MAX) throw new Error(`${what} must be a number from 0 to ${CONN_PRICE_MAX} (¥ per 1M tokens)`)
  return n
}

/** Validates a price table from a request or the file; throws with a readable message. At most 200 entries. */
export function cleanConnPrices(x: unknown): ConnPrices {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('prices must be an object: { "<model or *>": { in, out, cachedIn? } }')
  const entries = Object.entries(x as Record<string, unknown>)
  if (entries.length > 200) throw new Error('prices: at most 200 models')
  const out: ConnPrices = {}
  for (const [k, v] of entries) {
    if (k !== '*' && !isValidModelId(k)) throw new Error(`prices: invalid model id "${k.slice(0, 40)}"`)
    const p = (v ?? {}) as Record<string, unknown>
    const price: ConnPrice = { in: num(p.in, `prices.${k}.in`), out: num(p.out, `prices.${k}.out`) }
    if (p.cachedIn !== undefined && p.cachedIn !== null && p.cachedIn !== '') price.cachedIn = num(p.cachedIn, `prices.${k}.cachedIn`)
    out[k] = price
  }
  return out
}

/** The price of `model` on `provider` (`conn:<id>`): the model's own entry, else the connection's `*` entry. */
export function connPriceFor(provider: string, model: string, connections: readonly { id: string; prices?: ConnPrices }[] = []): ConnPrice | undefined {
  if (!provider.startsWith('conn:')) return undefined
  const prices = connections.find((c) => `conn:${c.id}` === provider)?.prices
  if (!prices || typeof prices !== 'object') return undefined
  const p = Object.hasOwn(prices, model) ? prices[model] : Object.hasOwn(prices, '*') ? prices['*'] : undefined
  if (!p || !Number.isFinite(p.in) || !Number.isFinite(p.out)) return undefined
  return p
}

/** the price as the forecast's live rate (¥ per 1M) */
export const connRateCny = (p: ConnPrice) => ({ in: p.in, cachedIn: p.cachedIn ?? p.in, out: p.out })

/** One call's cost in USD (the ledger keeps USD) from a ¥ price. */
export function connCostUSD(p: ConnPrice, u: { inputTokens: number; cacheReadTokens?: number; outputTokens: number }): number {
  const r = connRateCny(p)
  const cached = Math.min(Math.max(0, u.cacheReadTokens ?? 0), u.inputTokens)
  return ((u.inputTokens - cached) * r.in + cached * r.cachedIn + u.outputTokens * r.out) / 1e6 / USD_TO_CNY
}

/**
 * One call's estimated cost in USD for the usage ledger: DeepSeek's list price, or the connection's own price table
 * (INV-6d2); undefined when no price is known.
 */
export function usageCostUSD(
  provider: string,
  model: string,
  u: { inputTokens: number; cacheReadTokens?: number; outputTokens: number },
  connections: readonly { id: string; prices?: ConnPrices }[] = [],
  at?: Date,
): number | undefined {
  if (provider === 'deepseek') return estimateDeepSeekCostUSD(model, u, at)
  const p = connPriceFor(provider, model, connections)
  return p ? connCostUSD(p, u) : undefined
}

/** `/cost price <in> <out> [cached] [all]` → the entry to save (all: the `*` entry for every model of the connection) */
export function parsePriceArgs(args: string): { key: 'model' | '*'; price: ConnPrice } | { clear: 'model' | '*' } | { error: string } {
  const w = args.trim().split(/\s+/).filter(Boolean)
  const all = w.some((x) => x === 'all' || x === '*' || x === '--all')
  const rest = w.filter((x) => x !== 'all' && x !== '*' && x !== '--all')
  const key = all ? '*' : 'model'
  if (rest.length === 1 && (rest[0] === 'off' || rest[0] === 'clear')) return { clear: key }
  if (rest.length < 2 || rest.length > 3) return { error: 'usage' }
  try {
    const [i, o, c] = rest
    const price = cleanConnPrices({ x: { in: i, out: o, ...(c !== undefined ? { cachedIn: c } : {}) } }).x!
    return { key, price }
  } catch (e) {
    return { error: (e as Error).message.replace(/prices\.x\./g, '') }
  }
}
