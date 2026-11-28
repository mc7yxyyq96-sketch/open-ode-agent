// BL-111: helpers for the daily spend limit (Usage → Daily limit card, transcript notes). Pure, no React.
import type { SpendLimitStatus } from '@ode/core'

/** ¥ amount: 2 decimals, 3 under ¥0.1 so small dev spend still moves */
export function fmtYuan(n: number): string {
  if (!Number.isFinite(n)) return '—'
  return `¥${n !== 0 && Math.abs(n) < 0.1 ? n.toFixed(3) : n.toFixed(2)}`
}

/** "3h 05m" / "12m" until the limit resets */
export function fmtLeft(ms: number): string {
  const h = Math.floor(Math.max(0, ms) / 3600_000)
  const m = Math.floor((Math.max(0, ms) % 3600_000) / 60_000)
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

/** bar fill, 0…100 (a limit of 0 = no limit → empty bar) */
export const limitPct = (s: Pick<SpendLimitStatus, 'capCny' | 'spentCny'>) => (s.capCny > 0 ? Math.min(100, Math.max(0, (s.spentCny / s.capCny) * 100)) : 0)

/**
 * Parse the ¥ limit field: a number ≥ 0 (0 = no limit), at most 2 decimals kept; blank = back to the default (null).
 * `undefined` = not a valid amount.
 */
export function parseLimitInput(raw: string): number | null | undefined {
  const v = raw.trim().replace(/^[¥￥]/, '').trim()
  if (!v) return null
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(v)) return undefined
  const n = Math.round(Number(v) * 100) / 100
  return Number.isFinite(n) && n <= 100000 ? n : undefined
}
