import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@ode/client'
import type { PlanRecord } from '@ode/server'
import { executeMenu, latestPlanId, planCard, planFoldedByDefault, planMeta, PLAN_TOOL } from '../src/renderer/src/lib/plan-doc'

const tool = (id: string, status: any = 'done', input: any = { title: 'Fix it', plan: '1. a\n2. b\n```\n3. no\n```' }) =>
  ({ kind: 'tool', id, name: PLAN_TOOL, input, status }) as Extract<ChatItem, { kind: 'tool' }>
const record = (o: Partial<PlanRecord> = {}): PlanRecord => ({
  path: '/p/.ode/plans/s.md',
  relPath: '.ode/plans/s.md',
  title: 'Fix it',
  steps: ['a', 'b'],
  savedAt: '2026-10-29T20:00:00Z',
  source: 'tool',
  version: 2,
  hash: 'x',
  ...o,
})

describe('plan document card', () => {
  it('finds the newest successful plan', () => {
    const items: ChatItem[] = [tool('a'), tool('b'), tool('c', 'error'), { kind: 'notice', id: 'n', text: 'x' }]
    expect(latestPlanId(items)).toBe('b')
    expect(latestPlanId([])).toBeUndefined()
  })

  it('is actionable only for the latest, unexecuted plan in plan mode when idle', () => {
    const plan = record()
    const ready = planCard(tool('b'), { latestId: 'b', plan, mode: 'plan', busy: false })
    expect(ready).toMatchObject({ title: 'Fix it', steps: 2, version: 2, relPath: '.ode/plans/s.md', state: 'ready', actionable: true })
    expect(planCard(tool('b'), { latestId: 'b', plan, mode: 'plan', busy: true }).actionable).toBe(false)
    expect(planCard(tool('b'), { latestId: 'b', plan, mode: 'default', busy: false }).actionable).toBe(false)
    const old = planCard(tool('a'), { latestId: 'b', plan, mode: 'plan', busy: false })
    expect(old).toMatchObject({ state: 'superseded', actionable: false, relPath: undefined, steps: 2 })
    const done = planCard(tool('b'), { latestId: 'b', plan: record({ executedAt: 'now', executedMode: 'auto' }), mode: 'auto', busy: false })
    expect(done).toMatchObject({ state: 'executed', executedMode: 'auto', actionable: false })
    expect(planCard(tool('b', 'running', {}), { latestId: 'b', busy: false })).toMatchObject({ state: 'waiting', title: 'Plan', markdown: '', steps: 0 })
  })

  it('describes and folds plans', () => {
    expect(planMeta({ steps: 1 })).toBe('1 step')
    expect(planMeta({ steps: 4, version: 3 })).toBe('4 steps · revision 3')
    expect(planMeta({ steps: 0 })).toBe('No steps')
    expect(planFoldedByDefault('a\nb', 'ready')).toBe(false)
    expect(planFoldedByDefault('a\nb', 'superseded')).toBe(true)
    expect(planFoldedByDefault('x\n'.repeat(40), 'ready')).toBe(true)
    expect(executeMenu(false).map((m) => m.id)).toEqual(['default', 'acceptEdits', 'auto', 'fullAccess'])
    expect(executeMenu(true).every((m) => m.disabled)).toBe(true)
  })
})
