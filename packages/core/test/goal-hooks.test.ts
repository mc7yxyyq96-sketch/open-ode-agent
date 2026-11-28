import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  checkOutcome,
  concreteFailures,
  createSession,
  goalCheckToolId,
  goalDenialMessage,
  hookBlockedCheck,
  isGoalCheckToolId,
  judgeRound,
  MemorySessionStore,
  newGoalRecord,
  nextStep,
  normalizeGoal,
  ScriptedMockModel,
  verifyMessage,
  type AgentEvent,
  type HooksConfig,
} from '../src'

// BL-029e (user decision 2026-10-29 14:53): goal check commands fire PreToolUse/PostToolUse hooks as a Bash call.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-goal-hooks-'))
})
async function drain(gen: AsyncGenerator<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of gen) out.push(e)
  return out
}
const ofType = <T extends AgentEvent['type']>(ev: AgentEvent[], t: T) => ev.filter((e) => e.type === t) as Extract<AgentEvent, { type: T }>[]

/** a node script in the workspace that gets the hook input on stdin; returns the command */
function script(name: string, body: string): string {
  fs.writeFileSync(path.join(dir, name), `const input = JSON.parse(require('fs').readFileSync(0, 'utf8'));\n${body}\n`)
  return `node ${name}`
}
/** PreToolUse guard: refuses commands that mention "forbidden" (exit 2); records what it saw */
const guard = () =>
  script(
    'guard.js',
    `require('fs').appendFileSync('pre.log', input.tool_name + ' ' + input.tool_use_id + ' ' + input.tool_input.command + '\\n');
     if (/forbidden/.test(input.tool_input.command)) { process.stderr.write('no forbidden commands here'); process.exit(2) }`,
  )
/** PostToolUse audit: records command + exit code; optional feedback block */
const audit = (feedback = false) =>
  script(
    'audit.js',
    `require('fs').appendFileSync('post.log', input.tool_input.command + ' exit=' + input.tool_response.exitCode + ' out=' + input.tool_response.output.trim() + '\\n');
     ${feedback ? `console.log(JSON.stringify({ decision: 'block', reason: 'coverage dropped below 80%' }))` : ''}`,
  )
const read = (f: string) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '')

describe('goal check hook helpers', () => {
  it('records a hook-blocked check as blocked by a hook, not repairable, and says so', () => {
    const g = newGoalRecord(normalizeGoal({ objective: 'x', criteria: ['a'], checks: ['rm x'], maxRounds: 3 }), 'acceptEdits')
    const c = hookBlockedCheck('rm x', 'no rm\nsecond line', [])
    expect(c).toMatchObject({ ok: false, exitCode: null, blockedBy: 'hook', denied: 'blocked by a PreToolUse hook: no rm' })
    expect(checkOutcome(c)).toBe('blocked (blocked by a PreToolUse hook: no rm)')
    const r = judgeRound(g, 1, { criteria: [{ index: 1, status: 'pass', evidence: 'ok' }], summary: '' }, [c])
    expect(concreteFailures(g, r)).toEqual([])
    const n = nextStep(g, r) as any
    expect(n).toMatchObject({ done: true, status: 'failed' })
    expect(n.reason).toBe('Check `rm x` was blocked by a PreToolUse hook: no rm. Change the check or the hook and run again.')
    expect(goalDenialMessage([{ command: 'rm x', reason: c.denied!, by: 'hook' }])).toBe(
      'check command `rm x` (blocked by a PreToolUse hook: no rm) is blocked by a PreToolUse hook; change the check or the hook',
    )
    expect(goalDenialMessage([{ command: 'a', reason: 'r' }, { command: 'b', reason: 'h', by: 'hook' }])).toMatch(/blocked by your permission deny rules and PreToolUse hooks; change the check or the rule or the hook$/)
    expect(goalCheckToolId(2, 1)).toBe('goal-check-2-1')
    expect(isGoalCheckToolId('goal-check-2-1')).toBe(true)
    expect(isGoalCheckToolId('call_1')).toBe(false)
  })

  it('puts PostToolUse feedback in the verify brief', () => {
    const g = newGoalRecord(normalizeGoal({ objective: 'x', criteria: ['a'], checks: ['pnpm test'] }), 'acceptEdits')
    const ctx = verifyMessage(g, 1, [{ command: 'pnpm test', exitCode: 0, ok: true, output: '', durationMs: 5, hookFeedback: 'coverage dropped' }]).context
    expect(ctx).toContain('- `pnpm test` → exit 0\n  PostToolUse hook feedback: coverage dropped')
  })
})

