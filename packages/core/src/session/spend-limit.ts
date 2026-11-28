/**
 * BL-111: the user's daily spend limit for paid model calls (Settings → Usage → Daily limit).
 *
 * Default: warn only. Clients show a note when today's spend (Pacific day, see spend-day.ts) passes 80% of the limit
 * and again when it reaches it, but nothing is refused. `hardStop: true` (opt-in) makes the CLI and the server refuse
 * new paid requests once the limit is reached, and end a running turn after the model call that crossed it.
 *
 * Spend is the list-price estimate from the usage ledger(s) (DeepSeek only; other providers' calls are counted as
 * unpriced, not as zero cost). Read from the user's ~/.ode/settings.json only, so a cloned repo can't lift it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isPaidProvider, readUsage, spendLedgerPath, usageLogPath, type UsageRecord } from './usage-ledger'
import { SPEND_CAPS_CNY, ledgerDaySpend, spendTimeZone, spendWindow, zoneLabel } from './spend-day'
import type { ProviderId } from '../provider'
import { readSettingsText, writeSettingsJson } from '../settings-text'

export interface SpendLimitSettings {
  /** daily limit in CNY (default ¥0.5); 0 = no limit (no notes, never refuses) */
  dailyCny?: number
  /** refuse new paid requests once the limit is reached (default false = warn only) */
  hardStop?: boolean
  /** INV-6c: per-turn budget in CNY for interactive chats; a turn that passes it pauses and asks (continue / stop). Unset / 0 = none */
  turnCny?: number
}

export const DEFAULT_DAILY_LIMIT_CNY: number = SPEND_CAPS_CNY.dev
export const MAX_DAILY_LIMIT_CNY = 100_000
/** share of the limit where the "near" note shows */
export const SPEND_NEAR_FRAC = 0.8

export type SpendLevel = 'ok' | 'near' | 'over'

export interface SpendLimitStatus {
  /** spend day (YYYY-MM-DD) in `tz`, its short zone label ("PDT") */
  day: string
  tz: string
  zone: string
  spentCny: number
  /** 0 = no limit */
  capCny: number
  hardStop: boolean
  /** where the limit came from */
  source: 'default' | 'settings'
  /** spent / cap (0 without a limit) */
  frac: number
  level: SpendLevel
  /** paid calls today without a price (non-DeepSeek); their cost is unknown, not zero */
  unpricedCalls: number
  calls: number
  /** next Pacific midnight (ISO) and how far away it is */
  resetsAt: string
  resetsInMs: number
  /** a paid request now would be refused */
  blocked: boolean
}

/** Validated copy of a `spendLimit` settings value (unknown keys and bad values dropped). */
export function cleanSpendLimit(raw: unknown): SpendLimitSettings | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const out: SpendLimitSettings = {}
  if (typeof r.dailyCny === 'number' && Number.isFinite(r.dailyCny) && r.dailyCny >= 0 && r.dailyCny <= MAX_DAILY_LIMIT_CNY) out.dailyCny = r.dailyCny
  if (typeof r.hardStop === 'boolean') out.hardStop = r.hardStop
  if (typeof r.turnCny === 'number' && Number.isFinite(r.turnCny) && r.turnCny > 0 && r.turnCny <= MAX_DAILY_LIMIT_CNY) out.turnCny = r.turnCny
  return Object.keys(out).length ? out : undefined
}

/** The paid-call ledgers that count for a home: its own usage.jsonl plus the ODE_SPEND_LEDGER mirror. */
export function spendLedgers(home: string, mirror = spendLedgerPath()): string[] {
  const own = path.resolve(usageLogPath(home))
  return mirror && path.resolve(mirror) !== own ? [own, path.resolve(mirror)] : [own]
}

/** Records from several ledgers, with the calls the mirror repeats dropped. */
export function readLedgers(files: string[], since?: Date): UsageRecord[] {
  const seen = new Set<string>()
  return files.flatMap((f) => readUsage(f, since)).filter((r) => {
    const k = `${r.at}|${r.pid}|${r.model}|${r.inputTokens}|${r.outputTokens}`
    return seen.has(k) ? false : (seen.add(k), true)
  })
}

export function spendLevel(spentCny: number, capCny: number): SpendLevel {
  if (!(capCny > 0)) return 'ok'
  if (spentCny >= capCny) return 'over'
  return spentCny >= capCny * SPEND_NEAR_FRAC ? 'near' : 'ok'
}

