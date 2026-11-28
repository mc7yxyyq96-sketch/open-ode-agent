// BL-238: reopening a chat with saved lesson chips re-reads the lessons so each chip says what the lesson is now
import { describe, expect, it } from 'vitest'
import { historyToItems } from '@ode/client'
import { experienceChipsKey, recordedLines } from '../src/renderer/src/lib/experience'

const msgs = [
  { role: 'user', content: 'fix the test' },
  { role: 'assistant', content: 'Fixed.' },
]
const saved = [{ index: 2, items: [{ id: 'exp_1', kind: 'rule' as const, title: 'Unit tests need --run', status: 'candidate' as const, runs: 2, ready: true, created: false }] }]

describe('BL-238: saved chips on the computer', () => {
  it('a reopened chat gets a new chips key (so lessons reload); no chips, no key', () => {
    const a = historyToItems(msgs as any, [], undefined, [], saved).items
    const b = historyToItems(msgs as any, [], undefined, [], saved).items
    expect(experienceChipsKey(a)).not.toBe('')
    expect(experienceChipsKey(a)).not.toBe(experienceChipsKey(b))
    expect(experienceChipsKey(historyToItems(msgs as any).items)).toBe('')
  })
  it('the saved "ready" chip shows as approved once the lesson was approved elsewhere', () => {
    const chip = historyToItems(msgs as any, [], undefined, [], saved).items.find((i) => i.kind === 'experience') as any
    expect(recordedLines(chip.items, 2, undefined)[0]).toMatchObject({ tone: 'ready', canApprove: true })
    const live = { items: [{ id: 'exp_1', status: 'active', ready: true, runs: 2 }] } as any
    expect(recordedLines(chip.items, 2, live)[0]).toMatchObject({ tone: 'approved' })
  })
})
