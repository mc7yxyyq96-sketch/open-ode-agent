// INV-6d3: the Connections page's price table — ¥ per 1M tokens in / cached in / out, per model or `*` (every
// other model). The server keeps the same table (`Connection.prices`, INV-6d2) and checks it again; this file only
// turns it into editable rows and back. Pure.
import type { ConnectionSummary } from '@ode/server'
import { isValidModelId } from '../../../../../../packages/core/src/provider/presets'
import { t } from '../i18n'

export type ConnPrices = NonNullable<ConnectionSummary['prices']>
export interface PriceRow {
  model: string
  in: string
  cachedIn: string
  out: string
}

/** same ceiling as core's CONN_PRICE_MAX: a bigger number is surely a typo */
export const PRICE_MAX = 10_000
const s = (n: number | undefined) => (n === undefined ? '' : String(n))

/** the saved table as rows: `*` first, then models A–Z */
export function pricesToRows(p: ConnectionSummary['prices']): PriceRow[] {
  return Object.entries(p ?? {})
    .sort(([a], [b]) => (a === '*' ? -1 : b === '*' ? 1 : a.localeCompare(b)))
    .map(([model, v]) => ({ model, in: s(v.in), cachedIn: s(v.cachedIn), out: s(v.out) }))
}

const blank = (r: PriceRow) => !r.model.trim() && !r.in.trim() && !r.cachedIn.trim() && !r.out.trim()
const num = (v: string) => {
  const n = Number(v.trim())
  return v.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= PRICE_MAX ? n : undefined
}

/** rows → the table to save (null = no prices, clears it), or the first problem in words */
export function rowsToPrices(rows: PriceRow[]): { prices: ConnPrices | null; error?: undefined } | { error: string; row: number } {
  const out: ConnPrices = {}
  for (const [i, r] of rows.entries()) {
    if (blank(r)) continue
    const model = r.model.trim() || '*'
    if (model !== '*' && !isValidModelId(model)) return { error: t('“{model}” is not a model id', { model: model.slice(0, 40) }), row: i }
    if (Object.hasOwn(out, model)) return { error: model === '*' ? t('“Every other model” is listed twice') : t('{model} is listed twice', { model }), row: i }
    const pin = num(r.in)
    const pout = num(r.out)
    const pc = r.cachedIn.trim() ? num(r.cachedIn) : undefined
    if (pin === undefined || pout === undefined || (r.cachedIn.trim() && pc === undefined)) return { error: t('Prices are numbers from 0 to {max} (¥ per 1M tokens); input and output are needed', { max: PRICE_MAX }), row: i }
    out[model] = { in: pin, out: pout, ...(pc !== undefined ? { cachedIn: pc } : {}) }
  }
  return { prices: Object.keys(out).length ? out : null }
}

/** has the table changed from what is saved */
export function pricesDirty(rows: PriceRow[], saved: ConnectionSummary['prices']): boolean {
  const r = rowsToPrices(rows)
  if ('row' in r) return true
  const s = rowsToPrices(pricesToRows(saved))
  return JSON.stringify(r.prices ?? {}) !== JSON.stringify(('prices' in s && s.prices) || {})
}

/** which on models get a price from the table (own row, else `*`) */
export function pricedModels(c: Pick<ConnectionSummary, 'models' | 'prices'>): { priced: number; on: number } {
  const on = c.models.filter((m) => m.enabled)
  const p = c.prices ?? {}
  return { priced: on.filter((m) => Object.hasOwn(p, m.id) || Object.hasOwn(p, '*')).length, on: on.length }
}

/** the connections whose cost the app can't know unless you type it in (not the built-in vendors) */
export const takesPrices = (c: Pick<ConnectionSummary, 'builtin' | 'preset'>) => !c.builtin
