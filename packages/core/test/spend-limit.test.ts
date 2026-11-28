import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DAILY_LIMIT_CNY,
  SpendLimitTracker,
  USD_TO_CNY,
  cleanSpendLimit,
  loadSettings,
  readLedgers,
  recordUsage,
  saveSpendLimit,
  spendLedgers,
  spendLevel,
  spendLimitApplies,
  spendLimitStatus,
  spendLimitText,
  usageLogPath,
  type UsageRecord,
} from '../src'

// BL-111: the user's daily spend limit — warn only by default, opt-in hard stop
const NOW = Date.parse('2026-10-30T15:30:00Z') // 08:30 PDT
const cny = (n: number) => n / USD_TO_CNY
const rec = (at: string, costCny: number, o: Partial<UsageRecord> = {}): UsageRecord => ({ at, source: 'server', pid: 1, provider: 'deepseek', model: 'deepseek-flash', cwd: '/w', inputTokens: 10, outputTokens: 1, costUSD: cny(costCny), ...o })
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'spend-limit-'))

describe('spend limit status', () => {
  it('defaults to the ¥0.5 limit, warn only, and counts only today (Pacific)', () => {
    const home = tmpHome()
    const f = usageLogPath(home)
    recordUsage(f, rec('2026-10-30T06:30:00Z', 5), '') // 23:30 PDT yesterday: not counted
    recordUsage(f, rec('2026-10-30T08:00:00Z', 0.2), '')
    recordUsage(f, rec('2026-10-30T15:00:00Z', 0.1, { provider: 'anthropic', costUSD: undefined }), '')
    const s = spendLimitStatus({ files: [f], now: NOW })
    expect(s).toMatchObject({ day: '2026-10-30', zone: 'PDT', capCny: DEFAULT_DAILY_LIMIT_CNY, hardStop: false, source: 'default', level: 'ok', blocked: false, calls: 2, unpricedCalls: 1 })
    expect(s.spentCny).toBeCloseTo(0.2, 6)
    expect(s.resetsAt).toBe('2026-10-31T07:00:00.000Z')
    expect(s.resetsInMs).toBe(Date.parse('2026-10-31T07:00:00Z') - NOW)
  })

  it('levels: near from 80%, over at the limit; a limit of 0 never warns', () => {
    expect(spendLevel(0.39, 0.5)).toBe('ok')
    expect(spendLevel(0.4, 0.5)).toBe('near')
    expect(spendLevel(0.5, 0.5)).toBe('over')
    expect(spendLevel(99, 0)).toBe('ok')
  })

  it('hard stop blocks only once the limit is reached', () => {
    const home = tmpHome()
    const f = usageLogPath(home)
    recordUsage(f, rec('2026-10-30T15:00:00Z', 0.45), '')
    expect(spendLimitStatus({ files: [f], now: NOW, limit: { hardStop: true } })).toMatchObject({ level: 'near', blocked: false, source: 'settings' })
    expect(spendLimitStatus({ files: [f], now: NOW, limit: { dailyCny: 0.4 } })).toMatchObject({ level: 'over', blocked: false })
    expect(spendLimitStatus({ files: [f], now: NOW, limit: { dailyCny: 0.4, hardStop: true } })).toMatchObject({ level: 'over', blocked: true })
    expect(spendLimitStatus({ files: [f], now: NOW, limit: { dailyCny: 0, hardStop: true } })).toMatchObject({ level: 'ok', blocked: false, capCny: 0 })
    // next Pacific day: back to zero
    expect(spendLimitStatus({ files: [f], now: Date.parse('2026-10-31T07:00:01Z'), limit: { dailyCny: 0.4, hardStop: true } })).toMatchObject({ spentCny: 0, blocked: false })
  })

  it('counts the ODE_SPEND_LEDGER mirror once', () => {
    const home = tmpHome()
    const mirror = path.join(tmpHome(), 'mirror.jsonl')
    recordUsage(usageLogPath(home), rec('2026-10-30T15:00:00Z', 0.1), mirror) // written to both
    recordUsage(mirror, rec('2026-10-30T15:01:00Z', 0.05, { pid: 2 }), '') // a temp-home smoke run
    const files = spendLedgers(home, mirror)
    expect(files).toEqual([path.resolve(usageLogPath(home)), path.resolve(mirror)])
    expect(readLedgers(files)).toHaveLength(2)
    expect(spendLimitStatus({ files, now: NOW }).spentCny).toBeCloseTo(0.15, 6)
    expect(spendLedgers(home, '')).toHaveLength(1)
  })

  it('applies to paid providers (and mock only when ODE_SPEND_GUARD_MOCK=1)', () => {
    expect(spendLimitApplies('deepseek', {})).toBe(true)
    expect(spendLimitApplies('conn:kimi', {})).toBe(true)
    expect(spendLimitApplies('mock', {})).toBe(false)
    expect(spendLimitApplies('mock', { ODE_SPEND_GUARD_MOCK: '1' })).toBe(true)
  })
})

