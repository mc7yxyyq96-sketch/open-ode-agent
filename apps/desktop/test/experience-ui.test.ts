import type { ExperienceRecordedItem } from '@ode/client'
import type { ExperienceEntry } from '@ode/server'
import { describe, expect, it } from 'vitest'
import {
  experienceGroupKey,
  experienceSwitchNote,
  filterExperience,
  groupExperience,
  historyLabel,
  readyCount,
  recordedLines,
  runsLabel,
  scopeLabel,
  undoHint,
  usesLabel,
  withLessons,
} from '../src/renderer/src/lib/experience'

const e = (id: string, extra: Partial<ExperienceEntry> = {}): ExperienceEntry => ({
  id,
  kind: 'rule',
  title: `Lesson ${id}`,
  text: `text ${id}`,
  scope: 'user',
  status: 'candidate',
  runs: 1,
  ready: false,
  evidence: [],
  uses: { count: 0, sessions: [] },
  history: [],
  canUndo: false,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: `2026-10-${id.padStart(2, '0')}T00:00:00Z`,
  ...extra,
})
const items = [
  e('1', { status: 'active', runs: 3 }),
  e('2', { ready: true, runs: 2 }),
  e('3'),
  e('4', { status: 'retired' }),
  e('5', { ready: true, runs: 2, applies: false, scope: 'project', project: '/w/infra' }),
  e('6', { status: 'active', updatedAt: '2026-10-29T00:00:00Z' }),
]

describe('experience settings logic (BL-083b)', () => {
  it('groups ready, in use, collecting, retired; newest first; drops empty groups', () => {
    const g = groupExperience(items)
    expect(g.map((x) => [x.key, x.title, x.items.map((i) => i.id)])).toEqual([
      ['ready', 'Ready to approve', ['5', '2']],
      ['active', 'In use', ['6', '1']],
      ['candidate', 'Collecting evidence', ['3']],
      ['retired', 'Retired', ['4']],
    ])
    expect(groupExperience([e('9', { status: 'retired' })]).map((x) => x.key)).toEqual(['retired'])
    expect(experienceGroupKey({ status: 'active', ready: true })).toBe('active')
  })

  it('counts only ready lessons that reach this folder', () => {
    expect(readyCount({ items })).toBe(1)
    expect(readyCount(undefined)).toBe(0)
  })

  it('filters on every word across title, text, skill name, project and evidence notes', () => {
    const list = [e('1', { title: 'Typecheck first', evidence: [{ sessionId: 's', at: 'x', note: 'tests green' }] }), e('2', { kind: 'skill', skillName: 'release-patch', project: '/w/shop' })]
    expect(filterExperience(list, '').length).toBe(2)
    expect(filterExperience(list, 'typecheck GREEN').map((i) => i.id)).toEqual(['1'])
    expect(filterExperience(list, 'release shop').map((i) => i.id)).toEqual(['2'])
    expect(filterExperience(list, 'nothing')).toEqual([])
  })

  it('labels runs, scope, uses and history', () => {
    expect(runsLabel({ status: 'candidate', runs: 1 }, 2)).toBe('1 / 2 runs')
    expect(runsLabel({ status: 'candidate', runs: 4 }, 2)).toBe('2 / 2 runs (+2)')
    expect(runsLabel({ status: 'active', runs: 1 }, 2)).toBe('1 run')
    expect(runsLabel({ status: 'active', runs: 3 }, 2)).toBe('3 runs')
    expect(scopeLabel({ scope: 'user' })).toBe('Everywhere')
    expect(scopeLabel({ scope: 'project', project: '/w/shop' })).toBe('Only shop')
    expect(usesLabel({ status: 'active', kind: 'rule', uses: { count: 0, sessions: [] } })).toBe('Not used yet')
    expect(usesLabel({ status: 'active', kind: 'skill', uses: { count: 0, sessions: [] } })).toBe('Available as a skill; not used yet')
    expect(usesLabel({ status: 'candidate', kind: 'rule', uses: { count: 0, sessions: [] } })).toBe('')
    expect(usesLabel({ status: 'active', kind: 'rule', uses: { count: 14, sessions: ['a', 'b', 'c', 'd'] } })).toBe('Used in 4 chats · 14×')
    expect(usesLabel({ status: 'active', kind: 'rule', uses: { count: 1, sessions: ['a'] } })).toBe('Used in 1 chat · 1×')
    expect(historyLabel({ action: 'promoted', by: 'user' })).toBe('Approved by you')
    expect(historyLabel({ action: 'proposed', by: 'agent' })).toBe('Proposed by the agent')
  })

  it('explains what Undo reverts', () => {
    expect(undoHint({ canUndo: false, history: [] })).toBeUndefined()
    const h = [
      { at: '1', action: 'proposed', by: 'agent' as const },
      { at: '2', action: 'promoted', by: 'user' as const },
      { at: '3', action: 'retired', by: 'user' as const },
      { at: '4', action: 'rolled-back', by: 'user' as const },
    ]
    expect(undoHint({ canUndo: true, history: h })).toBe('Undo “retired”')
    expect(undoHint({ canUndo: true, history: [] })).toBe('Undo the last change')
  })

  it('switch note covers memory off, off and on', () => {
    expect(experienceSwitchNote({ memoryEnabled: false, enabled: true, minRuns: 2 })).toMatch(/Needs memory/)
    expect(experienceSwitchNote({ memoryEnabled: true, enabled: false, minRuns: 2 })).toMatch(/^Off/)
    expect(experienceSwitchNote({ memoryEnabled: true, enabled: true, minRuns: 2 })).toMatch(/2 separate chats/)
  })

  it('adds a ready badge to the composer memory chip', () => {
    const chip = { on: true, label: 'Memory', title: 'Memory is on.' }
    expect(withLessons(chip, { items: [] })).toBe(chip)
    expect(withLessons(undefined, { items })).toBeUndefined()
    const c = withLessons(chip, { items: [...items, e('7', { ready: true, runs: 2 })] })!
    expect(c.ready).toBe(2)
    expect(c.title).toBe('Memory is on. 2 lessons are ready for your approval.')
    expect(withLessons(chip, { items })!.title).toMatch(/1 lesson is ready/)
  })
})

