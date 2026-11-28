/**
 * BL-109e: the "spend day" used by every daily cap (dev/smoke spend, eval spend, the combined cap).
 * The user lives in America/Los_Angeles, so a day runs from Pacific midnight to Pacific midnight
 * (PDT or PST, DST-aware) no matter what timezone the machine clock is set to. `ODE_SPEND_TZ`
 * (an IANA zone) overrides it.
 */
import type { UsageRecord } from './usage-ledger'

export const DEFAULT_SPEND_TZ = 'America/Los_Angeles'

/** CNY per USD for showing ¥ amounts (DeepSeek bills in CNY at roughly this rate; an estimate, not an invoice). */
export const USD_TO_CNY = 7.1

/** Daily limits the user approved (chat 2026-10-30): dev/smoke ¥0.5, evals ¥1, both together ¥1.5. */
export const SPEND_CAPS_CNY = { dev: 0.5, eval: 1, combined: 1.5 } as const

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** The spend-day zone: `ODE_SPEND_TZ` when it is a valid IANA zone, else America/Los_Angeles. */
export function spendTimeZone(env: Record<string, string | undefined> = process.env): string {
  const tz = env.ODE_SPEND_TZ?.trim()
  return tz && isTimeZone(tz) ? tz : DEFAULT_SPEND_TZ
}

const fmtCache = new Map<string, Intl.DateTimeFormat>()
function parts(ms: number, tz: string) {
  let f = fmtCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    fmtCache.set(tz, f)
  }
  const o: Record<string, number> = {}
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = Number(p.value)
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number }
}

/** Calendar day (YYYY-MM-DD) of an instant in `tz`. */
export function spendDay(at: Date | number | string, tz = DEFAULT_SPEND_TZ): string {
  const ms = typeof at === 'number' ? at : new Date(at).getTime()
  const p = parts(ms, tz)
  const z = (n: number) => String(n).padStart(2, '0')
  return `${p.year}-${z(p.month)}-${z(p.day)}`
}

/** Minutes east of UTC that `tz` is at the instant `ms` (e.g. -420 for PDT, -480 for PST). */
export function zoneOffsetMin(ms: number, tz = DEFAULT_SPEND_TZ): number {
  const p = parts(ms, tz)
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return Math.round((asUTC - Math.floor(ms / 1000) * 1000) / 60_000)
}

/** UTC instant of local midnight starting `day` in `tz` (DST-aware; midnight always exists in US zones). */
export function dayStart(day: string, tz = DEFAULT_SPEND_TZ): number {
  const [y, m, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d)
  // two passes settle the offset even when the day starts on the other side of a DST switch
  let t = guess - zoneOffsetMin(guess, tz) * 60_000
  t = guess - zoneOffsetMin(t, tz) * 60_000
  return t
}

/** [start, end) of the spend day containing `now`, the day label and when the caps reset. */
export function spendWindow(now: Date | number = Date.now(), tz = DEFAULT_SPEND_TZ) {
  const ms = typeof now === 'number' ? now : now.getTime()
  const day = spendDay(ms, tz)
  const start = dayStart(day, tz)
  const [y, m, d] = day.split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
  const end = dayStart(next, tz)
  return { day, tz, start, end, resetsInMs: end - ms }
}

/** "PDT" / "PST" / "UTC+8" style short label of `tz` at `ms`. */
export function zoneLabel(ms: number, tz = DEFAULT_SPEND_TZ): string {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((x) => x.type === 'timeZoneName')
  return p?.value ?? tz
}

/** Dev/smoke spend from the usage ledger on one spend day, in USD, plus calls without a price. */
export function ledgerDaySpend(recs: UsageRecord[], day: string, tz = DEFAULT_SPEND_TZ) {
  let usd = 0
  let calls = 0
  let unpriced = 0
  const byModel = new Map<string, number>()
  for (const r of recs) {
    if (spendDay(r.at, tz) !== day) continue
    calls++
    if (typeof r.costUSD === 'number') {
      usd += r.costUSD
      const k = `${r.provider}/${r.model}`
      byModel.set(k, (byModel.get(k) ?? 0) + r.costUSD)
    } else unpriced++
  }
  return { usd, cny: usd * USD_TO_CNY, calls, unpriced, byModel }
}
