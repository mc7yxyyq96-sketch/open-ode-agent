import { describe, expect, it } from 'vitest'
import type { GoalRecord, GoalRound } from '@ode/server'
import { checkDetail, checkHooks, draftFromGoal, emptyGoalDraft, goalCard, goalDefaultMode, goalRequest, goalBadge, goalShort, pastGoalSummary, railGoal, ringArcs, verdictLine } from '../src/renderer/src/lib/goal'
import { builtinCommands, parseSlash } from '../src/renderer/src/lib/picker'

const round = (o: Partial<GoalRound> = {}): GoalRound => ({ round: 1, criteria: [], checks: [], summary: '', passed: false, at: '2026-10-29T00:00:00Z', ...o })
const goal = (o: Partial<GoalRecord> = {}): GoalRecord => ({
  id: 'g1',
  objective: 'Add a --json flag',
  criteria: ['Valid JSON', 'Text output unchanged'],
  checks: ['pnpm test'],
  maxRounds: 3,
  mode: 'acceptEdits',
  status: 'working',
  rounds: [],
  startedAt: '2026-10-29T00:00:00Z',
  ...o,
})
const ck = (ok: boolean) => ({ command: 'pnpm test', exitCode: ok ? 0 : 1, ok, output: ok ? '' : 'FAIL', durationMs: 1500 })

describe('goal card view', () => {
  it('keeps the verification source on the right criterion and does not invent it on older records', () => {
    const source = { kind: 'tool' as const, name: 'Read', toolCallId: 'r1' }
    const r = round({ criteria: [
      { index: 1, status: 'pass', evidence: 'exact line', source },
      { index: 0, status: 'pass', evidence: 'old check' },
    ] })
    const v = goalCard(goal({ rounds: [r] }))
    expect(v.criteria.map((c) => c.source)).toEqual([undefined, source])
  })
  it('starts with pending criteria and no rounds used', () => {
    const v = goalCard(goal())
    expect(v).toMatchObject({ tone: 'run', label: 'Working', running: true, passedCount: 0 })
    expect(v.criteria.map((c) => c.status)).toEqual(['pending', 'pending'])
    expect(v.checks).toEqual([{ command: 'pnpm test', state: 'pending' }])
    expect(v.pips.map((p) => p.state)).toEqual(['todo', 'todo', 'todo'])
    expect(v.progress).toBe('Working · then up to 3 acceptance rounds')
  })
  it('shows the live check and the current round while verifying', () => {
    const v = goalCard(goal({ status: 'verifying' }), [{ command: 'pnpm test', state: 'running' }])
    expect(v.checks[0]!.state).toBe('running')
    expect(v.pips[0]!.state).toBe('current')
    expect(v.progress).toBe('Round 1 of 3 · verifying')
  })
  it('keeps the failed verdict visible while repairing', () => {
    const r1 = round({ criteria: [{ index: 0, status: 'pass', evidence: 'parsed' }, { index: 1, status: 'fail', evidence: 'header changed' }], checks: [ck(false)] })
    const v = goalCard(goal({ status: 'repairing', rounds: [r1] }))
    expect(v.criteria.map((c) => c.status)).toEqual(['pass', 'fail'])
    expect(v.criteria[1]!.evidence).toBe('header changed')
    expect(v.checks[0]).toMatchObject({ state: 'failed', detail: 'exit 1 · 1.5 s' })
    expect(v.pips.map((p) => p.state)).toEqual(['repairing', 'todo', 'todo'])
    expect(v.progress).toBe('Round 1 of 3 · repairing 2 failures')
    expect(v.passedCount).toBe(1)
  })
  it('reports a met goal with the reason', () => {
    const r1 = round({ criteria: [{ index: 1, status: 'fail', evidence: 'x' }], checks: [ck(true)] })
    const r2 = round({ round: 2, passed: true, criteria: [{ index: 0, status: 'pass', evidence: '' }, { index: 1, status: 'pass', evidence: '' }], checks: [ck(true)] })
    const v = goalCard(goal({ status: 'passed', rounds: [r1, r2], reason: 'All criteria verified.' }))
    expect(v).toMatchObject({ tone: 'ok', label: 'Goal met', running: false, reason: 'All criteria verified.', progress: 'Met in round 2 of 3', passedCount: 2 })
    expect(v.pips.map((p) => p.state)).toEqual(['failed', 'passed', 'todo'])
  })
  it('marks a round without concrete failures as inconclusive', () => {
    const r1 = round({ criteria: [{ index: 0, status: 'unverified', evidence: '' }], checks: [ck(true)], noVerdict: true })
    const v = goalCard(goal({ status: 'inconclusive', rounds: [r1], reason: 'no verdict' }))
    expect(v.tone).toBe('warn')
    expect(v.pips[0]!.state).toBe('inconclusive')
    expect(v.progress).toBe('1 of 3 rounds used')
  })
})

