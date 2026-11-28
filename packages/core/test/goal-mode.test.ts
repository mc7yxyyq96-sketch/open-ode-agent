import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  concreteFailures,
  createSession,
  GOAL_VERDICT_TOOL,
  judgeRound,
  MemorySessionStore,
  newGoalRecord,
  nextStep,
  normalizeGoal,
  runCheck,
  ScriptedMockModel,
  type AgentEvent,
  type MockStep,
} from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-goal-'))
})

async function drain(gen: AsyncGenerator<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of gen) out.push(e)
  return out
}
const toolNames = (call: any) => (call.tools ?? []).map((t: any) => t.name)
const verdict = (criteria: Array<[number, 'pass' | 'fail' | 'unverified', string]>, summary = 'checked'): MockStep => ({
  text: '',
  toolCalls: [{ name: GOAL_VERDICT_TOOL, input: { criteria: criteria.map(([index, status, evidence]) => ({ index, status, evidence })), summary } }],
})
const ofType = <T extends AgentEvent['type']>(ev: AgentEvent[], t: T) => ev.filter((e) => e.type === t) as Extract<AgentEvent, { type: T }>[]

describe('goal spec and judging', () => {
  it('normalises criteria and validates the round limit', () => {
    const g = normalizeGoal({ objective: ' add CSV export ', criteria: ['- the button exists', '1. tests pass', '', '- the button exists'] })
    expect(g).toEqual({ objective: 'add CSV export', criteria: ['the button exists', 'tests pass'], checks: [], maxRounds: 3 })
    expect(() => normalizeGoal({ objective: '', criteria: ['x'] })).toThrow(/describe/)
    expect(() => normalizeGoal({ objective: 'x', criteria: [] })).toThrow(/criterion/)
    expect(() => normalizeGoal({ objective: 'x', criteria: ['a'], maxRounds: 7 })).toThrow(/1 to 6/)
    expect(normalizeGoal({ objective: 'x', criteria: [], checks: ['true'], maxRounds: 6 }).maxRounds).toBe(6)
  })

  it('passes only when every criterion and check passes; repairs only concrete failures', () => {
    const g = newGoalRecord(normalizeGoal({ objective: 'x', criteria: ['a', 'b'], maxRounds: 2 }), 'acceptEdits')
    const ok = { command: 'true', exitCode: 0, ok: true, output: '', durationMs: 1 }
    const bad = { command: 'false', exitCode: 1, ok: false, output: 'boom', durationMs: 1 }
    const pass = judgeRound(g, 1, { criteria: [{ index: 1, status: 'pass', evidence: 'saw it' }, { index: 2, status: 'pass', evidence: 'ok' }], summary: 's' }, [ok])
    expect(pass.passed).toBe(true)
    expect(nextStep(g, pass)).toMatchObject({ done: true, status: 'passed' })
    // a failing check overrides the agent's claim
    const r = judgeRound(g, 1, { criteria: [{ index: 1, status: 'pass', evidence: '' }, { index: 2, status: 'pass', evidence: '' }], summary: '' }, [bad])
    expect(r.passed).toBe(false)
    expect(concreteFailures(g, r)).toEqual(['Check `false` exited 1:\nboom'])
    expect(nextStep(g, r)).toMatchObject({ done: false })
    expect(nextStep(g, { ...r, round: 2 })).toMatchObject({ done: true, status: 'failed' })
    // a fail without evidence is not concrete → unverified → inconclusive, no repair
    const vague = judgeRound(g, 1, { criteria: [{ index: 1, status: 'fail', evidence: '  ' }, { index: 9, status: 'fail', evidence: 'x' }], summary: '' }, [])
    expect(vague.criteria.map((c) => c.status)).toEqual(['unverified', 'unverified'])
    expect(nextStep(g, vague)).toMatchObject({ done: true, status: 'inconclusive' })
    const none = judgeRound(g, 1, undefined, [])
    expect(none.noVerdict).toBe(true)
    expect(nextStep(g, none)).toMatchObject({ done: true, status: 'inconclusive' })
  })

  it('runs check commands with exit codes, output tails and a timeout', async () => {
    const a = await runCheck('echo hello && exit 0', dir)
    expect(a).toMatchObject({ ok: true, exitCode: 0, output: 'hello' })
    const b = await runCheck('echo nope 1>&2; exit 3', dir)
    expect(b).toMatchObject({ ok: false, exitCode: 3, output: 'nope' })
    const c = await runCheck('sleep 5', dir, undefined, 200)
    expect(c).toMatchObject({ ok: false, timedOut: true })
    expect(c.durationMs).toBeLessThan(3000)
  })
})

