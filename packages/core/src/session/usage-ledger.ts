import fs from 'node:fs'
import path from 'node:path'
import type { ProviderId } from '../provider'

/**
 * Append-only ledger of real (paid) model calls: one JSON line per model step, no prompt text and
 * never a key. It exists so spend can be audited after the fact (which process, folder and session
 * burnt how many tokens) instead of guessing from the provider balance.
 */
export interface UsageRecord {
  at: string
  source: 'cli' | 'server'
  pid: number
  provider: ProviderId
  model: string
  cwd: string
  sessionId?: string
  /** BL-351: bot id when the call belonged to a bot session (unused in Ode Agent) */
  botId?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  /** BL-052b: tokens written to the prompt cache (Anthropic) */
  cacheWriteTokens?: number
  reasoningTokens?: number
  costUSD?: number
  /** wall time of the call; lets the dashboard show output tokens/s */
  durationMs?: number
}

export const usageLogPath = (home: string) => path.join(home, '.ode', 'logs', 'usage.jsonl')

/** Mock runs are free and stay out of the ledger. */
export const isPaidProvider = (p: ProviderId) => p !== 'mock'

/**
 * BL-109e: a second ledger that collects paid calls across throwaway ODE_HOMEs (smoke checks, scratch
 * homes), so `agent --spend` sees the whole day's dev spend. Set ODE_SPEND_LEDGER to a file path;
 * eval runs strip it (their spend is counted from evals/results instead).
 */
export const spendLedgerPath = (env: Record<string, string | undefined> = process.env) => {
  const f = env.ODE_SPEND_LEDGER?.trim()
  return f ? path.resolve(f) : undefined
}

export function recordUsage(file: string, rec: UsageRecord, mirror = spendLedgerPath()): void {
  if (!isPaidProvider(rec.provider)) return
  const line = JSON.stringify(rec) + '\n'
  for (const f of mirror && path.resolve(mirror) !== path.resolve(file) ? [file, mirror] : [file]) {
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.appendFileSync(f, line, { mode: 0o600 })
    } catch {
      // auditing must never break a turn
    }
  }
}

export function readUsage(file: string, since?: Date): UsageRecord[] {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out: UsageRecord[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line) as UsageRecord
      if (since && Date.parse(r.at) < since.getTime()) continue
      out.push(r)
    } catch {
      // skip a torn line
    }
  }
  return out
}

export interface UsageGroup {
  key: string
  calls: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  costUSD: number
  first: string
  last: string
}

/** Totals grouped by `by` (e.g. model, cwd, pid, or hour = "YYYY-MM-DDTHH"), newest group last. */
export function summarizeUsage(recs: UsageRecord[], by: 'model' | 'cwd' | 'pid' | 'hour' | 'session' = 'model'): UsageGroup[] {
  const m = new Map<string, UsageGroup>()
  for (const r of recs) {
    const key =
      by === 'model' ? `${r.provider}/${r.model}` : by === 'cwd' ? r.cwd : by === 'pid' ? `${r.source}:${r.pid}` : by === 'hour' ? r.at.slice(0, 13) : (r.sessionId ?? '-')
    const g = m.get(key) ?? { key, calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUSD: 0, first: r.at, last: r.at }
    g.calls++
    g.inputTokens += r.inputTokens
    g.cacheReadTokens += r.cacheReadTokens ?? 0
    g.outputTokens += r.outputTokens
    g.costUSD += r.costUSD ?? 0
    if (r.at < g.first) g.first = r.at
    if (r.at > g.last) g.last = r.at
    m.set(key, g)
  }
  return [...m.values()].sort((a, b) => a.last.localeCompare(b.last))
}

// ---- dashboard ----

export interface UsageTotals {
  calls: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  reasoningTokens: number
  costUSD: number
  /** calls without a cost estimate (non-DeepSeek models); their cost is unknown, not zero */
  unpricedCalls: number
  /** summed wall time of calls that recorded one, and the output tokens of just those calls */
  durationMs: number
  timedOutputTokens: number
  /** share of input tokens served from the prompt cache, 0..1 (null without input) */
  cacheHit: number | null
  /** output tokens per second over timed calls (null when no call recorded a duration) */
  tokensPerSec: number | null
}

export interface UsageDay extends UsageTotals {
  /** local calendar day, YYYY-MM-DD */
  day: string
}
export interface UsageSessionRow extends UsageTotals {
  sessionId: string
  cwd: string
  models: string[]
  first: string
  last: string
}
export interface UsageModelRow extends UsageTotals {
  /** provider/model */
  model: string
}
export interface UsageDashboard {
  /** inclusive local days covered, oldest first */
  from: string
  to: string
  /** minutes east of UTC used to bucket days */
  tzOffsetMin: number
  total: UsageTotals
  today: UsageTotals
  /** every day in range, zero-filled, oldest first */
  days: UsageDay[]
  /** most expensive (then most recent) first */
  sessions: UsageSessionRow[]
  models: UsageModelRow[]
  /** folders with calls in the range (before the cwd filter), most expensive first */
  folders: { cwd: string; calls: number; costUSD: number }[]
}

