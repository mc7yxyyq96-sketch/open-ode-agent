import type { UsageResponse } from '@ode/server'
import { t as tr } from '../i18n'
import { baseName, samePath } from './paths'

export type UsageDay = UsageResponse['days'][number]
export type UsageSession = UsageResponse['sessions'][number]
export type Metric = 'cost' | 'tokens'

/** "$0.42", "$0.0031", "<$0.0001", "$0" */
export function fmtUSD(n: number) {
  if (!n) return '$0'
  if (n < 0.0001) return '<$0.0001'
  if (n < 0.01) return `$${n.toFixed(4)}`
  if (n < 100) return `$${n.toFixed(2)}`
  return `$${Math.round(n).toLocaleString('en-US')}`
}
export const USD_TO_CNY = 7.25
/** Approximate CNY reference alongside USD ledger totals so SpendLimit (¥) and Usage ($) reconcile cleanly. */
export function fmtApproxCny(usd: number, rate = USD_TO_CNY): string {
  const cny = usd * rate
  if (!(cny > 0)) return '¥0.00'
  if (cny < 0.01) return '<¥0.01'
  return `≈¥${cny < 100 ? cny.toFixed(2) : Math.round(cny).toLocaleString('en-US')}`
}
/** Axis values: two significant digits, so a $0.025 grid line doesn't read as $0.03. */
export const fmtAxisUSD = (v: number) => (v ? `$${+v.toPrecision(2)}` : '$0')
export const fmtPct = (x: number | null | undefined) => (x == null ? '—' : `${Math.round(x * 100)}%`)
export const fmtRate = (x: number | null | undefined) => (x == null ? '—' : x >= 100 ? `${Math.round(x)}` : x.toFixed(1))

/** Round a chart maximum up to 1/2/2.5/5 × 10^k so the grid lines land on readable values. */
export function niceMax(v: number) {
  if (!(v > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p + 1e-12) return m * p
  return 10 * p
}

/** Stacked segments of one day's bar as fractions of the chart max (cost: one segment). */
export function barSegments(d: UsageDay, metric: Metric, max: number) {
  if (metric === 'cost') return [{ key: 'cost', frac: d.costUSD / max }]
  const fresh = Math.max(0, d.inputTokens - d.cacheReadTokens)
  return [
    { key: 'cached', frac: d.cacheReadTokens / max },
    { key: 'fresh', frac: fresh / max },
    { key: 'output', frac: d.outputTokens / max },
  ]
}
export const dayValue = (d: UsageDay, metric: Metric) => (metric === 'cost' ? d.costUSD : d.inputTokens + d.outputTokens)
export const chartMax = (days: UsageDay[], metric: Metric) => niceMax(Math.max(0, ...days.map((d) => dayValue(d, metric))))

export const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Axis label for a YYYY-MM-DD day: "Today", the weekday within the last week, else "Oct 3". */
export function dayLabel(day: string, today: string, long = false) {
  const t = Date.parse(day + 'T00:00:00Z')
  const ago = Math.round((Date.parse(today + 'T00:00:00Z') - t) / 86400_000)
  const d = new Date(t)
  const md = tr('{mon} {d}', { mon: tr(MON[d.getUTCMonth()]!), d: d.getUTCDate() })
  const wd = tr(WD[d.getUTCDay()]!)
  if (long) return tr('{wd}, {md}', { wd, md }) + (ago === 0 ? tr(' · today') : ago === 1 ? tr(' · yesterday') : '')
  if (ago === 0) return tr('Today')
  if (ago < 7) return wd
  return md
}

/** Show an axis label under every bar for short ranges, every few bars for long ones (today always). */
export const showTick = (i: number, n: number) => n <= 14 || i === n - 1 || (n - 1 - i) % Math.ceil(n / 8) === 0

export const sessionLabel = (s: UsageSession) => s.title || (s.exists ? tr('Untitled session') : s.sessionId.includes(':') ? tr('CLI run · pid {pid}', { pid: s.sessionId.split(':')[1] }) : tr('Deleted session'))

/** Short folder name: last path segment, or "~" for the home dir. */
export const folderName = (cwd: string, home?: string) => (home && samePath(cwd, home) ? '~' : baseName(cwd) || cwd)

/** Composer ring hover card: context window fill plus this session's token totals. */
export function ringBreakdown(context: { tokens: number; window: number; threshold: number }, usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUSD: number }) {
  const tokens = Number.isFinite(context.tokens) ? Math.max(0, context.tokens) : 0
  const win = Number.isFinite(context.window) && context.window > 0 ? context.window : 0
  const threshold = Number.isFinite(context.threshold) && context.threshold > 0 ? context.threshold : 0.8
  const ratio = win > 0 ? tokens / win : 0
  const fill = Math.min(1, Math.max(0, ratio))
  const over = win > 0 && tokens > win
  return {
    fill,
    ratio,
    pct: Math.round(ratio * 100),
    over,
    overTokens: over ? tokens - win : 0,
    threshold,
    left: win > 0 ? Math.max(0, Math.round(win * threshold) - tokens) : 0,
    near: over || (win > 0 && fill >= threshold * 0.85),
    cacheHit: usage.inputTokens > 0 ? usage.cacheReadTokens / usage.inputTokens : null,
    fresh: Math.max(0, usage.inputTokens - usage.cacheReadTokens),
  }
}
