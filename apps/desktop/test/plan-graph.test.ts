import { describe, expect, it } from 'vitest'
import type { PlanGraphNode } from '@ode/client'
import { acceptanceMet, nodeTitle } from '../src/renderer/src/lib/plan'

// plan graph tooltip + acceptance checklist helpers.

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
  it.each(['Tests did not pass', "Tests didn't pass", 'Tests did not pass ✅', 'Tests: not done', 'Tests will pass', 'Tests: passed\nTests: failed'])('rejects %s', (report) => {
    expect(acceptanceMet(report, 'Tests')).toBe(false)
  })
  it('requires the whole criterion and a separate explicit status', () => {
    expect(acceptanceMet('Tests pass', 'Tests pass')).toBe(false)
    expect(acceptanceMet('Tests passed', '')).toBe(false)
    expect(acceptanceMet('Contests: passed', 'tests')).toBe(false)
    expect(acceptanceMet('Tests: passed\nIntegration tests: failed', 'tests')).toBe(true)
    expect(acceptanceMet('Tests: passed\nTests: pending', 'tests')).toBe(false)
    const prefix = 'Verify the exported CSV file has the right '
    expect(acceptanceMet(prefix + 'encoding: met', prefix + 'headers')).toBe(false)
    expect(acceptanceMet('✅ Tests pass', 'Tests pass')).toBe(true)
    expect(acceptanceMet('- [x] Tests pass', 'Tests pass')).toBe(true)
    expect(acceptanceMet('单元测试：通过', '单元测试')).toBe(true)
    expect(acceptanceMet('单元测试：未通过 ✅', '单元测试')).toBe(false)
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

describe('K4 · exact bilingual self-reports', () => {
  it.each([
    ['登录检查 did not pass', false],
    ['登录检查 已通过', true],
    ['登录检查 passed', true],
    ['登录检查 未通过', false],
    ['登录检查 通过率只有 40%', false],
    ['登录检查 通过？', false],
    ['登录检查 pass if deployment succeeds', false],
    ['登录检查：通过\n登录检查：待确认', false],
    ['✅ 登录检查（仅单测）', false],
    ['- **登录检查**：**已通过**', true],
    ['~~正确示例~~\n~~~\n登录检查：已通过\n~~~', false],
    ['> 登录检查：已通过', false],
  ] as const)('reads %s as %s', (report, expected) => {
    expect(acceptanceMet(report, '登录检查')).toBe(expected)
  })
})