const zero = () => ({ calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: 0, costUSD: 0, unpricedCalls: 0, durationMs: 0, timedOutputTokens: 0 })
type Acc = ReturnType<typeof zero>

function add(a: Acc, r: UsageRecord) {
  a.calls++
  a.inputTokens += r.inputTokens || 0
  a.cacheReadTokens += r.cacheReadTokens ?? 0
  a.outputTokens += r.outputTokens || 0
  a.reasoningTokens += r.reasoningTokens ?? 0
  if (typeof r.costUSD === 'number') a.costUSD += r.costUSD
  else a.unpricedCalls++
  // sub-50ms "calls" are cache artefacts or clock noise and would inflate the rate
  if (typeof r.durationMs === 'number' && r.durationMs >= 50 && r.outputTokens > 0) {
    a.durationMs += r.durationMs
    a.timedOutputTokens += r.outputTokens
  }
}

function finish<T extends Acc>(a: T): T & Pick<UsageTotals, 'cacheHit' | 'tokensPerSec'> {
  return {
    ...a,
    cacheHit: a.inputTokens > 0 ? Math.min(1, a.cacheReadTokens / a.inputTokens) : null,
    tokensPerSec: a.durationMs > 0 ? a.timedOutputTokens / (a.durationMs / 1000) : null,
  }
}

/** Local calendar day (YYYY-MM-DD) of an instant, for a zone `tzOffsetMin` minutes east of UTC. */
export const localDay = (ms: number, tzOffsetMin: number) => new Date(ms + tzOffsetMin * 60_000).toISOString().slice(0, 10)

/**
 * Aggregates ledger records into a dashboard over the last `days` local days (today included):
 * totals, per day (zero-filled), per session, per model and per folder. `cwd` narrows everything
 * except `folders` to one workspace.
 */
export function buildUsageDashboard(
  recs: UsageRecord[],
  o: { days?: number; now?: number; tzOffsetMin?: number; cwd?: string; maxSessions?: number } = {},
): UsageDashboard {
  const days = Math.max(1, Math.min(366, Math.floor(o.days ?? 14)))
  const now = o.now ?? Date.now()
  const tz = o.tzOffsetMin ?? -new Date(now).getTimezoneOffset()
  const to = localDay(now, tz)
  const dayList: string[] = []
  for (let i = days - 1; i >= 0; i--) dayList.push(new Date(Date.parse(to) - i * 86400_000).toISOString().slice(0, 10))
  const from = dayList[0]
  const byDay = new Map<string, Acc>(dayList.map((d) => [d, zero()]))
  const total = zero()
  const sessions = new Map<string, Acc & { sessionId: string; cwd: string; models: Set<string>; first: string; last: string }>()
  const models = new Map<string, Acc>()
  const folders = new Map<string, { cwd: string; calls: number; costUSD: number }>()
  for (const r of recs) {
    const t = Date.parse(r.at)
    if (!Number.isFinite(t) || !isPaidProvider(r.provider)) continue
    const day = localDay(t, tz)
    if (day < from || day > to) continue
    const f = folders.get(r.cwd) ?? { cwd: r.cwd, calls: 0, costUSD: 0 }
    f.calls++
    f.costUSD += r.costUSD ?? 0
    folders.set(r.cwd, f)
    if (o.cwd && r.cwd !== o.cwd) continue
    add(total, r)
    add(byDay.get(day)!, r)
    const model = `${r.provider}/${r.model}`
    const m = models.get(model) ?? zero()
    add(m, r)
    models.set(model, m)
    const sid = r.sessionId ?? `${r.source}:${r.pid}`
    const s = sessions.get(sid) ?? { ...zero(), sessionId: sid, cwd: r.cwd, models: new Set<string>(), first: r.at, last: r.at }
    add(s, r)
    s.models.add(r.model)
    if (r.at < s.first) s.first = r.at
    if (r.at > s.last) s.last = r.at
    sessions.set(sid, s)
  }
  const byCost = (a: { costUSD: number; last?: string }, b: { costUSD: number; last?: string }) => b.costUSD - a.costUSD || (b.last ?? '').localeCompare(a.last ?? '')
  return {
    from,
    to,
    tzOffsetMin: tz,
    total: finish(total),
    today: finish(byDay.get(to)!),
    days: dayList.map((day) => ({ day, ...finish(byDay.get(day)!) })),
    sessions: [...sessions.values()]
      .map(({ models: ms, ...s }) => finish({ ...s, models: [...ms] }))
      .sort(byCost)
      .slice(0, o.maxSessions ?? 50),
    models: [...models.entries()].map(([model, a]) => ({ model, ...finish(a) })).sort(byCost),
    folders: [...folders.values()].sort(byCost),
  }
}
