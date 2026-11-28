import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SPEND_TZ, dayStart, ledgerDaySpend, readUsage, recordUsage, spendDay, spendLedgerPath, spendTimeZone, spendWindow, zoneLabel, zoneOffsetMin, type UsageRecord } from '../src'

// BL-109e: daily caps follow the Pacific day, not the machine clock (UTC on the box)
const rec = (at: string, o: Partial<UsageRecord> = {}): UsageRecord => ({ at, source: 'cli', pid: 1, provider: 'deepseek', model: 'deepseek-flash', cwd: '/w', inputTokens: 10, outputTokens: 1, costUSD: 0.01, ...o })

describe('spend day (America/Los_Angeles)', () => {
  it('labels instants by the Pacific calendar day, whatever the machine zone', () => {
    // 06:59 UTC on Oct 30 is still 23:59 PDT on Oct 29; 07:00 UTC is Pacific midnight
    expect(spendDay('2026-10-30T06:59:59Z')).toBe('2026-10-29')
    expect(spendDay('2026-10-30T07:00:00Z')).toBe('2026-10-30')
    expect(spendDay(Date.parse('2026-10-30T23:30:00Z'))).toBe('2026-10-30')
    expect(spendDay('2026-10-30T07:00:00Z', 'Asia/Shanghai')).toBe('2026-10-30')
    expect(spendDay('2026-10-30T16:00:00Z', 'Asia/Shanghai')).toBe('2026-10-31')
  })

  it('handles PDT, PST and the DST switch days', () => {
    expect(zoneOffsetMin(Date.parse('2026-10-30T12:00:00Z'))).toBe(-420)
    expect(zoneOffsetMin(Date.parse('2026-11-02T12:00:00Z'))).toBe(-480)
    expect(zoneLabel(Date.parse('2026-10-30T12:00:00Z'))).toBe('PDT')
    expect(zoneLabel(Date.parse('2026-12-01T12:00:00Z'))).toBe('PST')
    expect(new Date(dayStart('2026-10-30')).toISOString()).toBe('2026-10-30T07:00:00.000Z')
    expect(new Date(dayStart('2026-12-01')).toISOString()).toBe('2026-12-01T08:00:00.000Z')
    // fall back (Nov 1 2026): a 25-hour day; spring forward (Mar 8 2026): 23 hours
    const fall = spendWindow(Date.parse('2026-11-01T20:00:00Z'))
    expect(fall.day).toBe('2026-11-01')
    expect((fall.end - fall.start) / 3600_000).toBe(25)
    const spring = spendWindow(Date.parse('2026-03-08T20:00:00Z'))
    expect((spring.end - spring.start) / 3600_000).toBe(23)
    expect(new Date(spring.start).toISOString()).toBe('2026-03-08T08:00:00.000Z')
  })

  it('reports the window and time to the reset', () => {
    const now = Date.parse('2026-10-30T14:54:00Z') // 07:54 PDT
    const w = spendWindow(now)
    expect(w).toMatchObject({ day: '2026-10-30', tz: DEFAULT_SPEND_TZ })
    expect(new Date(w.end).toISOString()).toBe('2026-10-31T07:00:00.000Z')
    expect(w.resetsInMs).toBe((16 * 60 + 6) * 60_000)
  })

  it('takes ODE_SPEND_TZ only when it is a real zone', () => {
    expect(spendTimeZone({})).toBe('America/Los_Angeles')
    expect(spendTimeZone({ ODE_SPEND_TZ: 'Asia/Shanghai' })).toBe('Asia/Shanghai')
    expect(spendTimeZone({ ODE_SPEND_TZ: 'Mars/Olympus' })).toBe('America/Los_Angeles')
  })

  it('sums the ledger on one Pacific day (late-evening UTC-next-day calls stay on the right day)', () => {
    const recs = [
      rec('2026-10-30T06:30:00Z', { costUSD: 1 }), // Oct 29 PDT
      rec('2026-10-30T08:00:00Z'),
      rec('2026-10-31T06:30:00Z', { model: 'deepseek-pro', costUSD: 0.02 }), // still Oct 30 PDT
      rec('2026-10-30T09:00:00Z', { costUSD: undefined }),
    ]
    const s = ledgerDaySpend(recs, '2026-10-30')
    expect(s.calls).toBe(3)
    expect(s.unpriced).toBe(1)
    expect(s.usd).toBeCloseTo(0.03)
    expect(s.cny).toBeCloseTo(0.213)
    expect(s.byModel.get('deepseek/deepseek-pro')).toBeCloseTo(0.02)
  })

  it('mirrors paid calls into ODE_SPEND_LEDGER (once, and never for mock)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-mirror-'))
    const own = path.join(dir, 'home/.ode/logs/usage.jsonl')
    const mirror = path.join(dir, 'all/usage.jsonl')
    expect(spendLedgerPath({ ODE_SPEND_LEDGER: mirror })).toBe(mirror)
    expect(spendLedgerPath({ ODE_SPEND_LEDGER: ' ' })).toBeUndefined()
    recordUsage(own, rec('2026-10-30T08:00:00Z'), mirror)
    recordUsage(own, rec('2026-10-30T08:01:00Z', { provider: 'mock' }), mirror)
    recordUsage(mirror, rec('2026-10-30T08:02:00Z'), mirror) // same file: written once
    expect(readUsage(own)).toHaveLength(1)
    expect(readUsage(mirror)).toHaveLength(2)
  })
})
