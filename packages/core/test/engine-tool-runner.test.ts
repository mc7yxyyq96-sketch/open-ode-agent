// the tool executor (engine/tool-runner.ts) and one model call (engine/model-step.ts) split out of the loop
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/events'
import { HookRunner } from '../src/hooks'
import { PermissionEngine } from '../src/permission/engine'
import { registerSecret, unregisterSecret } from '../src/secrets/redact'
import { CheckpointRecorder, MemoryCheckpointStore } from '../src/session/checkpoints'
import { MemorySessionStore } from '../src/session/store'
import { defineTool, ToolRegistry, type ToolContext } from '../src/tools'
import { createLearning } from '../src/engine/learn'
import type { GoalState } from '../src/engine/goal-run'
import { createToolRunner } from '../src/engine/tool-runner'
import { createModelStep } from '../src/engine/model-step'
import { STREAM_DEFAULTS, RetryBudget } from '../src/resilience'
import type { SessionOptions } from '../src/engine/types'
import { MockLanguageModelV3 } from 'ai/test'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const SECRET = 'zz-unit-test-secret-value-4711'
const echo = defineTool({
  name: 'Echo',
  description: 'echo',
  inputSchema: z.object({ text: z.string() }),
  kind: 'read',
  subject: () => ({ tool: 'Echo', kind: 'read' }),
  execute: async (i) => ({ output: `echo:${i.text}`, isError: false }),
})
const leaky = defineTool({
  name: 'Leaky',
  description: 'prints a secret',
  inputSchema: z.object({}),
  kind: 'read',
  subject: () => ({ tool: 'Leaky', kind: 'read' }),
  execute: async () => ({ output: `key ${SECRET} end`, isError: false }),
})

function make(over: { planOn?: boolean; verifying?: boolean } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'))
  dirs.push(cwd)
  const store = new MemorySessionStore()
  store.create({ id: 's', cwd, model: 'mock', createdAt: new Date().toISOString() })
  const o = { model: 'mock', cwd, home: cwd } as unknown as SessionOptions
  const registry = new ToolRegistry([echo, leaky])
  const permissions = new PermissionEngine({ mode: 'default', cwd })
  const ctx: ToolContext = { cwd, readFiles: new Set(), jobs: undefined as never, sandbox: { policy: { mode: 'full' } } } as unknown as ToolContext
  const goalState: GoalState = { verifying: over.verifying ?? false, verdict: undefined }
  let planSaved = false
  const pending = new Map()
  const runner = createToolRunner({
    o, id: 's', store, registry, permissions, ctx,
    learn: createLearning({ o, id: 's', store, registry }),
    planOn: () => over.planOn ?? false,
    goalState,
    hooks: new HookRunner({}, { cwd, sessionId: 's' }),
    hookEvents: function* () {},
    audit: () => {},
    verdictActor: () => 'system',
    sessionRules: new Set(),
    pending,
    questions: new Map(),
    recorder: new CheckpointRecorder(new MemoryCheckpointStore(), 's'),
    checkpointIndex: () => -1,
    isInterruptedReplay: () => false,
    redactOutput: true,
    agentRoles: [],
    subagents: () => { throw new Error('no sub-agents here') },
    onPlanSaved: () => { planSaved = true },
  })
  return { runner, ctx, store, goalState, pending, planSaved: () => planSaved, cwd }
}

async function drain<T>(g: AsyncGenerator<AgentEvent, T>): Promise<{ events: AgentEvent[]; value: T }> {
  const events: AgentEvent[] = []
  for (;;) {
    const r = await g.next()
    if (r.done) return { events, value: r.value }
    events.push(r.value)
  }
}

