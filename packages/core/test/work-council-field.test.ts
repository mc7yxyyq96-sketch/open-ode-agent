import { describe, expect, it } from 'vitest'
import type { SplitTaskState } from '../src'
import { exhibitionFixture, runCouncil, verifyCouncilTrail, verifyDecision } from '../scripts/work-council'

function trail(): SplitTaskState[] {
  const task = (id: string, wave: number, partial: Partial<SplitTaskState>): SplitTaskState => ({
    id, description: id, report: 'Checked', status: 'done', tests: 'not-run', wave, ...partial,
  })
  const prices = ['charges.csv'], terms = ['receiving.txt'], from = ['fees', 'note']
  const draft = { title: 'review', summary: 'ready', digest: 'a'.repeat(64) }
  return [
    task('fees', 1, { workKind: 'table', sourceRefs: prices }),
    task('note', 1, { workKind: 'file', sourceRefs: terms }),
    task('plan', 2, { council: 'propose', verdict: 'support', sourceRefs: prices, from }),
    task('counter', 2, { council: 'challenge', verdict: 'object', objection: 2, sourceRefs: terms, from }),
    task('resolve', 3, { council: 'resolve', verdict: 'resolved', sourceRefs: terms, from: ['note', 'counter'] }),
    task('audit', 4, { council: 'audit', verdict: 'accept', draft, from: ['plan', 'counter', 'resolve'] }),
  ]
}

describe('optional independent decision exercise', () => {
  it('starts only with explicit settings and never sends credentials to remote plain HTTP', async () => {
    expect(await runCouncil({})).toEqual({ status: 'skipped' })
    expect(await runCouncil({ ODE_WORK_MODEL: 'test', ODE_WORK_API_KEY: 'do-not-return', ODE_WORK_BASE_URL: 'http://example.net' }))
      .toEqual({ status: 'failed', stage: 'configuration', calls: 0, approvals: [] })
  })

  it('generates two rejected quotes and two distinct valid offers with inclusive handover deadline', () => {
    for (let i = 0; i < 35; i++) {
      const d = exhibitionFixture(), totals = new Map<string, number>()
      for (const line of d.csv.trim().split('\n').slice(1)) {
        const [name, , value] = line.split(',')
        totals.set(name!, (totals.get(name!) ?? 0) + Number(value))
      }
      expect(totals.size).toBe(4)
      const feasible = d.quotes.filter(q => q.capacity >= d.count && q.total <= d.budget && q.end <= d.deadline)
      expect(feasible).toEqual(d.quotes.slice(2))
      expect(feasible[0]!.end).toBe(d.deadline)
      for (const [ix, q] of d.quotes.entries()) {
        expect(d.note).toContain(q.carrier + '可装 ' + q.capacity + ' 箱，预计 ' + q.arrival)
        expect(totals.get(q.carrier)).toBe(q.total)
        if (ix) expect(q.total).toBeGreaterThan(d.quotes[ix - 1]!.total)
      }
    }
  })

  it('checks the winning option in the summary as well as the supporting figures', () => {
    const d = exhibitionFixture()
    const summaries = d.quotes.map(q => q.carrier + ' ' + q.total + ' 元 ' + q.end)
    const body = [summaries.join('\n'), d.note, d.count, d.quotes[3]!.total - d.quotes[2]!.total].join('\n')
    verifyDecision(d, summaries[2]!, body)
    expect(() => verifyDecision(d, summaries[0]!, body)).toThrow()
    expect(() => verifyDecision(d, summaries[2]!, body.replace(summaries[3]!, ''))).toThrow()
  })

  it('rejects unchecked objections, incorrect sources, cyclic handoffs and stale approvals', () => {
    const good = trail()
    expect(verifyCouncilTrail(good)).toHaveLength(6)
    for (const index of [1, 2, 3, 4, 5]) expect(() => verifyCouncilTrail(good.filter((_, i) => i !== index))).toThrow()
    for (const [i, patch] of [
      [3, { objection: 1 }], [3, { sourceRefs: [] }], [4, { sourceRefs: ['charges.csv'] }],
      [3, { from: ['note'] }], [4, { from: ['audit'] }], [5, { from: ['plan', 'counter'] }],
      [5, { verdict: 'revise' }], [5, { draft: undefined }],
    ] as [number, Partial<SplitTaskState>][]) {
      const list = trail()
      Object.assign(list[i]!, patch)
      expect(() => verifyCouncilTrail(list)).toThrow()
    }
    const initial = { ...good.at(-1)!, id: 'draft', verdict: 'revise' as const }
    good.splice(5, 0, initial)
    expect(() => verifyCouncilTrail(good)).toThrow()
    initial.draft = { ...initial.draft!, digest: 'b'.repeat(64) }
    expect(verifyCouncilTrail(good)).toHaveLength(7)
  })

  it('checks only sources actually disputed and skips resolution when both views agree', () => {
    const tasks = trail()
    tasks[1]!.sourceRefs!.push('charges.csv')
    expect(verifyCouncilTrail(tasks)).toHaveLength(6)
    tasks[3]!.verdict = 'support'
    delete tasks[3]!.objection
    expect(() => verifyCouncilTrail(tasks)).toThrow()
    tasks.splice(4, 1)
    tasks[4]!.from = ['plan', 'counter']
    expect(verifyCouncilTrail(tasks)).toHaveLength(5)
  })
})
