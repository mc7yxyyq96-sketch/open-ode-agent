import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockStep, type Session,
  type SessionOptions, type SplitTaskState, verifySplitCandidate,
} from '../src'
import { runGit } from '../src/git'
import { parseDevelopmentPlan, parseDevelopmentReview } from '../src/engine/development-plan'

const initial = [
  { description: '计算价格', prompt: 'Build a price function.' },
  { description: '处理运费', prompt: 'Build a freight function.' },
]
const call = (name: string, input: Record<string, unknown>): MockStep => ({ toolCalls: [{ name, input }] })
const open = call('PlanDevelopment', { tasks: initial, reserve: ['汇总价格', '重复计算'] })
const join = { description: '汇总价格', prompt: 'Combine both functions.', from: [2, 1] }
const follow = call('ReviewDevelopment', { decision: '两项均已交付，请汇总。', tasks: [join] })
const finish = call('ReviewDevelopment', { decision: '已有完整接口。', tasks: [] })
const write = (name: string) => call('Write', { file_path: name + '.mjs', content: 'export const ' + name + ' = 1\n' })
const read = (name: string) => call('Read', { file_path: name + '.mjs' })
let cwd: string, home: string, head: string
const git = (...args: string[]) => runGit(cwd, args).then(r => r.trim())
beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-development-')))
  cwd = path.join(home, 'repo')
  fs.mkdirSync(cwd)
  await git('init', '-q', '-b', 'main')
  await git('config', 'user.name', 'Test')
  await git('config', 'user.email', 'test@example.invalid')
  await git('commit', '-qm', 'base', '--allow-empty')
  head = await git('rev-parse', 'HEAD')
})
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

function make(second = follow, third = finish, options: Partial<SessionOptions> = {}, first = open) {
  const model = new ScriptedMockModel({
    turns: [[first, { text: '已结束分工。' }], [{ text: '普通回答' }]],
    byPrompt: [
      { match: '"wave":2', steps: [third] },
      { match: '"progress":', steps: [second] },
      { match: '"request":', steps: [{ ...first, reasoning: 'hidden-development-plan' }] },
    ],
    subagents: [
      { match: 'Package the summary.', steps: [read('quote'), write('packageData'), { text: 'packaged' }] },
      { match: join.prompt, steps: [read('price'), read('freight'), write('quote'), { text: 'joined' }] },
      { match: initial[0]!.prompt, steps: [write('price'), { text: 'delivered-price\nTests: failed' }] },
      { match: initial[1]!.prompt, steps: [write('freight'), { text: 'delivered-freight' }] },
    ],
  })
  const store = new MemorySessionStore()
  const session = createSession({ cwd, home, mode: 'auto', skillDirs: [], model, store, ...options })
  return { session, model, store }
}

async function run(s: Session, opts: { refuse?: string; start?: string; observe?(e: AgentEvent): void | Promise<void>; signal?: AbortSignal } = {}) {
  const events: AgentEvent[] = []
  for await (const e of s.send('一起编写报价模块', { team: 'develop', developHead: opts.start, signal: opts.signal })) {
    events.push(e)
    if (e.type === 'permission.request') s.respond(e.requestId, opts.refuse === e.name ? 'deny' : 'approve')
    await opts.observe?.(e)
  }
  const result = events.find(e => e.type === 'tool.result' && e.name === 'Split')
  const output = result?.type === 'tool.result' ? result.output : ''
  const tasks: SplitTaskState[] = output.startsWith('{') ? JSON.parse(output).tasks : []
  return { events, tasks, output }
}

