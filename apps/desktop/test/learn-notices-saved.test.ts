
import { describe, expect, it } from 'vitest'
import { historyToItems, type SavedLessonNotice } from '@ode/client'
import { memoryRefreshedLines, memoryRefreshKey } from '../src/renderer/src/lib/memory'
import { lastSwitchedId, learningSwitchedHead, learningSwitchedState, type LearningSwitchedItem } from '../src/renderer/src/lib/learning-switch'

const msgs = [
  { role: 'user', content: 'fix the test' },
  { role: 'assistant', content: 'Fixed.' },
  { role: 'user', content: 'thanks' },
  { role: 'assistant', content: 'Any time.' },
]
const MEM = (id: string, change: 'added' | 'edited' | 'forgotten', text = `memory ${id}`) => ({ id, text, scope: 'user' as const, change })
const notices: SavedLessonNotice[] = [
  // added then forgotten in the same row cancels out; added then edited stays added
  { index: 4, type: 'memory', items: [MEM('m1', 'added'), MEM('m2', 'forgotten', 'Tabs for indentation'), MEM('m1', 'forgotten'), MEM('m3', 'added', 'Use pnpm'), MEM('m3', 'edited', 'Use pnpm 9')] },
  { index: 2, type: 'switched', memory: false, experience: false, changed: ['memory', 'experience'], memories: 0, lessons: 0 },
  { index: 2, type: 'retired', items: [{ id: 'exp_r', kind: 'rule', title: 'Rerun', failed: 3, ok: 0, reason: 'stuck' }] },
  { index: 9, type: 'switched', memory: true, experience: true, changed: ['memory'], memories: 1, lessons: 0 },
  { index: 3, type: 'memory', items: [] },
  { index: 3, type: 'switched', memory: true, experience: true, changed: [], memories: 0, lessons: 0 },
  // a type a newer version might add is skipped
  { index: 3, type: 'future', items: [{ id: 'x' }] } as any,
]

describe('BL-244: computer', () => {
  it('rows go where they happened, in saved order at the same point; empty, later and unknown ones are skipped; memory changes fold', () => {
    const { items } = historyToItems(msgs as any, [], undefined, [], [], notices)
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'learning-switched', 'experience-retired', 'user', 'assistant', 'memory-refreshed'])
    expect(items[2]).toMatchObject({ memory: false, experience: false, changed: ['memory', 'experience'], memories: 0, lessons: 0 })
    expect((items[6] as any).items).toEqual([MEM('m2', 'forgotten', 'Tabs for indentation'), { ...MEM('m3', 'edited', 'Use pnpm 9'), change: 'added' }])
  })
  it('a reopened memory row re-reads memories and says what each one is now', () => {
    const { items } = historyToItems(msgs as any, [], undefined, [], [], [notices[0]!])
    expect(memoryRefreshKey(items)).not.toBe('')
    const row = items.find((i) => i.kind === 'memory-refreshed') as any
    const now = memoryRefreshedLines(row.items, { memories: [{ id: 'm2', text: 'Tabs for indentation' }] } as any)
    expect(now.map((l) => [l.id, l.since])).toEqual([
      ['m2', 'back'],
      ['m3', 'gone'],
    ])
    // a saved text cut to a reminder still matches the memory it came from
    const cut = memoryRefreshedLines([MEM('m4', 'added', 'Use pnpm 9, never…')], { memories: [{ id: 'm4', text: 'Use pnpm 9, never npm or yarn' }] } as any)
    expect(cut[0]!.since).toBeUndefined()
  })
  it('a reopened switch row says whether the chat still has it that way; only the last one can turn it back', () => {
    const { items } = historyToItems(msgs as any, [], undefined, [], [], [notices[1]!])
    const row = items.find((i) => i.kind === 'learning-switched') as LearningSwitchedItem
    expect(lastSwitchedId(items)).toBe(row.id)
    expect(learningSwitchedHead(row)).toBe('Memory off for this chat from this step')
    expect(learningSwitchedState(row, { memory: false, experience: false }, true).action?.value).toBe(true)
    expect(learningSwitchedState(row, { memory: true, experience: true }, true).since).toBe('Turned back on since')
  })
})

