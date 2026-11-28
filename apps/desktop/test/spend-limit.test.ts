import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState } from '@ode/client'
import { fmtLeft, fmtYuan, limitPct, parseLimitInput } from '../src/renderer/src/lib/spend-limit'

// BL-111: Usage → Daily limit card and transcript notes
const status = (o: object = {}) =>
  ({ day: '2026-10-30', tz: 'America/Los_Angeles', zone: 'PDT', spentCny: 0.6, capCny: 0.5, hardStop: true, source: 'settings', frac: 1.2, level: 'over', unpricedCalls: 0, calls: 3, resetsAt: '2026-10-31T07:00:00.000Z', resetsInMs: 3_900_000, blocked: true, ...o }) as any

describe('daily limit helpers', () => {
  it('formats yuan and the time to the reset', () => {
    expect(fmtYuan(0.5)).toBe('¥0.50')
    expect(fmtYuan(0.042)).toBe('¥0.042')
    expect(fmtYuan(0)).toBe('¥0.00')
    expect(fmtYuan(12.345)).toBe('¥12.35')
    expect(fmtLeft(3_900_000)).toBe('1h 05m')
    expect(fmtLeft(600_000)).toBe('10m')
    expect(fmtLeft(-5)).toBe('0m')
  })
  it('fills the bar up to 100% and leaves it empty without a limit', () => {
    expect(limitPct({ spentCny: 0.25, capCny: 0.5 })).toBe(50)
    expect(limitPct({ spentCny: 2, capCny: 0.5 })).toBe(100)
    expect(limitPct({ spentCny: 2, capCny: 0 })).toBe(0)
  })
  it('parses the limit field', () => {
    expect(parseLimitInput('1.5')).toBe(1.5)
    expect(parseLimitInput(' ¥2 ')).toBe(2)
    expect(parseLimitInput('￥0.25')).toBe(0.25)
    expect(parseLimitInput('.5')).toBe(0.5)
    expect(parseLimitInput('0')).toBe(0)
    expect(parseLimitInput('')).toBeNull()
    expect(parseLimitInput('-1')).toBeUndefined()
    expect(parseLimitInput('abc')).toBeUndefined()
    expect(parseLimitInput('1e9')).toBeUndefined()
    expect(parseLimitInput('200000')).toBeUndefined()
  })
})

describe('spend.limit in the transcript', () => {
  it('adds a note per warning or stop, and keeps one refusal note', () => {
    let s = emptyState()
    let seq = 0
    const ev = (e: any) => (s = applyEvent(s, { ...e, seq: ++seq }))
    ev({ type: 'spend.limit', action: 'warned', status: status({ level: 'near', hardStop: false, blocked: false }) })
    ev({ type: 'spend.limit', action: 'stopped', status: status() })
    ev({ type: 'done', reason: 'blocked' })
    ev({ type: 'spend.limit', action: 'refused', status: status() })
    ev({ type: 'spend.limit', action: 'refused', status: status({ spentCny: 0.7 }) })
    const notes = s.items.filter((i) => i.kind === 'spend') as any[]
    expect(notes.map((n) => n.action)).toEqual(['warned', 'stopped', 'refused'])
    expect(notes[2].status.spentCny).toBe(0.7)
    expect(s.busy).toBe(false)
  })
})
