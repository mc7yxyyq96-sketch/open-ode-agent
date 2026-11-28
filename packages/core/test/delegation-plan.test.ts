import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { checkPlan, createSession, findCycle, MemorySessionStore, planBrief, PlanRun, ScriptedMockModel, type AgentEvent, type MockScript, type PlanNode, type Session } from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plan-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plan-home-'))
})

const node = (key: string, id: string | undefined, dependsOn: string[] = []): PlanNode => ({ key, ...(id ? { id } : {}), dependsOn })
const task = (id: string, subagent_type: string, prompt: string, depends_on?: string[], extra: Record<string, unknown> = {}) => ({
  name: 'Task',
  input: { description: `${id} task`, prompt, subagent_type, id, ...(depends_on ? { depends_on } : {}), ...extra },
})

function session(script: MockScript, delay = 2) {
  const model = new ScriptedMockModel(script, { chunkDelayMs: delay })
  const store = new MemorySessionStore()
  const s = createSession({ model, cwd: dir, home, skillDirs: [], mode: 'auto', store })
  return { s, model, store }
}
async function collect(s: Session, text: string, signal?: AbortSignal) {
  const events: AgentEvent[] = []
  for await (const e of s.send(text, signal ? { signal } : undefined)) events.push(e)
  return events
}
const results = (events: AgentEvent[]) => new Map(events.filter((e): e is Extract<AgentEvent, { type: 'tool.result' }> => e.type === 'tool.result' && !e.agent).map((e) => [e.toolCallId, e]))

describe('checkPlan', () => {
  it('accepts a DAG and returns levels', () => {
    const r = checkPlan([node('1', 'a'), node('2', 'b', ['a']), node('3', 'c', ['a']), node('4', 'd', ['b', 'c']), node('5', undefined, ['d'])])
    expect(r.ok).toBe(true)
    if (r.ok) expect([...r.levels.values()]).toEqual([0, 1, 1, 2, 3])
  })
  it('rejects cycles with the path, self-deps, duplicates, unknown and bad ids', () => {
    expect(checkPlan([node('1', 'a', ['c']), node('2', 'b', ['a']), node('3', 'c', ['b'])])).toEqual({ ok: false, error: expect.stringMatching(/cycle: a → c → b → a/) })
    expect(checkPlan([node('1', 'a', ['a'])])).toEqual({ ok: false, error: 'Dependency cycle: a → a.' })
    expect(checkPlan([node('1', 'a'), node('2', 'a')])).toEqual({ ok: false, error: expect.stringMatching(/Duplicate task id "a"/) })
    expect(checkPlan([node('1', 'a'), node('2', 'b', ['zz'])])).toEqual({ ok: false, error: expect.stringMatching(/unknown task "zz".*Known ids: a, b\./) })
    expect(checkPlan([node('1', 'has space')])).toEqual({ ok: false, error: expect.stringMatching(/Invalid task id/) })
    expect(checkPlan([node('1', 'a'), node('2', 'b', ['a', 'a'])])).toEqual({ ok: false, error: expect.stringMatching(/twice/) })
  })
  it('lets a task depend on one that finished earlier, but not on one that failed', () => {
    const prior = new Map([
      ['scan', { status: 'done' as const, report: 'ok' }],
      ['old', { status: 'failed' as const, report: 'Error: x' }],
    ])
    expect(checkPlan([node('1', 'fix', ['scan'])], prior).ok).toBe(true)
    expect(checkPlan([node('1', 'fix', ['old'])], prior)).toEqual({ ok: false, error: expect.stringMatching(/"old", which failed earlier/) })
  })
  it('findCycle returns undefined for a DAG', () => {
    expect(findCycle([node('1', 'a'), node('2', 'b', ['a'])])).toBeUndefined()
  })
})