describe('verdict line', () => {
  it('summarises a round', () => {
    const r = round({ criteria: [{ index: 0, status: 'pass', evidence: '' }, { index: 1, status: 'fail', evidence: 'e' }], checks: [ck(false)] })
    expect(verdictLine(r, 2)).toEqual({ tone: 'bad', title: 'Round 1 · failed', detail: '1 of 2 criteria passed · 1 failed · 1 of 1 check failed' })
    expect(verdictLine(round({ round: 2, passed: true, checks: [ck(true)] }), 0)).toEqual({ tone: 'ok', title: 'Round 2 · passed', detail: 'check passed' })
    expect(verdictLine(round({ noVerdict: true, criteria: [{ index: 0, status: 'unverified', evidence: '' }] }), 1).tone).toBe('warn')
  })
})

describe('goal dialog', () => {
  it('validates and builds the request', () => {
    expect(goalRequest(emptyGoalDraft())).toEqual({ ok: false, problem: 'Describe the goal' })
    expect(goalRequest({ ...emptyGoalDraft('Ship it') })).toMatchObject({ ok: false, problem: /criterion or check/ })
    const r = goalRequest({ objective: ' Ship it ', criteria: '- builds\n\n2. tests pass\n[x] docs', checks: 'pnpm test', rounds: 9, mode: 'auto' })
    expect(r).toEqual({ ok: true, body: { objective: 'Ship it', criteria: ['builds', 'tests pass', 'docs'], checks: ['pnpm test'], maxRounds: 6, mode: 'auto' }, summary: '3 criteria · 1 check · ≤ 6 rounds' })
    expect(goalRequest({ ...emptyGoalDraft('x'), checks: 'a\nb\nc\nd\ne' })).toEqual({ ok: false, problem: 'At most 4 check commands' })
  })
  it('prefills from an earlier goal and picks a sensible mode', () => {
    expect(draftFromGoal(goal())).toEqual({ objective: 'Add a --json flag', criteria: 'Valid JSON\nText output unchanged', checks: 'pnpm test', rounds: 3, mode: 'acceptEdits' })
    expect(goalDefaultMode('plan')).toBe('acceptEdits')
    expect(goalDefaultMode('auto')).toBe('auto')
    expect(goalShort(goal({ objective: 'a'.repeat(80) }), 10)).toBe('aaaaaaaaa…')
  })
  it('/goal opens the dialog with the objective', () => {
    const on = builtinCommands({ modes: [], models: [], canCompact: true, canNew: true, canGoal: true })
    expect(parseSlash('/goal make CI green', on)).toEqual({ kind: 'goal', objective: 'make CI green' })
    expect(parseSlash('/goal', on)).toEqual({ kind: 'goal', objective: '' })
    expect(parseSlash('/goal x', builtinCommands({ modes: [], models: [], canCompact: true, canNew: true }))).toBeNull()
  })
})

describe('check detail', () => {
  it('shows a check a deny rule blocked instead of an exit code', () => {
    expect(checkDetail({ command: 'rm -f x', exitCode: null, ok: false, output: '', durationMs: 0, denied: 'denied by rule Bash(rm *)' })).toBe('blocked · denied by rule Bash(rm *)')
    expect(checkDetail({ command: 'true', exitCode: 0, ok: true, output: '', durationMs: 12 })).toBe('exit 0 · 12 ms')
  })
})

describe('goal history: earlier-goal card summary and the sidebar chip', () => {
  const pass = round({ passed: true, criteria: [{ index: 0, status: 'pass', evidence: 'ok' }, { index: 1, status: 'pass', evidence: 'ok' }], checks: [ck(true)] })
  it('summarises an earlier goal in one line', () => {
    expect(pastGoalSummary(goal({ status: 'passed', rounds: [pass] }))).toBe('2 of 2 criteria passed · check passed')
    const bad = round({ criteria: [{ index: 0, status: 'pass', evidence: '' }, { index: 1, status: 'fail', evidence: 'changed' }], checks: [ck(false)] })
    expect(pastGoalSummary(goal({ status: 'failed', rounds: [bad], reason: 'Not met after 3 rounds.' }))).toBe('1 of 2 criteria passed · 1 of 1 check failed · Not met after 3 rounds.')
    expect(pastGoalSummary(goal({ status: 'stopped', reason: 'Stopped by you.' }))).toBe('0 of 2 criteria passed · 1 check not run · Stopped by you.')
    expect(pastGoalSummary(goal({ criteria: [], checks: [], status: 'stopped' }))).toBe('No acceptance round ran')
  })
  it('gives the sidebar a short chip for the latest goal', () => {
    expect(goalBadge(undefined)).toBeUndefined()
    expect(goalBadge(goal())).toMatchObject({ tone: 'run', text: 'Goal', running: true })
    expect(goalBadge(goal({ status: 'verifying' }))).toMatchObject({ text: '1/3', title: 'Goal: Add a --json flag — Round 1 of 3 · verifying' })
    expect(goalBadge(goal({ status: 'repairing', rounds: [round({ round: 2 })] }))!.text).toBe('2/3')
    expect(goalBadge(goal({ status: 'passed', rounds: [pass] }))).toMatchObject({ tone: 'ok', text: 'Met', running: false })
    expect(goalBadge(goal({ status: 'failed', reason: 'Not met after 3 rounds.' }))).toMatchObject({ tone: 'bad', text: 'Not met', title: 'Goal: Add a --json flag — Not met after 3 rounds.' })
    expect(goalBadge(goal({ status: 'inconclusive' }))!.tone).toBe('warn')
    expect(goalBadge(goal({ status: 'stopped' }))).toBeUndefined()
  })
})

