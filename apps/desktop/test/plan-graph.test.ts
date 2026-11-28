import { describe, expect, it } from 'vitest'
import type { PlanGraphNode } from '@ode/client'
import { acceptanceMet, nodeTitle } from '../src/renderer/src/lib/plan'

// BL-028: plan graph tooltip + acceptance checklist helpers.

const node = (over: Partial<PlanGraphNode>): PlanGraphNode =>
  ({ key: 'k', id: 'fix', hasId: true, role: 'build', description: 'Fix the bug', dependsOn: [], acceptance: [], state: 'done', waitingOn: [], level: 0, row: 0, ...over }) as PlanGraphNode

describe('acceptanceMet', () => {
  const report = 'Fixed.\n\n## Acceptance\n- Totals use integer cents: met\n- No float math left — not met\n- Tests pass ✅'
  it('ticks criteria the report marks met', () => {
    expect(acceptanceMet(report, 'Totals use integer cents')).toBe(true)
    expect(acceptanceMet(report, 'tests pass')).toBe(true)
  })
  it('does not tick "not met" or unmentioned criteria', () => {
    expect(acceptanceMet(report, 'No float math left')).toBe(false)
    expect(acceptanceMet(report, 'Docs updated')).toBe(false)
    expect(acceptanceMet('', 'x')).toBe(false)
  })
})

describe('nodeTitle', () => {
  it('lists id, role, state, deps and acceptance', () => {
    const t = nodeTitle(node({ dependsOn: ['scan'], acceptance: ['cents'], agentId: 'a1' }))
    expect(t).toContain('#fix · build agent · Done')
    expect(t).toContain('After scan')
    expect(t).toContain('• cents')
    expect(t).toContain('Click to open')
  })
  it('says what a waiting node waits on', () => {
    const t = nodeTitle(node({ state: 'waiting', hasId: false, dependsOn: ['scan', 'notes'], waitingOn: ['notes'] }))
    expect(t).toContain('Waiting on notes')
    expect(t).not.toContain('#')
    expect(t).not.toContain('Click')
  })
})