describe('PlanRun admission', () => {
  it('admits a node only after all deps settle, and unblocks on abort', async () => {
    const run = new PlanRun([node('1', 'a'), node('2', 'b'), node('3', 'c', ['a', 'b'])])
    let admitted = false
    const p = run.admit('3').then((r) => ((admitted = true), r))
    expect(run.pending('3')).toEqual(['a', 'b'])
    run.settle('a', { status: 'done', report: 'A' })
    await new Promise((r) => setTimeout(r, 5))
    expect(admitted).toBe(false)
    run.settle('b', { status: 'failed', report: 'B' })
    expect(await p).toEqual({ aborted: false, deps: [expect.objectContaining({ id: 'a', status: 'done' }), expect.objectContaining({ id: 'b', status: 'failed' })] })
    const ac = new AbortController()
    const run2 = new PlanRun([node('1', 'a'), node('2', 'b', ['a'])])
    const q = run2.admit('2', ac.signal)
    ac.abort()
    expect(await q).toEqual({ aborted: true })
  })
  it('planBrief appends dependency reports and acceptance criteria', () => {
    const b = planBrief('Fix it', [{ id: 'scan', status: 'done', report: 'found 2 bugs', role: 'explore', description: 'scan repo' }], ['tests pass'])
    expect(b).toMatch(/^Fix it\n\n## Results of the tasks this one depends on\n\n### scan \(explore · scan repo\)\nfound 2 bugs/)
    expect(b).toMatch(/## Acceptance criteria\n- tests pass\n\nEnd your report with an "Acceptance" section/)
  })
})

describe('Task delegation plan in a session', () => {
  it('starts dependents only after their deps report done and hands them the reports', async () => {
    const { s, model } = session({
      turns: [[{ toolCalls: [task('fix', 'build', 'apply the fix', ['scan', 'docs']), task('scan', 'explore', 'scan the code'), task('docs', 'research', 'read the docs')] }, { text: 'done' }]],
    })
    const events = await collect(s, 'go')
    const order = events.filter((e) => e.type === 'subagent.start' || e.type === 'subagent.done' || e.type === 'subagent.waiting').map((e: any) => `${e.type.split('.')[1]}:${e.role ?? e.taskId}`)
    expect(order[0]).toBe('waiting:fix')
    expect(order.indexOf('start:build')).toBeGreaterThan(order.indexOf('done:explore'))
    expect(order.indexOf('start:build')).toBeGreaterThan(order.indexOf('done:research'))
    const waiting = events.find((e) => e.type === 'subagent.waiting') as any
    expect(waiting.waitingOn).toEqual(['scan', 'docs'])
    // the builder's brief carries both reports
    const brief = model.calls
      .map((c) => c.prompt)
      .find((p) => String(p[0].content).includes('role: build'))!
      .find((m) => m.role === 'user') as any
    const text = brief.content[0].text as string
    expect(text).toMatch(/^apply the fix\n\n## Results of the tasks this one depends on/)
    expect(text).toMatch(/### scan \(explore · scan task\)\n\(mock\) explore agent report: scan the code/)
    expect(text).toMatch(/### docs \(research · docs task\)/)
    expect([...results(events).values()].every((r) => !r.isError)).toBe(true)
  })

  it('skips everything downstream of a failed task', async () => {
    const { s } = session({
      turns: [[{ toolCalls: [task('a', 'wizard', 'bad role'), task('b', 'explore', 'needs a', ['a']), task('c', 'explore', 'needs b', ['b']), task('d', 'explore', 'free')] }, { text: 'ok' }]],
    })
    const events = await collect(s, 'go')
    const r = [...results(events).values()].map((x) => x.output.split('\n')[0])
    expect(r[0]).toMatch(/Unknown sub-agent role "wizard"/)
    expect(r).toContain('Skipped: "a" failed, so this task did not run. Fix or re-run it first.')
    expect(r).toContain('Skipped: "b" was skipped, so this task did not run. Fix or re-run it first.')
    expect(r.some((x) => x.startsWith('(mock) explore agent report: free'))).toBe(true)
    expect(events.filter((e) => e.type === 'subagent.start')).toHaveLength(1)
  })

  it('rejects a cyclic plan before any task runs', async () => {
    const { s } = session({ turns: [[{ toolCalls: [task('a', 'explore', 'x', ['b']), task('b', 'explore', 'y', ['a'])] }, { text: 'ok' }]] })
    const events = await collect(s, 'go')
    expect(events.some((e) => e.type === 'subagent.start')).toBe(false)
    const r = [...results(events).values()]
    expect(r).toHaveLength(2)
    expect(r.every((x) => x.isError && /^Plan rejected, no task in it ran: Dependency cycle: a → b → a/.test(x.output))).toBe(true)
  })

  it('depends on a task that finished in an earlier turn', async () => {
    const { s, model } = session({
      turns: [[{ toolCalls: [task('scan', 'explore', 'scan first')] }, { text: 'scanned' }], [{ toolCalls: [task('fix', 'build', 'fix after scan', ['scan'])] }, { text: 'fixed' }]],
    })
    await collect(s, 'one')
    const events = await collect(s, 'two')
    expect(events.some((e) => e.type === 'subagent.waiting')).toBe(false)
    const r = [...results(events).values()][0]
    expect(r.isError).toBe(false)
    const build = model.calls.map((c) => c.prompt).find((p) => String(p[0].content).includes('role: build'))!
    expect(JSON.stringify(build)).toContain('### scan (explore · scan task)')
  })

  it('passes acceptance criteria to the child', async () => {
    const { s, model } = session({ turns: [[{ toolCalls: [{ name: 'Task', input: { description: 'check', prompt: 'verify', subagent_type: 'test', acceptance: ['all green', 'no skips'] } }] }, { text: 'ok' }]] })
    await collect(s, 'go')
    const child = model.calls.map((c) => c.prompt).find((p) => String(p[0].content).includes('role: test'))!
    expect(JSON.stringify(child)).toContain('## Acceptance criteria\\n- all green\\n- no skips')
  })

  it('an abort while waiting interrupts the dependents', async () => {
    const { s } = session({ turns: [[{ toolCalls: [task('a', 'explore', 'slow'), task('b', 'explore', 'after', ['a'])] }, { text: 'ok' }]] }, 20)
    const ac = new AbortController()
    const events: AgentEvent[] = []
    for await (const e of s.send('go', { signal: ac.signal })) {
      events.push(e)
      if (e.type === 'subagent.start') ac.abort()
    }
    expect(events.filter((e) => e.type === 'subagent.start')).toHaveLength(1)
    const r = [...results(events).values()]
    expect(r.map((x) => x.output.split('\n')[0])).toContain('Interrupted by the user before the task started.')
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
  })
})