describe('goal check hooks on the card', () => {
  const pre = { event: 'PreToolUse' as const, command: 'node guard.js', matcher: 'Bash', toolName: 'Bash', toolCallId: 'goal-check-1-0', outcome: 'blocked' as const, exitCode: 2, durationMs: 40, message: 'checks must not write files' }
  it('a hook-blocked check reads "blocked by a hook" and its run becomes a chip with the message', () => {
    const r = { command: 'touch ran', exitCode: null, ok: false, output: '', durationMs: 0, denied: 'blocked by a PreToolUse hook: checks must not write files', blockedBy: 'hook' as const, hooks: [pre] }
    expect(checkDetail(r)).toBe('blocked by a hook')
    expect(checkHooks(r)).toEqual([{ event: 'PreToolUse', command: 'node guard.js', matcher: 'Bash', outcome: 'blocked', exitCode: 2, durationMs: 40, message: 'checks must not write files' }])
    expect(checkHooks({ ...r, hooks: [] })).toBeUndefined()
    const g = goal({ checks: ['touch ran'], status: 'failed', rounds: [round({ checks: [r] })] })
    expect(goalCard(g).checks[0]).toMatchObject({ command: 'touch ran', state: 'failed', detail: 'blocked by a hook', hooks: [{ event: 'PreToolUse', outcome: 'blocked' }] })
  })
  it('live checks carry their hook runs while verifying', () => {
    const ok = { ...ck(true), hooks: [{ ...pre, outcome: 'ok' as const, exitCode: 0, message: undefined }] }
    const v = goalCard(goal({ status: 'verifying' }), [{ command: 'pnpm test', state: 'passed', result: ok }])
    expect(v.checks[0].hooks?.map((h) => [h.event, h.outcome])).toEqual([['PreToolUse', 'ok']])
  })
})

describe('goal on the folded sidebar rail', () => {
  const pass = round({ round: 2, passed: true })
  const fail = round({ round: 1, criteria: [{ index: 0, status: 'fail', evidence: 'no' }] })
  it('splits the ring into one arc per round, starting at 12 o\'clock with even gaps', () => {
    const c = 2 * Math.PI * 10
    const arcs = ringArcs(4, 10, 2)
    expect(arcs).toHaveLength(4)
    const len = Number(arcs[0]!.dasharray.split(' ')[0])
    expect(len).toBeCloseTo(c / 4 - 2, 1)
    expect(arcs.map((a) => a.dashoffset)).toEqual([-1, -16.71, -32.42, -48.12])
    // one round = a full circle without a gap
    expect(ringArcs(1, 10)[0]).toEqual({ dasharray: '62.83 0', dashoffset: -0 })
    expect(ringArcs(0, 10)).toHaveLength(1)
  })
  it('running goals light the current round; working means no round yet', () => {
    const w = railGoal(goal())!
    expect(w).toMatchObject({ tone: 'run', running: true, glyph: undefined, label: 'goal working, then up to 3 acceptance rounds' })
    expect(w.arcs.map((a) => a.state)).toEqual(['todo', 'todo', 'todo'])
    const v = railGoal(goal({ status: 'verifying', rounds: [fail] }))!
    expect(v.arcs.map((a) => a.state)).toEqual(['failed', 'current', 'todo'])
    expect(v.label).toBe('goal round 2 of 3, verifying')
    expect(railGoal(goal({ status: 'repairing', rounds: [fail] }))!.arcs[0]!.state).toBe('repairing')
  })
  it('decided goals get a glyph and a short spoken outcome; stopped goals show nothing', () => {
    expect(railGoal(goal({ status: 'passed', rounds: [fail, pass] }))).toMatchObject({ tone: 'ok', glyph: 'check', running: false, label: 'goal met (in round 2 of 3)' })
    const bad = railGoal(goal({ status: 'failed', rounds: [fail], reason: 'x'.repeat(200) }))!
    expect(bad).toMatchObject({ tone: 'bad', glyph: 'x' })
    expect(bad.label.length).toBeLessThan(140)
    expect(bad.label.endsWith('…')).toBe(true)
    expect(railGoal(goal({ status: 'inconclusive', rounds: [round()] }))).toMatchObject({ tone: 'warn', glyph: '?', label: 'goal unsure' })
    expect(railGoal(goal({ status: 'stopped' }))).toBeUndefined()
    expect(railGoal(undefined)).toBeUndefined()
  })
})
