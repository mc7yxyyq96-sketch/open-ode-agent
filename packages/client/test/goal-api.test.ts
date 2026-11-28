import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState, goalById, goalFailureCount, goalRunning, historyToItems, withPastGoal, type ChatState } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-home-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const verdict = (status: 'pass' | 'fail', evidence: string) => ({ toolCalls: [{ name: 'GoalVerdict', input: { criteria: [{ index: 1, status, evidence }], summary: evidence } }] })
const script = {
  turns: [
    // work: does nothing useful yet
    [{ text: 'Looked at a.txt.' }],
    // verify round 1: the check fails too
    [verdict('fail', 'a.txt still says one'), { text: 'Not yet.' }],
    // repair
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { text: 'Fixed.' }],
    // verify round 2
    [verdict('pass', 'a.txt says two'), { text: 'Met.' }],
  ],
}

async function boot(sc: unknown = script) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: sc as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent[]>((resolve) => {
    const events: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}

describe('Goal mode over the API', () => {
  it('runs work → verify → repair → verify and reports the verdicts', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'plan' })).meta.id
    await expect(c.startGoal(id, { objective: 'x', criteria: [] })).rejects.toThrow(/criterion/)
    await expect(c.startGoal(id, { objective: 'x', criteria: ['a'], maxRounds: 9 })).rejects.toThrow(/1 to 6/)

    const done = until(c, id, 'done')
    const r = await c.startGoal(id, { objective: 'Make a.txt say two', criteria: ['a.txt contains two'], checks: ['grep -q two a.txt'], mode: 'acceptEdits' })
    expect(r).toEqual({ ok: true, mode: 'acceptEdits', rounds: 3 })
    const ev = await done
    expect(ev.filter((e) => e.type === 'done')).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n')
    expect((ev.find((e) => e.type === 'session.updated') as any)?.mode).toBe('acceptEdits')

    let st: ChatState = emptyState()
    for (const e of ev) st = applyEvent(st, e)
    expect(st.goal).toMatchObject({ status: 'passed', objective: 'Make a.txt say two' })
    expect(goalRunning(st.goal)).toBe(false)
    expect(st.goal!.rounds.map((x) => x.passed)).toEqual([false, true])
    expect(goalFailureCount(st.goal!.rounds[0])).toBe(2) // criterion + check
    expect(st.goalChecks).toEqual([expect.objectContaining({ command: 'grep -q two a.txt', state: 'passed' })])
    const kinds = st.items.map((i) => i.kind).filter((k) => k.startsWith('goal') || k === 'user')
    expect(kinds).toEqual(['user', 'goal', 'goal-step', 'goal-verdict', 'goal-step', 'goal-step', 'goal-verdict'])

    // reopened: the same structure from the stored messages + meta.goal
    const d = await c.getSession(id)
    expect(d.meta.goal?.status).toBe('passed')
    const h = historyToItems(d.messages as any, [], d.meta.goal)
    expect(h.items.map((i) => i.kind).filter((k) => k.startsWith('goal') || k === 'user')).toEqual(kinds)
    expect(h.items.find((i) => i.kind === 'goal-step' && i.phase === 'repairing')).toMatchObject({ failures: 2, round: 1 })

  })

  it('answers 400 when a check command is refused by a deny rule, and nothing starts', async () => {
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode/settings.json'), JSON.stringify({ permissions: { deny: ['Bash(touch*)'] } }))
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await expect(c.startGoal(id, { objective: 'x', criteria: ['a'], checks: ['true', 'touch ran'] })).rejects.toThrow(/`touch ran` \(denied by rule Bash\(touch\*\)\) is blocked by your permission deny rules/)
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
    expect((await c.getSession(id)).meta.goal).toBeUndefined()
    // not left busy: an allowed goal starts right after
    const done = until(c, id, 'done')
    expect(await c.startGoal(id, { objective: 'x', criteria: [], checks: ['true'] })).toMatchObject({ ok: true })
    await done
    expect((await c.getSession(id)).meta.goal?.status).toBe('passed')
  })

  it('BL-029e: 400 when a PreToolUse hook blocks a check; allowed checks run their hooks quietly (on the goal card, not the transcript)', async () => {
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'guard.js'),
      `const i = JSON.parse(require('fs').readFileSync(0, 'utf8')); if (/touch/.test(i.tool_input.command)) { process.stderr.write('checks must not write files'); process.exit(2) }`,
    )
    fs.writeFileSync(path.join(dir, '.ode/settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'node guard.js' }] }], PostToolUse: [{ matcher: 'Bash', hooks: [{ command: 'true' }] }] } }))
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await expect(c.startGoal(id, { objective: 'x', criteria: ['a'], checks: ['true', 'touch ran'] })).rejects.toThrow(
      /`touch ran` \(blocked by a PreToolUse hook: checks must not write files\) is blocked by a PreToolUse hook; change the check or the hook/,
    )
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
    expect((await c.getSession(id)).meta.goal).toBeUndefined()
    const done = until(c, id, 'done')
    expect(await c.startGoal(id, { objective: 'x', criteria: [], checks: ['true'] })).toMatchObject({ ok: true })
    const events = await done
    expect(events.filter((e) => e.type === 'hook.result').map((e: any) => `${e.event}:${e.toolCallId}`)).toEqual(['PreToolUse:goal-check-1-0', 'PostToolUse:goal-check-1-0'])
    let st: ChatState = emptyState()
    for (const e of events) st = applyEvent(st, e)
    expect(st.items.some((it) => it.kind === 'hook')).toBe(false)
    expect(st.goal?.rounds[0].checks[0].hooks?.map((h) => h.event)).toEqual(['PreToolUse', 'PostToolUse'])
    expect(st.goal?.status).toBe('passed')
  })

  it('keeps earlier goals of a session: live state, meta.pastGoals and the reopened transcript', async () => {
    const c = await boot({ turns: [[{ text: 'First goal worked.' }], [{ text: 'Second goal worked.' }]] })
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const events: WireEvent[] = []
    for (const objective of ['First goal', 'Second goal']) {
      const done = until(c, id, 'done')
      await c.startGoal(id, { objective, criteria: [], checks: ['true'] })
      events.push(...(await done))
    }
    let st: ChatState = emptyState()
    for (const e of events) st = applyEvent(st, e)
    expect(st.goal?.objective).toBe('Second goal')
    expect(st.pastGoals?.map((g) => [g.objective, g.status])).toEqual([['First goal', 'passed']])
    const cards = st.items.filter((i) => i.kind === 'goal') as Array<{ goalId: string }>
    expect(cards.map((i) => goalById(st, i.goalId)?.objective)).toEqual(['First goal', 'Second goal'])

    const d = await c.getSession(id)
    expect(d.meta.pastGoals?.map((g) => g.objective)).toEqual(['First goal'])
    // the list stays light: no goal history in it, only the latest goal (the sidebar chip)
    const row = (await c.listSessions()).find((x) => x.id === id)!
    expect(row.goal?.objective).toBe('Second goal')
    expect('pastGoals' in row).toBe(false)

    const h = historyToItems(d.messages as any, [], d.meta.goal, d.meta.pastGoals)
    // each goal's checks-only verdict closes its own part of the transcript
    expect(h.items.map((i) => i.kind).filter((k) => k.startsWith('goal') || k === 'user')).toEqual(['user', 'goal', 'goal-verdict', 'user', 'goal', 'goal-verdict'])
    const hc = h.items.filter((i) => i.kind === 'goal') as Array<{ goalId: string }>
    expect(hc.map((i) => i.goalId)).toEqual([d.meta.pastGoals![0].id, d.meta.goal!.id])
  })

  it('withPastGoal: oldest first, no duplicates, capped', () => {
    const g = (id: string) => ({ id, objective: id }) as any
    expect(withPastGoal([g('a'), g('b')], g('a')).map((x) => x.id)).toEqual(['b', 'a'])
    expect(withPastGoal([g('a'), g('b')], g('c'), 2).map((x) => x.id)).toEqual(['b', 'c'])
  })
})