describe('session.runGoal', () => {
  it('works, verifies, repairs a concrete failure and passes in round 2', async () => {
    const store = new MemorySessionStore()
    fs.writeFileSync(path.join(dir, 'flag'), 'no')
    const model = new ScriptedMockModel({
      turns: [
        [{ text: 'Implemented the export.' }],
        [verdict([[1, 'pass', 'button in Orders.tsx:12'], [2, 'fail', 'pnpm test: 1 failing (csv.test.ts)']]), { text: 'One failure.' }],
        [{ text: 'Fixed the CSV quoting.' }],
        [verdict([[1, 'pass', 'still there'], [2, 'pass', 'pnpm test: 12 passed']]), { text: 'All good.' }],
      ],
    })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'default', store })
    const ev = await drain(s.runGoal({ objective: 'Add CSV export', criteria: ['Export button exists', 'Tests pass'], checks: ['test -f flag'] }, { mode: 'acceptEdits' }))
    expect(s.permissions.mode).toBe('acceptEdits')
    // the work turn carries the hidden brief; GoalVerdict is offered only while verifying
    expect(JSON.stringify(model.calls[0].prompt)).toContain('Acceptance criteria')
    expect(toolNames(model.calls[0])).not.toContain(GOAL_VERDICT_TOOL)
    expect(toolNames(model.calls[1])).toContain(GOAL_VERDICT_TOOL)
    expect(toolNames(model.calls[3])).not.toContain(GOAL_VERDICT_TOOL)
    expect(JSON.stringify(model.calls[3].prompt)).toContain('pnpm test: 1 failing')
    expect(JSON.stringify(model.calls[1].prompt)).toContain('test -f flag')
    // exactly one done, at the end
    expect(ev.filter((e) => e.type === 'done')).toEqual([{ type: 'done', reason: 'stop' }])
    expect(ev.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    const verdicts = ofType(ev, 'goal.verdict')
    expect(verdicts.map((v) => v.round.passed)).toEqual([false, true])
    expect(ofType(ev, 'goal.phase').map((p) => `${p.round}:${p.phase}`)).toEqual(['1:verifying', '1:repairing', '2:verifying'])
    expect(ofType(ev, 'goal.check').map((c) => c.state)).toEqual(['running', 'passed', 'running', 'passed'])
    const fin = ofType(ev, 'goal.finished')[0].goal
    expect(fin).toMatchObject({ status: 'passed', mode: 'acceptEdits', maxRounds: 3 })
    expect(fin.rounds).toHaveLength(2)
    expect(store.get(s.id)?.meta.goal?.status).toBe('passed')
    expect(s.goal()?.id).toBe(fin.id)
    // the visible user lines are short; briefs are hidden
    const users = store.get(s.id)!.messages.filter((m: any) => m.role === 'user').map((m) => JSON.stringify(m.content))
    expect(users[1]).toContain('Verify the goal · round 1 of 3')
    expect(users[2]).toContain('Repair 1 failure · round 1 of 3')
  })

  it('stops after maxRounds with failures left, and a failing check beats a pass claim', async () => {
    const model = new ScriptedMockModel({
      turns: [[{ text: 'done' }], [verdict([[1, 'pass', 'looks fine']]), { text: 'ok' }], [{ text: 'tried' }], [verdict([[1, 'pass', 'fine']]), { text: 'ok' }]],
    })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    const ev = await drain(s.runGoal({ objective: 'make it green', criteria: ['works'], checks: ['exit 2'], maxRounds: 2 }))
    const fin = ofType(ev, 'goal.finished')[0].goal
    expect(fin.status).toBe('failed')
    expect(fin.rounds.map((r) => r.passed)).toEqual([false, false])
    expect(fin.reason).toMatch(/after 2 rounds/)
    expect(ofType(ev, 'goal.phase').filter((p) => p.phase === 'repairing')).toHaveLength(1)
  })

  it('ends inconclusive instead of repairing when nothing concrete failed', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }], [{ text: 'I think it works.' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'default' })
    const ev = await drain(s.runGoal({ objective: 'x', criteria: ['a'] }))
    expect(ofType(ev, 'goal.finished')[0].goal).toMatchObject({ status: 'inconclusive' })
    expect(model.calls).toHaveLength(2)
  })

  it('checks-only goals skip the verify turn; refuses plan mode and a second run', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'plan' })
    await expect(drain(s.runGoal({ objective: 'x', criteria: ['a'] }))).rejects.toThrow(/plan mode/)
    const ev = await drain(s.runGoal({ objective: 'x', criteria: [], checks: ['true'] }, { mode: 'default' }))
    expect(model.calls).toHaveLength(1)
    expect(ofType(ev, 'goal.finished')[0].goal.status).toBe('passed')
  })

  it('a stop during the work turn ends the goal as stopped', async () => {
    const ctl = new AbortController()
    const model = new ScriptedMockModel({ turns: [[{ text: 'working on it' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'default' })
    const ev: AgentEvent[] = []
    for await (const e of s.runGoal({ objective: 'x', criteria: ['a'] }, { signal: ctl.signal })) {
      ev.push(e)
      if (e.type === 'goal.started') ctl.abort()
    }
    expect(ofType(ev, 'goal.finished')[0].goal.status).toBe('stopped')
    expect(ev.at(-1)).toEqual({ type: 'done', reason: 'aborted' })
  })
})
