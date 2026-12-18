import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSession, LoopGuard, MemorySessionStore, PlanRun, ScriptedMockModel, type AgentEvent, type MockScript } from '../src'
import { applyWorkflowAction, recordWorkflowReworkFinish, type WorkflowTaskStatus } from '../src/agents/workflow'
import { createToolRunner, type ToolRunnerDeps } from '../src/engine/tool-runner'

async function turn(script: MockScript) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-guard-'))
  try {
    const model = new ScriptedMockModel(script, { chunkDelayMs: 1 })
    const session = createSession({ model, cwd, home: cwd, skillDirs: [], mode: 'auto', store: new MemorySessionStore() })
    const events: AgentEvent[] = []
    for await (const event of session.send('go', { signal: AbortSignal.timeout(4000) })) events.push(event)
    return events
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}

const a = { key: 'first', dependsOn: [], writeScope: ['src'] }
const b = { key: 'second', dependsOn: [], writeScope: ['src/ui'] }
const task = (prompt: string, extra: Record<string, unknown> = {}) => ({ name: 'Task', input: { subagent_type: 'explore', description: 'inspect', prompt, ...extra } })

describe('K1 · scoped parallel Task calls', () => {
  it('admits a conflicting writer after an anonymous Task exits before creating a child', async () => {
    const events = await turn({
      turns: [[{ toolCalls: [task('First', { model: 'unavailable', write_scope: a.writeScope }), task('Second', { write_scope: b.writeScope })] }, { text: 'Done' }]],
      subagents: [{ match: 'Second', steps: [{ text: 'Second ok' }] }],
    })
    const results = events.filter((e) => e.type === 'tool.result' && !e.agent)
    expect(results).toContainEqual(expect.objectContaining({ isError: true, output: expect.stringMatching(/switch models/) }))
    expect(results).toContainEqual(expect.objectContaining({ output: expect.stringContaining('Second ok') }))
    expect(events).toContainEqual(expect.objectContaining({ type: 'done', reason: 'stop' }))
  })

  it('releases scopes and propagates errors if execution throws', async () => {
    const runner = createToolRunner({ ctx: {}, learn: { toolOff: () => false }, registry: { get() { throw Error('offline') } } } as unknown as ToolRunnerDeps)
    const node = { ...a, id: 'root' }
    const run = new PlanRun([node, b, { key: 'child', dependsOn: ['root'] }])
    const invoke = runner.runPlanned({ toolCallId: node.key, toolName: 'Task', input: {} }, node, run)
    await expect(invoke.next()).rejects.toThrow('offline')
    expect(await run.admit(b.key, AbortSignal.timeout(500))).toMatchObject({ aborted: false })
    expect(await run.admit('child', AbortSignal.timeout(500))).toMatchObject({ deps: [{ status: 'failed' }] })
    run.dispose()
  })

  it('settles an interrupted generator even before it reaches admission', async () => {
    const runner = createToolRunner({ ctx: {} } as ToolRunnerDeps)
    const node = { ...a, id: 'blocked', dependsOn: ['input'] }
    const run = new PlanRun([node, { key: 'child', dependsOn: ['blocked'] }])
    const call = runner.runPlanned({ toolCallId: node.key, toolName: 'Task', input: {} }, node, run)
    expect(await call.next()).toMatchObject({ done: false, value: { type: 'subagent.waiting' } })
    await call.return({ output: '', isError: true })
    expect(await run.admit('child', AbortSignal.timeout(500))).toMatchObject({ deps: [{ status: 'interrupted' }] })
    run.dispose()
  })

  it('serializes overlapping scopes while allowing adjacent names and disjoint paths to run', async () => {
    const run = new PlanRun([a, b, { key: 'c', dependsOn: [], writeScope: ['src2', 'docs'] }])
    await run.admit(a.key)
    let started = false
    const second = run.admit(b.key, AbortSignal.timeout(1000)).then((r) => { started = !r.aborted })
    expect(await run.admit('c', AbortSignal.timeout(500))).toMatchObject({ aborted: false })
    expect(started).toBe(false)
    run.settle(undefined, { status: 'done', report: '' }, a.key)
    await second
    expect(started).toBe(true)
    run.dispose()
  })

  it('re-checks pause and releases all blocked admissions on disposal', async () => {
    const run = new PlanRun([a, b, { key: 'other', dependsOn: ['never'] }])
    await run.admit(a.key)
    const second = run.admit(b.key)
    const other = run.admit('other')
    run.pause()
    run.settle(undefined, { report: '', status: 'failed' }, a.key)
    await new Promise((resolve) => setImmediate(resolve))
    run.dispose()
    expect(await second).toEqual({ aborted: true })
    expect(await other).toEqual({ aborted: true })
    expect(await run.admit(a.key)).toEqual({ aborted: true })
  })
})