describe('session: goal checks run Bash hooks', () => {
  it('PreToolUse sees each check as a Bash call (matcher applies) and PostToolUse gets its output and exit code', async () => {
    const hooks: HooksConfig = {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ command: guard() }] }, { matcher: 'Edit', hooks: [{ command: 'touch edit-hook-ran' }] }],
      PostToolUse: [{ matcher: 'Bash', hooks: [{ command: audit() }] }],
    }
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', hooks })
    const ev = await drain(s.runGoal({ objective: 'x', criteria: [], checks: ['echo hello', 'exit 3'], maxRounds: 1 }))
    // start-up check (round 0) + round 1
    expect(read('pre.log').trim().split('\n')).toEqual(['Bash goal-check-0-0 echo hello', 'Bash goal-check-0-1 exit 3', 'Bash goal-check-1-0 echo hello', 'Bash goal-check-1-1 exit 3'])
    expect(read('post.log').trim().split('\n')).toEqual(['echo hello exit=0 out=hello', 'exit 3 exit=3 out='])
    expect(fs.existsSync(path.join(dir, 'edit-hook-ran'))).toBe(false)
    const hookEv = ofType(ev, 'hook.result')
    expect(hookEv.map((h) => `${h.event}:${h.toolCallId}`)).toEqual(['PreToolUse:goal-check-1-0', 'PostToolUse:goal-check-1-0', 'PreToolUse:goal-check-1-1', 'PostToolUse:goal-check-1-1'])
    expect(hookEv.every((h) => h.toolName === 'Bash' && h.outcome === 'ok')).toBe(true)
    const done = ofType(ev, 'goal.check').filter((c) => c.result)
    expect(done[0].result).toMatchObject({ ok: true, hooks: [{ event: 'PreToolUse' }, { event: 'PostToolUse' }] })
    expect(done[1].result).toMatchObject({ ok: false, exitCode: 3 })
    expect(ofType(ev, 'goal.finished')[0].goal.status).toBe('failed')
  })

  it('a blocking PreToolUse hook makes runGoal refuse up front: no model call, nothing run', async () => {
    const hooks: HooksConfig = { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: guard() }] }] }
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }]] })
    const store = new MemorySessionStore()
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', store, hooks })
    expect(await s.goalCheckHookBlocks(['true', 'touch forbidden'])).toEqual([{ command: 'touch forbidden', reason: 'blocked by a PreToolUse hook: no forbidden commands here', by: 'hook' }])
    await expect(drain(s.runGoal({ objective: 'x', criteria: ['a'], checks: ['true', 'touch forbidden'] }))).rejects.toThrow(/`touch forbidden` \(blocked by a PreToolUse hook: no forbidden commands here\) is blocked by a PreToolUse hook/)
    expect(model.calls).toHaveLength(0)
    expect(fs.existsSync(path.join(dir, 'forbidden'))).toBe(false)
    expect(store.get(s.id)?.meta.goal).toBeUndefined()
    // no PreToolUse hooks: nothing to run
    expect(await createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' }).goalCheckHookBlocks(['touch forbidden'])).toEqual([])
  })

  it('a hook that blocks mid-run: the check is not run, no verify turn, goal fails with the hook message', async () => {
    const hooks: HooksConfig = { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: guard() }] }] }
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }], [{ text: 'should not be asked' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', hooks })
    // the caller already ran the start-up check (it passed then); the guard now sees a forbidden command
    fs.writeFileSync(path.join(dir, 'guard.js'), fs.readFileSync(path.join(dir, 'guard.js'), 'utf8').replace('/forbidden/', '/ran/'))
    const ev = await drain(s.runGoal({ objective: 'x', criteria: ['a'], checks: ['touch ran'] }, { hooksChecked: true }))
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
    expect(model.calls).toHaveLength(1)
    const res = ofType(ev, 'goal.check').at(-1)!.result!
    expect(res).toMatchObject({ ok: false, blockedBy: 'hook', denied: 'blocked by a PreToolUse hook: no forbidden commands here', hooks: [{ event: 'PreToolUse', outcome: 'blocked', exitCode: 2 }] })
    expect(ofType(ev, 'hook.result')[0]).toMatchObject({ event: 'PreToolUse', outcome: 'blocked', effect: 'blocked_tool', toolCallId: 'goal-check-1-0' })
    const fin = ofType(ev, 'goal.finished')[0].goal
    expect(fin.status).toBe('failed')
    expect(fin.reason).toMatch(/was blocked by a PreToolUse hook: no forbidden commands here\. Change the check or the hook/)
  })

  it('PostToolUse feedback reaches the verify turn without failing the check', async () => {
    const hooks: HooksConfig = { PostToolUse: [{ matcher: 'Bash', hooks: [{ command: audit(true) }] }] }
    const model = new ScriptedMockModel({
      turns: [[{ text: 'done' }], [{ text: 'Checking.', toolCalls: [{ name: 'GoalVerdict', input: { criteria: [{ index: 1, status: 'pass', evidence: 'tests pass' }], summary: 'ok' } }] }, { text: 'verified' }]],
    })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', hooks })
    const ev = await drain(s.runGoal({ objective: 'x', criteria: ['tests pass'], checks: ['true'], maxRounds: 1 }))
    const res = ofType(ev, 'goal.check').at(-1)!.result!
    expect(res).toMatchObject({ ok: true, hookFeedback: 'coverage dropped below 80%' })
    expect(ofType(ev, 'hook.result')[0]).toMatchObject({ event: 'PostToolUse', outcome: 'blocked', effect: 'feedback' })
    expect(JSON.stringify(model.calls[1].prompt)).toContain('PostToolUse hook feedback: coverage dropped below 80%')
    expect(ofType(ev, 'goal.finished')[0].goal.status).toBe('passed')
  })
})