/** Today's spend against the limit. `files`: ledgers to read (default: spendLedgers(home)). */
export function spendLimitStatus(o: { home?: string; files?: string[]; limit?: SpendLimitSettings; now?: Date | number; tz?: string }): SpendLimitStatus {
  const tz = o.tz ?? spendTimeZone()
  const w = spendWindow(o.now ?? Date.now(), tz)
  const files = o.files ?? (o.home ? spendLedgers(o.home) : [])
  // a day of slack: records before the window are dropped by the day match
  const d = ledgerDaySpend(readLedgers(files, new Date(w.start - 86400_000)), w.day, tz)
  const capCny = o.limit?.dailyCny ?? DEFAULT_DAILY_LIMIT_CNY
  const hardStop = o.limit?.hardStop === true
  const level = spendLevel(d.cny, capCny)
  return {
    day: w.day,
    tz,
    zone: zoneLabel(w.start, tz),
    spentCny: d.cny,
    capCny,
    hardStop,
    source: o.limit?.dailyCny !== undefined || o.limit?.hardStop !== undefined ? 'settings' : 'default',
    frac: capCny > 0 ? d.cny / capCny : 0,
    level,
    unpricedCalls: d.unpriced,
    calls: d.calls,
    resetsAt: new Date(w.end).toISOString(),
    resetsInMs: w.resetsInMs,
    blocked: hardStop && level === 'over',
  }
}

/** Does the limit apply to calls on this provider? Mock runs are free (ODE_SPEND_GUARD_MOCK=1 counts them, for demos). */
export function spendLimitApplies(provider: ProviderId | string, env: Record<string, string | undefined> = process.env): boolean {
  return isPaidProvider(provider as ProviderId) || env.ODE_SPEND_GUARD_MOCK === '1'
}

export const fmtCny = (n: number) => `¥${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US')}`
export const fmtSpendCny = (n: number) => `¥${n.toFixed(n < 1 ? 3 : 2)}`
export function fmtResetsIn(ms: number) {
  const h = Math.floor(ms / 3600_000)
  const m = Math.floor((ms % 3600_000) / 60_000)
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

/** One-line English text for the CLI / API errors. */
export function spendLimitText(s: SpendLimitStatus, action: 'warned' | 'refused' | 'stopped'): string {
  const used = `${fmtSpendCny(s.spentCny)} of your ${fmtCny(s.capCny)} daily limit (${s.day} ${s.zone})`
  const reset = `resets at midnight, in ${fmtResetsIn(s.resetsInMs)}`
  if (action === 'refused') return `Daily spend limit reached: ${used}. Hard stop is on, so new paid requests are refused; ${reset}. Raise the limit or turn hard stop off in Usage → Daily limit (spendLimit in ~/.ode/settings.json).`
  if (action === 'stopped') return `Stopped: this turn reached your daily spend limit, ${used}. Hard stop is on; ${reset}.`
  if (s.level === 'over') return `Over your daily spend limit: ${used}. Warn-only, so requests still go through; ${reset}.`
  return `${Math.round(s.frac * 100)}% of your daily spend limit used: ${used}.`
}

/** API error code for a refused request */
export const SPEND_LIMIT_CODE = 'spend_limit'

export class SpendLimitError extends Error {
  code = SPEND_LIMIT_CODE
  constructor(public status: SpendLimitStatus) {
    super(spendLimitText(status, 'refused'))
  }
}

/**
 * Per-session tracker: which note to show after a paid call or at turn start, at most one per level per day,
 * and whether a running turn must stop (hard stop on and the limit crossed).
 */
export class SpendLimitTracker {
  private warned = ''
  /** `null` = nothing to say; `warned`: a near/over note; `stopped`: hard stop crossed the limit */
  check(s: SpendLimitStatus): 'warned' | 'stopped' | null {
    if (s.level === 'ok') return null
    if (s.blocked) return 'stopped'
    const key = `${s.day}:${s.level}`
    if (this.warned === key) return null
    this.warned = key
    return 'warned'
  }
}

/**
 * Save `spendLimit` in the user settings file (Usage → Daily limit). `dailyCny: null` = back to the default.
 * Returns what is saved now.
 */
export function saveSpendLimit(file: string, patch: { dailyCny?: number | null; hardStop?: boolean | null; turnCny?: number | null }): SpendLimitSettings {
  const c = patch.dailyCny
  const tc = patch.turnCny
  if (tc !== undefined && tc !== null && (typeof tc !== 'number' || !Number.isFinite(tc) || tc < 0 || tc > MAX_DAILY_LIMIT_CNY)) throw new Error(`turnCny must be a number from 0 to ${MAX_DAILY_LIMIT_CNY} (0 = no per-turn budget)`)
  if (c !== undefined && c !== null && (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > MAX_DAILY_LIMIT_CNY)) throw new Error(`dailyCny must be a number from 0 to ${MAX_DAILY_LIMIT_CNY} (0 = no limit)`)
  if (patch.hardStop !== undefined && patch.hardStop !== null && typeof patch.hardStop !== 'boolean') throw new Error('hardStop must be true or false')
  let s: Record<string, any> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur: SpendLimitSettings = cleanSpendLimit(s.spendLimit) ?? {}
  if (c === null) delete cur.dailyCny
  else if (c !== undefined) cur.dailyCny = Math.round(c * 1000) / 1000
  if (patch.hardStop === null || patch.hardStop === false) delete cur.hardStop
  else if (patch.hardStop === true) cur.hardStop = true
  if (tc === null || tc === 0) delete cur.turnCny
  else if (tc !== undefined) cur.turnCny = Math.round(tc * 1000) / 1000
  if (Object.keys(cur).length) s.spendLimit = cur
  else delete s.spendLimit
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return cur
}