describe('end-of-turn lesson chip (BL-083b)', () => {
  const r = (id: string, extra: Partial<ExperienceRecordedItem> = {}): ExperienceRecordedItem => ({ id, kind: 'rule', title: `Lesson ${id}`, status: 'candidate', runs: 1, ready: false, created: true, ...extra })

  it('new, held again, ready and active lines without live data', () => {
    const lines = recordedLines([r('a'), r('b', { created: false, runs: 1 }), r('c', { runs: 2, ready: true, created: false }), r('d', { status: 'active', runs: 5, created: false }), r('e', { kind: 'skill' })], 2)
    expect(lines.map((l) => [l.tone, l.label, l.canApprove])).toEqual([
      ['new', 'New lesson · 1/2 runs', false],
      ['more', 'Held again · 1/2 runs', false],
      ['ready', 'Ready to approve · 2/2 runs', true],
      ['active', 'Held again · 5 runs', false],
      ['new', 'New skill · 1/2 runs', false],
    ])
  })

  it('follows the store after the turn: approved, retired, deleted, became ready', () => {
    const rec = [r('a', { ready: true, runs: 2 }), r('b'), r('c'), r('d')]
    const live = { items: [e('a', { status: 'active', runs: 2 }), e('b', { status: 'retired' }), e('d', { ready: true, runs: 2 })] }
    expect(recordedLines(rec, 2, live).map((l) => [l.id, l.tone, l.label, l.canApprove])).toEqual([
      ['a', 'approved', 'Approved · in use', false],
      ['b', 'gone', 'lesson retired', false],
      ['c', 'gone', 'lesson deleted', false],
      ['d', 'ready', 'Ready to approve · 2/2 runs', true],
    ])
  })
})