describe('explicit autonomous coding team', () => {
  it('branches from both real outputs, prunes unnecessary work, and stops at a tool-free summary', async () => {
    const { session, model, store } = make()
    store.append(session.id, { role: 'user', content: 'private-previous-conversation' })
    store.append(session.id, { role: 'assistant', content: 'private-previous-reply' })
    const { tasks, events, output } = await run(session)
    expect(tasks.map(t => [t.wave, t.files, t.status]), output).toEqual([[1, 1, 'done'], [1, 1, 'done'], [2, 1, 'done']])
    const [price, freight, quote] = tasks
    expect(price?.retired).toEqual(['重复计算'])
    expect(quote).toMatchObject({ review: 'complete', from: [price!.id, freight!.id], tips: [price!.headSha, freight!.headSha] })
    const upstream = await git('ls-tree', '--name-only', quote!.headSha!)
    expect(upstream.split('\n')).toEqual(['freight.mjs', 'price.mjs', 'quote.mjs'])
    expect(await git('rev-parse', 'HEAD')).toBe(head)
    expect(await git('status', '--porcelain')).toBe('')
    expect(events.filter(e => e.type === 'tool.result' && e.name === 'Read' && !e.isError)).toHaveLength(2)
    expect(events.flatMap(e => e.type === 'step.start' ? [e.step] : [])).toEqual([1, 2, 3, 4])
    expect(JSON.stringify(events)).not.toContain('hidden-development-plan')
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    const privateCalls = model.calls.filter(c => c.tools?.some(t => /Development$/.test(t.name)))
    expect(privateCalls).toHaveLength(3)
    expect(JSON.stringify(privateCalls.map(c => c.prompt))).not.toContain('private-previous')
    expect(JSON.stringify(privateCalls[1]!.prompt)).toContain('delivered-price')
    expect(JSON.stringify(privateCalls[1]!.prompt)).toContain('failed')
    expect(model.calls.at(-1)!.tools ?? []).toEqual([])
    const check = await verifySplitCandidate(cwd, tasks.map(t => t.branch!), {
      expectedBase: head, expectedTips: { [price!.branch!]: head },
      run: async () => { throw new Error('should never run') },
    })
    expect(check.status).toBe('error')
    expect(check.error).toMatch(/changed/)
    expect(check.proof).toBeUndefined()
    for await (const e of session.send('继续聊天')) expect(e.type).not.toBe('subagent.start')
    expect(model.calls.at(-1)!.tools?.some(t => t.name === 'ReviewDevelopment')).toBe(false)
  })

  it('can add a third batch from a second-batch commit but cannot schedule a fourth', async () => {
    const next = call('ReviewDevelopment', { decision: '需要封装。', tasks: [{ description: '封装', prompt: 'Package the summary.', from: [3] }] })
    const { session, model } = make(follow, next)
    const { tasks } = await run(session)
    expect(tasks.map(t => t.wave)).toEqual([1, 1, 2, 3])
    expect(tasks[3]).toMatchObject({ review: 'complete', from: [tasks[2]!.id], baseSha: tasks[2]!.headSha })
    expect((await git('ls-tree', '--name-only', tasks[3]!.headSha!)).split('\n')).toHaveLength(4)
    expect(model.calls.filter(c => c.tools?.[0]?.name === 'ReviewDevelopment')).toHaveLength(2)
  })

  it('can release all optional workers without calling another writer', async () => {
    const { session } = make(finish)
    const { tasks } = await run(session)
    expect(tasks).toHaveLength(2)
    expect(tasks[0]).toMatchObject({ retired: ['汇总价格', '重复计算'], review: 'complete' })
  })

  it('respects the task and model-step budgets and preserves a step for synthesis', async () => {
    const { session, model } = make(follow, finish, { maxSteps: 3, taskLimits: { maxPerTurn: 3, maxRunning: 1 } })
    const { tasks, events } = await run(session)
    expect(tasks).toHaveLength(3)
    expect(model.calls.filter(c => c.tools?.[0]?.name === 'ReviewDevelopment')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(make(follow, finish, { mode: 'plan' }).session.teamError('develop')).toBeTruthy()
    expect(make(follow, finish, { maxSteps: 2 }).session.teamError('develop')).toBeTruthy()
    expect(make(follow, finish, { agents: false }).session.teamError('develop')).toBeTruthy()
  })

  it('rejects a whole invalid batch and preserves the first wave for inspection', async () => {
    const invalid = call('ReviewDevelopment', { decision: '追加任务', tasks: [join, { description: '越界', prompt: 'bad', from: [4] }] })
    const { session } = make(invalid)
    const { tasks, events } = await run(session)
    expect(tasks).toHaveLength(2)
    expect(tasks[0]).toMatchObject({ review: 'blocked', cleaned: true })
    expect(events.filter(e => e.type === 'subagent.start')).toHaveLength(2)
    expect(await git('rev-parse', 'HEAD')).toBe(head)
  })

  it('checks the selected commit before planning and again before launching another batch', async () => {
    const { session, model } = make()
    const rejected = await run(session, { start: 'a'.repeat(40) })
    expect(rejected.events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
    expect(model.calls).toHaveLength(0)
    const { tasks } = await run(make().session, { observe: async e => {
      if (e.type === 'split.task' && e.task.review === 'planning') await git('commit', '-qm', 'user edit', '--allow-empty')
    } })
    expect(tasks).toHaveLength(2)
    expect(tasks[0]?.review).toBe('blocked')
    expect(await git('log', '-1', '--format=%s')).toBe('user edit')
  })

  it('honors denied writes and never reassigns them through a review', async () => {
    const { session, model } = make(follow, finish, { mode: 'default' })
    const { tasks, events } = await run(session, { refuse: 'Write' })
    expect(tasks[0]?.review).toBe('blocked')
    expect(tasks.map(t => t.status)).toEqual(['interrupted', 'interrupted'])
    expect(events.filter(e => e.type === 'subagent.done' && e.status === 'interrupted')).toHaveLength(2)
    expect(tasks.every(t => t.files === 0 && t.cleaned && t.report?.includes('未获授权'))).toBe(true)
    expect(tasks).toHaveLength(2)
    expect(model.calls.some(c => c.tools?.[0]?.name === 'ReviewDevelopment')).toBe(false)
  })

  it('cancels at the planning boundary without admitting another group', async () => {
    const { session } = make()
    const controller = new AbortController()
    const { events } = await run(session, { signal: controller.signal, observe: e => {
      if (e.type === 'split.task' && e.task.review === 'planning') controller.abort()
    } })
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(events.filter(e => e.type === 'subagent.start')).toHaveLength(2)
    expect((await git('worktree', 'list')).split('\n')).toHaveLength(1)
  })

  it('does not accept a model-injected scheduler on an ordinary Split call', async () => {
    const model = new ScriptedMockModel([
      call('Split', { tasks: initial, concurrency: 2, adaptive: true, reserve: ['额外写入'] }),
      { text: 'done' },
    ])
    const session = createSession({ cwd, home, model, mode: 'auto', skillDirs: [] })
    const events: AgentEvent[] = []
    for await (const e of session.send('run a plain split')) events.push(e)
    expect(events.filter(e => e.type === 'subagent.start')).toHaveLength(2)
    expect(events.some(e => e.type === 'split.task' && e.task.wave)).toBe(false)
    expect(model.calls.some(c => c.tools?.some(t => t.name === 'ReviewDevelopment'))).toBe(false)
  })

  it('does not start any writers if the planner returns another tool or the user refuses the team', async () => {
    const wrong = make(follow, finish, {}, call('Write', { file_path: 'stray', content: 'no' }))
    const rejected = await run(wrong.session)
    expect(rejected.events.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
    expect(fs.existsSync(path.join(cwd, 'stray'))).toBe(false)
    const blocked = make(follow, finish, { mode: 'default' })
    const { events } = await run(blocked.session, { refuse: 'Split' })
    expect(events.some(e => e.type === 'permission.request' && e.name === 'Split' && e.preview?.includes('6 tasks'))).toBe(true)
    expect(events.some(e => e.type === 'subagent.start')).toBe(false)
    expect(await git('branch', '--list', 'agent/*')).toBe('')
    expect(await git('rev-parse', 'HEAD')).toBe(head)
  })

  it('rejects extra tools, duplicate briefs, role overrides, secrets and invalid dependencies', () => {
    const plan = (tasks: unknown[]) => parseDevelopmentPlan([{ toolName: 'PlanDevelopment', input: { tasks, reserve: [] } }], 6)
    expect(plan(initial)).toBeDefined()
    expect(plan([initial[0], initial[0]])).toBeUndefined()
    expect(plan([initial[0], { ...initial[1], subagent_type: 'command' }])).toBeUndefined()
    expect(plan([initial[0], { ...initial[1], prompt: 'DEPLOY_TOKEN=mock-fake-secret-value' }])).toBeUndefined()
    const tasks: SplitTaskState[] = initial.map((t, i) => ({
      ...t, id: 'test:' + i, files: i, cleaned: true, status: 'done', branch: 'agent/split-' + i, tests: 'not-reported', headSha: head,
    }))
    for (const from of [[1], [2, 2], [0], [3], ['main']]) {
      const review = { toolName: 'ReviewDevelopment', input: { decision: '跟进', tasks: [{ ...join, from }] } }
      expect(parseDevelopmentReview([review], tasks, 6)).toBeUndefined()
      expect(parseDevelopmentReview([review, review], tasks, 6)).toBeUndefined()
    }
  })
})