describe('K3 · repeated delegated work', () => {
  it('stops five identical reports despite generated receipt changes, keeping meaningful differences', () => {
    const guard = new LoopGuard()
    const receipt = (i: number, status = 'done') => '\n\n[worker agent · ' + status + ' · 1 tool call · 0.' + i + 'k tokens · 1.' + i + 's · session id' + i + ']'
    const call = (i: number, tool = 'Task', body = 'No changes', status = 'done') => guard.record(tool, { prompt: 'same' }, body + receipt(i, status)).action
    expect([0, 1, 2, 3, 4].map((i) => call(i))).toEqual(['ok', 'ok', 'warn', 'warn', 'stop'])
    expect(call(5, 'Task', 'changed')).toBe('ok')
    expect(call(6, 'Task', 'changed', 'failed')).toBe('ok')
    expect(call(7, 'Task', 'changed')).toBe('ok')
    expect([0, 1, 2, 3, 4].map((i) => call(i, 'Read'))).toEqual(Array(5).fill('ok'))
  })

  it('recognizes actual Task receipts while retaining their distinct session ids for inspection', async () => {
    const events = await turn({
      turns: [[...Array.from({ length: 6 }, () => ({ toolCalls: [task('Inspect')] })), { text: 'Unexpected' }]],
      subagents: [{ match: 'Inspect', steps: [{ text: 'No changes' }] }],
    })
    const ids = events.flatMap((e) => e.type === 'subagent.done' ? [e.agentId] : [])
    expect(new Set(ids).size).toBe(5)
    expect(events).toContainEqual(expect.objectContaining({ type: 'done', reason: 'loop' }))
  })
})

describe('K4 · approval gates', () => {
  function workflow(status: WorkflowTaskStatus) {
    const store = new MemorySessionStore()
    const now = new Date().toISOString()
    const sessionId = 'review'
    const task = { id: 'task', toolCallId: 'call', agentId: 'child', stage: 'build', role: 'build', description: 'Verify', dependsOn: [], acceptance: ['Tests'], writeScope: [], gate: true, status, summary: 'Tests: met', updatedAt: now }
    store.create({ id: sessionId, cwd: os.tmpdir(), model: 'test', createdAt: now, workflow: { stages: [], tasks: [task], updatedAt: now, paused: false } })
    const approve = () => applyWorkflowAction({ store, sessionId, body: { action: 'approve', taskId: 'task' } })
    return { approve, store, sessionId }
  }

  it.each(['failed', 'interrupted', 'rework', 'pending', 'paused', 'running'] as const)('refuses approval of %s tasks', (status) => {
    expect(workflow(status).approve).toThrow(/completed/)
  })

  it('discards a superseded report and only approves a completed follow-up', () => {
    const { approve, store, sessionId } = workflow('rework')
    recordWorkflowReworkFinish(store, sessionId, 'child', 'failed')
    expect(store.get(sessionId)?.meta.workflow?.tasks[0]?.summary).toBeUndefined()
    expect(approve).toThrow()
    recordWorkflowReworkFinish(store, sessionId, 'child', 'done', 'Tests: not met')
    expect(approve().workflow.tasks[0]).toMatchObject({ status: 'approved', summary: 'Tests: not met' })
  })
})
