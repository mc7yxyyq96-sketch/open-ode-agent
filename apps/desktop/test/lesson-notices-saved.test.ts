
import { describe, expect, it } from 'vitest'
import { historyToItems, type SavedLessonNotice } from '@ode/client'
import { experienceChipsKey, retiredLines } from '../src/renderer/src/lib/experience'

const msgs = [
  { role: 'user', content: 'fix the test' },
  { role: 'assistant', content: 'Fixed.' },
  { role: 'user', content: 'thanks' },
  { role: 'assistant', content: 'Any time.' },
]
const RET = { id: 'exp_r', kind: 'rule' as const, title: 'Always rerun the full build', failed: 3, ok: 1, reason: '3 of 4 chats that used it got stuck' }
const chip = { index: 2, items: [{ id: 'exp_c', kind: 'rule' as const, title: 'Unit tests need --run', status: 'candidate' as const, runs: 1, ready: false, created: true }] }
const notices: SavedLessonNotice[] = [
  { index: 4, type: 'refreshed', items: [{ id: 'exp_e', title: 'Old title', change: 'edited' }, { id: 'exp_x', title: 'Gone soon', change: 'retired' }, { id: 'exp_e', title: 'New title', change: 'retired' }] },
  { index: 2, type: 'retired', items: [RET] },
  { index: 9, type: 'retired', items: [RET] },
  { index: 3, type: 'refreshed', items: [] },
]

describe('BL-242: computer', () => {
  it('rows go where they happened, after a chip at the same point; later or empty ones are ignored; changes fold latest-wins', () => {
    const { items } = historyToItems(msgs as any, [], undefined, [], [chip], notices)
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'experience', 'experience-retired', 'user', 'assistant', 'experience-refreshed'])
    expect((items[3] as any).items).toEqual([RET])
    expect((items[6] as any).items).toEqual([{ id: 'exp_x', title: 'Gone soon', change: 'retired' }, { id: 'exp_e', title: 'New title', change: 'retired' }])
    expect(historyToItems(msgs as any, [], undefined, [], []).items.some((i) => i.kind.startsWith('experience'))).toBe(false)
  })
  it('a reopened retired row reloads lessons so it says whether the lesson is back in use or deleted', () => {
    const a = historyToItems(msgs as any, [], undefined, [], [], [notices[1]!]).items
    expect(experienceChipsKey(a)).not.toBe('')
    const row = a.find((i) => i.kind === 'experience-retired') as any
    expect(retiredLines(row.items)[0]).toMatchObject({ state: 'retired', canUndo: true })
    expect(retiredLines(row.items, { items: [{ id: 'exp_r', status: 'active' }] } as any)[0]!.state).toBe('back')
    expect(retiredLines(row.items, { items: [] } as any)[0]!.state).toBe('gone')
  })
})

