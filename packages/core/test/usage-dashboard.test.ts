import { describe, expect, it } from 'vitest'
import { buildUsageDashboard, localDay, type UsageRecord } from '../src'

const rec = (p: Partial<UsageRecord>): UsageRecord => ({
  at: '2026-10-29T12:00:00.000Z',
  source: 'server',
  pid: 1,
  provider: 'deepseek',
  model: 'deepseek-chat',
  cwd: '/p',
  sessionId: 's1',
  inputTokens: 1000,
  outputTokens: 100,
  cacheReadTokens: 800,
  costUSD: 0.001,
  durationMs: 2000,
  ...p,
})
// 2026-10-29 13:00 UTC = 06:00 PDT (UTC-7)
const now = Date.parse('2026-10-29T13:00:00.000Z')
const PDT = -7 * 60

describe('usage dashboard', () => {
  it('buckets by local day, zero-fills the range and drops records outside it', () => {
    const recs = [
      rec({ at: '2026-10-29T06:30:00.000Z' }), // 23:30 PDT on the 28th
      rec({ at: '2026-10-29T07:30:00.000Z' }), // 00:30 PDT on the 29th
      rec({ at: '2026-10-25T12:00:00.000Z' }),
      rec({ at: '2026-10-01T12:00:00.000Z' }), // too old
      rec({ at: 'garbage' }),
      rec({ provider: 'mock' }),
    ]
    const d = buildUsageDashboard(recs, { days: 7, now, tzOffsetMin: PDT })
    expect(d.from).toBe('2026-10-23')
    expect(d.to).toBe('2026-10-29')
    expect(d.days.map((x) => x.day)).toEqual(['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29'])
    expect(d.days.map((x) => x.calls)).toEqual([0, 0, 1, 0, 0, 1, 1])
    expect(d.total.calls).toBe(3)
    expect(d.today.calls).toBe(1)
    expect(d.days[0]).toMatchObject({ cacheHit: null, tokensPerSec: null, costUSD: 0 })
    expect(localDay(Date.parse('2026-10-29T06:30:00.000Z'), PDT)).toBe('2026-10-28')
    expect(localDay(Date.parse('2026-10-29T06:30:00.000Z'), 8 * 60)).toBe('2026-10-29')
  })

  it('computes cache-hit share, tokens/s over timed calls only, and counts unpriced calls', () => {
    const d = buildUsageDashboard(
      [
        rec({ inputTokens: 1000, cacheReadTokens: 900, outputTokens: 100, durationMs: 1000 }),
        rec({ inputTokens: 1000, cacheReadTokens: 100, outputTokens: 300, durationMs: 3000 }),
        rec({ outputTokens: 500, durationMs: undefined }), // untimed: not part of the rate
        rec({ outputTokens: 500, durationMs: 10 }), // too short to trust
        rec({ provider: 'anthropic', model: 'claude', costUSD: undefined, sessionId: 's2' }),
      ],
      { now, tzOffsetMin: PDT },
    )
    expect(d.total.inputTokens).toBe(5000)
    expect(d.total.cacheHit).toBeCloseTo((900 + 100 + 800 * 3) / 5000)
    expect(d.total.tokensPerSec).toBeCloseTo((100 + 300 + 100) / 6) // the anthropic call is timed too (2 s)
    expect(d.total.costUSD).toBeCloseTo(0.004)
    expect(d.total.unpricedCalls).toBe(1)
    expect(d.models.map((m) => m.model)).toEqual(['deepseek/deepseek-chat', 'anthropic/claude'])
  })

  it('groups sessions (most expensive first), filters by folder and still lists every folder', () => {
    const recs = [
      rec({ sessionId: 'cheap', costUSD: 0.001, at: '2026-10-29T12:50:00.000Z' }),
      rec({ sessionId: 'big', costUSD: 0.01, model: 'deepseek-reasoner' }),
      rec({ sessionId: 'big', costUSD: 0.02, at: '2026-10-28T12:00:00.000Z' }),
      rec({ sessionId: undefined, source: 'cli', pid: 77, cwd: '/other', costUSD: 0.5 }),
    ]
    const all = buildUsageDashboard(recs, { now, tzOffsetMin: PDT })
    expect(all.sessions.map((s) => s.sessionId)).toEqual(['cli:77', 'big', 'cheap'])
    const big = all.sessions[1]
    expect(big).toMatchObject({ calls: 2, models: ['deepseek-reasoner', 'deepseek-chat'], first: '2026-10-28T12:00:00.000Z', last: '2026-10-29T12:00:00.000Z' })
    expect(big.costUSD).toBeCloseTo(0.03)
    const p = buildUsageDashboard(recs, { now, tzOffsetMin: PDT, cwd: '/p' })
    expect(p.total.calls).toBe(3)
    expect(p.sessions.map((s) => s.sessionId)).toEqual(['big', 'cheap'])
    expect(p.folders.map((f) => [f.cwd, f.calls])).toEqual([
      ['/other', 1],
      ['/p', 3],
    ])
  })
})
