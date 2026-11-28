import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  checkOutcome,
  concreteFailures,
  createSession,
  deniedCheck,
  goalDenialMessage,
  judgeRound,
  MemorySessionStore,
  newGoalRecord,
  nextStep,
  normalizeGoal,
  PermissionEngine,
  ScriptedMockModel,
  verifyMessage,
  type AgentEvent,
} from '../src'

// 2026-10-29 decision: goal check commands keep no approval prompt, but permission deny rules apply to them.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-goal-deny-'))
})
async function drain(gen: AsyncGenerator<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of gen) out.push(e)
  return out
}
const ofType = <T extends AgentEvent['type']>(ev: AgentEvent[], t: T) => ev.filter((e) => e.type === t) as Extract<AgentEvent, { type: T }>[]
const bash = (command: string) => ({ tool: 'Bash', kind: 'exec' as const, command })

describe('PermissionEngine.denyReason', () => {
  it('applies only deny rules: per sub-command, whole-tool rules, never the mode or ask rules', () => {
    const e = new PermissionEngine({ cwd: dir, mode: 'default', rules: { deny: ['Bash(rm *)', 'Bash(git push*)'], ask: ['Bash(pnpm*)'] } })
    expect(e.denyReason(bash('pnpm test'))).toBeUndefined() // ask rule and default mode don't matter
    expect(e.denyReason(bash('sudo true'))).toBeUndefined() // safety checks are for prompts, not deny
    expect(e.denyReason(bash('rm -f out.txt'))).toBe('denied by rule Bash(rm *)')
    expect(e.denyReason(bash('pnpm build && git push origin main'))).toBe('denied by rule Bash(git push*)')
    expect(e.denyReason(bash('echo $(rm x)'))).toBe('denied by rule Bash(rm *)')
    const all = new PermissionEngine({ cwd: dir, rules: { deny: ['Bash'] } })
    expect(all.denyReason(bash('true'))).toBe('denied by rule Bash')
    expect(new PermissionEngine({ cwd: dir, rules: { deny: ['Read(.env*)'] } }).denyReason(bash('true'))).toBeUndefined()
  })

  it('refuses a command it cannot parse when a command-pattern deny rule could apply', () => {
    const unparsable = 'echo "unterminated'
    expect(new PermissionEngine({ cwd: dir, rules: { deny: ['Bash(rm *)'] } }).denyReason(bash(unparsable))).toMatch(/could not be parsed to check deny rule Bash\(rm \*\)/)
    expect(new PermissionEngine({ cwd: dir, rules: {} }).denyReason(bash(unparsable))).toBeUndefined()
  })
})

describe('denied checks in a round', () => {
  it('is reported as blocked, not repaired, and ends the goal as failed', () => {
    const g = newGoalRecord(normalizeGoal({ objective: 'x', criteria: ['a'], checks: ['rm -f x'], maxRounds: 3 }), 'acceptEdits')
    const d = deniedCheck('rm -f x', 'denied by rule Bash(rm *)')
    expect(d).toMatchObject({ ok: false, exitCode: null, durationMs: 0, denied: 'denied by rule Bash(rm *)' })
    expect(checkOutcome(d)).toBe('blocked (denied by rule Bash(rm *))')
    const r = judgeRound(g, 1, { criteria: [{ index: 1, status: 'pass', evidence: 'ok' }], summary: '' }, [d])
    expect(r.passed).toBe(false)
    expect(concreteFailures(g, r)).toEqual([])
    const n = nextStep(g, r)
    expect(n).toMatchObject({ done: true, status: 'failed' })
    expect((n as any).reason).toMatch(/blocked by your permission rules \(denied by rule Bash\(rm \*\)\)/)
    expect(verifyMessage(g, 1, [d]).context).toContain('`rm -f x` → blocked (denied by rule Bash(rm *))')
    expect(goalDenialMessage([{ command: 'rm -f x', reason: 'denied by rule Bash(rm *)' }])).toMatch(/^check command `rm -f x` \(denied by rule Bash\(rm \*\)\) is blocked/)
  })
})

describe('session goal checks and deny rules', () => {
  it('lists refused checks and runGoal refuses to start (no model call, nothing run)', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }]] })
    const store = new MemorySessionStore()
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', store, rules: { deny: ['Bash(touch*)'] } })
    expect(s.goalCheckDenials(['true', 'touch ran'])).toEqual([{ command: 'touch ran', reason: 'denied by rule Bash(touch*)' }])
    await expect(drain(s.runGoal({ objective: 'x', criteria: ['a'], checks: ['true', 'touch ran'] }))).rejects.toThrow(/`touch ran` \(denied by rule Bash\(touch\*\)\) is blocked/)
    expect(model.calls).toHaveLength(0)
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
    expect(store.get(s.id)?.meta.goal).toBeUndefined()
  })

  it('allowed checks still run without any permission prompt in default mode', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'default', rules: { deny: ['Bash(rm *)'] } })
    const ev = await drain(s.runGoal({ objective: 'x', criteria: [], checks: ['touch ok && test -f ok'] }, { mode: 'default' }))
    expect(ofType(ev, 'permission.request' as any)).toHaveLength(0)
    expect(ofType(ev, 'goal.finished')[0].goal.status).toBe('passed')
  })

  it('re-checks every round: a check refused mid-run is not run, gets no verify turn, and ends the goal', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'done' }], [{ text: 'should not be asked' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    const ev: AgentEvent[] = []
    for await (const e of s.runGoal({ objective: 'x', criteria: ['a'], checks: ['touch ran'] })) {
      ev.push(e)
      // the rules tighten after the goal started (stand-in for a settings change during the run)
      if (e.type === 'goal.started') s.permissions.denyReason = () => 'denied by rule Bash(touch*)'
    }
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
    expect(model.calls).toHaveLength(1) // the work turn only
    const checks = ofType(ev, 'goal.check')
    expect(checks.map((c) => c.state)).toEqual(['running', 'failed'])
    expect(checks[1].result?.denied).toBe('denied by rule Bash(touch*)')
    const fin = ofType(ev, 'goal.finished')[0].goal
    expect(fin.status).toBe('failed')
    expect(fin.reason).toMatch(/blocked by your permission rules/)
    expect(ofType(ev, 'goal.phase').map((p) => p.phase)).toEqual(['verifying'])
    expect(ev.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })
})
