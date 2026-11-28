import { describe, expect, it } from 'vitest'
import { barSegments, chartMax, dayLabel, fmtAxisUSD, fmtPct, fmtRate, fmtUSD, folderName, niceMax, ringBreakdown, sessionLabel, showTick, type UsageDay, type UsageSession } from '../src/renderer/src/lib/usage'

// BL-053: pure helpers behind the usage dashboard and the context-ring hover card.

const day = (over: Partial<UsageDay> = {}): UsageDay =>
  ({ day: '2026-10-29', calls: 1, inputTokens: 1000, cacheReadTokens: 600, outputTokens: 200, reasoningTokens: 0, costUSD: 0.02, unpricedCalls: 0, durationMs: 1000, timedOutputTokens: 200, cacheHit: 0.6, tokensPerSec: 200, ...over }) as UsageDay
const sess = (over: Partial<UsageSession>): UsageSession => ({ ...day(), sessionId: 's1', cwd: '/p', models: [], first: '', last: '', exists: true, ...over }) as UsageSession

describe('usage formatting', () => {
  it('formats money at sensible precision', () => {
    expect(fmtUSD(0)).toBe('$0')
    expect(fmtUSD(0.00001)).toBe('<$0.0001')
    expect(fmtUSD(0.0031)).toBe('$0.0031')
    expect(fmtUSD(0.418)).toBe('$0.42')
    expect(fmtUSD(1234.4)).toBe('$1,234')
    expect(fmtAxisUSD(0.025)).toBe('$0.025')
    expect(fmtAxisUSD(0)).toBe('$0')
    expect(fmtPct(0.756)).toBe('76%')
    expect(fmtPct(null)).toBe('—')
    expect(fmtRate(42.94)).toBe('42.9')
    expect(fmtRate(123.6)).toBe('124')
    expect(fmtRate(null)).toBe('—')
  })

  it('rounds chart maxima to readable steps', () => {
    expect(niceMax(0)).toBe(1)
    expect(niceMax(0.043)).toBeCloseTo(0.05)
    expect(niceMax(0.021)).toBeCloseTo(0.025)
    expect(niceMax(180_000)).toBe(200_000)
    expect(niceMax(100)).toBe(100)
    expect(chartMax([day({ costUSD: 0.01 }), day({ costUSD: 0.04 })], 'cost')).toBeCloseTo(0.05)
    expect(chartMax([day()], 'tokens')).toBe(2000)
  })

  it('stacks token bars as cached / fresh / output', () => {
    const segs = barSegments(day(), 'tokens', 2000)
    expect(segs.map((s) => s.key)).toEqual(['cached', 'fresh', 'output'])
    expect(segs.map((s) => s.frac)).toEqual([0.3, 0.2, 0.1])
    expect(barSegments(day(), 'cost', 0.04)).toEqual([{ key: 'cost', frac: 0.5 }])
    expect(barSegments(day({ cacheReadTokens: 5000 }), 'tokens', 1000)[1].frac).toBe(0)
  })
})

describe('labels', () => {
  it('labels days relative to today', () => {
    expect(dayLabel('2026-10-29', '2026-10-29')).toBe('Today')
    expect(dayLabel('2026-10-28', '2026-10-29')).toBe('Wed')
    expect(dayLabel('2026-10-16', '2026-10-29')).toBe('Oct 16')
    expect(dayLabel('2026-10-29', '2026-10-29', true)).toBe('Thu, Oct 29 · today')
    expect(dayLabel('2026-10-28', '2026-10-29', true)).toBe('Wed, Oct 28 · yesterday')
  })

  it('thins axis ticks on long ranges but always keeps today', () => {
    expect(Array.from({ length: 14 }, (_, i) => showTick(i, 14)).every(Boolean)).toBe(true)
    const ticks = Array.from({ length: 30 }, (_, i) => showTick(i, 30))
    expect(ticks[29]).toBe(true)
    expect(ticks.filter(Boolean).length).toBeLessThanOrEqual(8)
    expect(ticks.filter(Boolean).length).toBeGreaterThanOrEqual(6)
  })

  it('names sessions and folders', () => {
    expect(sessionLabel(sess({ title: 'Fix login' }))).toBe('Fix login')
    expect(sessionLabel(sess({}))).toBe('Untitled session')
    expect(sessionLabel(sess({ exists: false }))).toBe('Deleted session')
    expect(sessionLabel(sess({ exists: false, sessionId: 'cli:4242' }))).toBe('CLI run · pid 4242')
    expect(folderName('/home/me/code/app/')).toBe('app')
    expect(folderName('/home/me', '/home/me')).toBe('~')
    expect(folderName('/')).toBe('/')
  })
})

describe('ringBreakdown', () => {
  it('reports fill, headroom to auto-compaction and cache share', () => {
    const b = ringBreakdown({ tokens: 64_000, window: 128_000, threshold: 0.8 }, { inputTokens: 1000, cacheReadTokens: 250, outputTokens: 10, costUSD: 0 })
    expect(b.fill).toBe(0.5)
    expect(b.left).toBe(38_400)
    expect(b.near).toBe(false)
    expect(b.cacheHit).toBe(0.25)
    expect(b.fresh).toBe(750)
  })

  it('clamps past the window and flags nearing the threshold', () => {
    const b = ringBreakdown({ tokens: 200_000, window: 128_000, threshold: 0.8 }, { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUSD: 0 })
    expect(b.fill).toBe(1)
    expect(b.left).toBe(0)
    expect(b.near).toBe(true)
    expect(b.cacheHit).toBeNull()
  })
})