describe('spend limit texts and notes', () => {
  const st = (o: Partial<ReturnType<typeof spendLimitStatus>> = {}) => ({ ...spendLimitStatus({ files: [], now: NOW }), ...o })
  it('says what happened and when it resets', () => {
    expect(spendLimitText(st({ spentCny: 0.42, frac: 0.84, level: 'near' }), 'warned')).toBe('84% of your daily spend limit used: ¥0.420 of your ¥0.50 daily limit (2026-10-30 PDT).')
    expect(spendLimitText(st({ spentCny: 0.6, level: 'over' }), 'warned')).toMatch(/^Over your daily spend limit: ¥0.600 of your ¥0.50 .*Warn-only, so requests still go through; resets at midnight, in 15h 30m\.$/)
    expect(spendLimitText(st({ spentCny: 0.6, level: 'over', hardStop: true, blocked: true }), 'refused')).toMatch(/^Daily spend limit reached: .*new paid requests are refused; resets at midnight, in 15h 30m\. Raise the limit or turn hard stop off/)
    expect(spendLimitText(st({ level: 'over' }), 'stopped')).toMatch(/^Stopped: this turn reached your daily spend limit/)
  })

  it('warns once per level per day; hard stop says stop every time', () => {
    const t = new SpendLimitTracker()
    expect(t.check(st())).toBeNull()
    expect(t.check(st({ level: 'near' }))).toBe('warned')
    expect(t.check(st({ level: 'near' }))).toBeNull()
    expect(t.check(st({ level: 'over' }))).toBe('warned')
    expect(t.check(st({ level: 'over' }))).toBeNull()
    expect(t.check(st({ level: 'near', day: '2026-10-31' }))).toBe('warned')
    expect(t.check(st({ level: 'over', hardStop: true, blocked: true }))).toBe('stopped')
    expect(t.check(st({ level: 'over', hardStop: true, blocked: true }))).toBe('stopped')
  })
})

describe('spendLimit setting', () => {
  it('cleans bad values', () => {
    expect(cleanSpendLimit({ dailyCny: 2, hardStop: true, x: 1 })).toEqual({ dailyCny: 2, hardStop: true })
    expect(cleanSpendLimit({ dailyCny: -1, hardStop: 'yes' })).toBeUndefined()
    expect(cleanSpendLimit([1])).toBeUndefined()
    expect(cleanSpendLimit({ dailyCny: 0 })).toEqual({ dailyCny: 0 })
  })

  it('saves into the user settings file, keeps other keys, and is read from that file only', () => {
    const home = tmpHome()
    const proj = tmpHome()
    const file = path.join(home, '.ode', 'settings.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ provider: 'deepseek' }))
    expect(saveSpendLimit(file, { dailyCny: 1.5, hardStop: true })).toEqual({ dailyCny: 1.5, hardStop: true })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ provider: 'deepseek', spendLimit: { dailyCny: 1.5, hardStop: true } })
    expect(saveSpendLimit(file, { dailyCny: null })).toEqual({ hardStop: true })
    expect(() => saveSpendLimit(file, { dailyCny: -2 })).toThrow(/dailyCny must be/)
    expect(() => saveSpendLimit(file, { hardStop: 'on' as any })).toThrow(/hardStop/)
    // a project file can't lift or switch the user's limit
    fs.mkdirSync(path.join(proj, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ode', 'settings.json'), JSON.stringify({ spendLimit: { dailyCny: 999, hardStop: false } }))
    expect(loadSettings(proj, home).spendLimit).toEqual({ hardStop: true })
    expect(saveSpendLimit(file, { hardStop: null })).toEqual({})
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ provider: 'deepseek' })
    expect(loadSettings(proj, home).spendLimit).toBeUndefined()
  })
})