describe('engine/tool-runner.ts', () => {
  it('runs an allowed read tool', async () => {
    const { runner } = make()
    const r = await drain(runner.runTool('c1', 'Echo', { text: 'hi' }))
    expect(r.value).toEqual({ output: 'echo:hi', isError: false })
  })

  it('reports unknown tools, bad input, plan / goal tools out of their phase', async () => {
    const { runner } = make()
    expect((await drain(runner.runTool('c', 'Nope', {}))).value).toMatchObject({ isError: true, output: 'Unknown tool: Nope' })
    expect((await drain(runner.runTool('c', 'Echo', { text: 5 }))).value.output).toMatch(/^Invalid input for Echo/)
    expect((await drain(runner.runTool('c', 'PresentPlan', {}))).value.output).toMatch(/only available in plan mode/)
    expect((await drain(runner.runTool('c', 'GoalVerdict', {}))).value.output).toMatch(/only available during a goal/)
  })

  it('records a goal verdict only while verifying', async () => {
    const { runner, goalState } = make({ verifying: true })
    const r = await drain(runner.runTool('c', 'GoalVerdict', { criteria: [{ index: 1, status: 'pass', evidence: 'x' }], summary: 's' }))
    expect(r.value.isError).toBe(false)
    expect(goalState.verdict?.criteria).toHaveLength(1)
  })

  it('does not run anything after the turn was stopped', async () => {
    const { runner, ctx } = make()
    const ac = new AbortController()
    ac.abort()
    ctx.signal = ac.signal
    expect((await drain(runner.runTool('c', 'Echo', { text: 'x' }))).value).toEqual({ output: 'Interrupted by the user.', isError: true })
  })

  it('redacts secrets out of a tool result', async () => {
    const { runner } = make()
    registerSecret(SECRET)
    try {
      const r = await drain(runner.runTool('c', 'Leaky', {}))
      expect(r.value.output).not.toContain(SECRET)
      expect(r.value.output).toContain('[REDACTED]')
    } finally {
      unregisterSecret(SECRET)
    }
  })

  it('saves a plan, tells the session, and reports a plan.saved event', async () => {
    const { runner, store, planSaved } = make({ planOn: true })
    store.append('s', { role: 'user', content: 'plan it' })
    const r = await drain(runner.runTool('c', 'PresentPlan', { title: 'T', plan: '# T\n\n1. one\n2. two' }))
    expect(r.value.isError).toBe(false)
    expect(r.events.map((e) => e.type)).toEqual(['plan.saved'])
    expect(planSaved()).toBe(true)
  })

  it('asking the user ends with "interrupted" when the turn is stopped', async () => {
    const { runner, ctx } = make()
    const ac = new AbortController()
    ctx.signal = ac.signal
    const g = runner.askUser('c', { questions: [{ question: 'Which?', header: 'h', options: [{ label: 'a', description: 'a' }, { label: 'b', description: 'b' }] }] } as never)
    const first = await g.next()
    expect((first.value as AgentEvent).type).toBe('question.request')
    ac.abort()
    const r = await drain(g)
    expect(r.events.map((e) => e.type)).toEqual(['question.result'])
    expect(r.value).toEqual({ output: 'Interrupted by the user before answering.', isError: true })
  })

  it('a read-only call with no stop signal runs without a prompt', async () => {
    const { runner, ctx } = make()
    ctx.signal = undefined
    const r = await drain(runner.runTool('c', 'Echo', { text: 'x' }))
    expect(r.value.isError).toBe(false)
  })
})

describe('engine/model-step.ts', () => {
  const stream = (chunks: unknown[]) => new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(x); c.close() } })
  const base = (model: unknown, extra: { maxRetries?: number } = {}) => {
    const store = new MemorySessionStore()
    store.create({ id: 's', cwd: '/', model: 'mock', createdAt: new Date().toISOString() })
    store.append('s', { role: 'user', content: 'hi' })
    let reported: unknown
    const step = createModelStep({
      o: { model, cwd: '/' } as unknown as SessionOptions, id: 's', store,
      streamCfg: { ...STREAM_DEFAULTS, maxRetries: extra.maxRetries ?? 0, backoffBaseMs: 1, backoffMaxMs: 2 } as never,
      retryBudget: new RetryBudget(10, 60_000),
      systemText: () => 'sys', toolSet: () => ({}), local: false, localCfg: {} as never, vision: false, maxImages: 4, maxPixels: 0, compactImages: false,
      window: () => 100_000, threshold: 0.8, setReported: (r) => { reported = r },
    })
    return { step, reported: () => reported }
  }
  const finish = { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 7, noCache: 7 }, outputTokens: { total: 3, text: 3 } } }

  it('streams text, reports usage and returns what the model said', async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => ({ stream: stream([{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'hello' }, { type: 'text-end', id: 't' }, finish]) as never }),
    })
    const { step, reported } = base(model)
    const r = await drain(step(undefined, undefined))
    expect(r.value?.textOut).toBe('hello')
    expect(r.events.map((e) => e.type)).toEqual(expect.arrayContaining(['message.delta', 'usage', 'message.done']))
    expect(reported()).toMatchObject({ tokens: 7 })
  })

  it('gives up with error + done(error) when the stream fails and retries are off', async () => {
    const model = new MockLanguageModelV3({ doStream: async () => { throw new Error('boom') } })
    const { step } = base(model)
    const r = await drain(step(undefined, undefined))
    expect(r.value).toBeUndefined()
    expect(r.events.map((e) => e.type)).toEqual(['error', 'done'])
  })

  it('ends with done(aborted) when the turn is already stopped', async () => {
    const model = new MockLanguageModelV3({ doStream: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }) } })
    const { step } = base(model)
    const ac = new AbortController()
    ac.abort()
    const r = await drain(step(ac.signal, undefined))
    expect(r.value).toBeUndefined()
    expect(r.events.at(-1)).toEqual({ type: 'done', reason: 'aborted' })
  })
})
