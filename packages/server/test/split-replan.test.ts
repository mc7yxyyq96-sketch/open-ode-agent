import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createSession, MemorySessionStore, ScriptedMockModel, verifySplitCandidate,
  type MockStep, type SplitRepairContext,
} from '@ode/core'
import { LiveSession } from '../src/live-session'
import { coordinateSplitRepair, type SplitRepairEvent } from '../src/split-coordinate'
import { retryScopes, type RetryChildDeps } from '../src/split-retry-child'

const owners = ['price', 'delivery', 'tax'].map((name, i) => ({
  branch: 'agent/split-' + name, description: name, taskId: 'split:' + i, prompt: name + ' brief', subagent_type: 'build', adaptive: true,
}))
const branches = owners.map(o => o.branch)
const jobs = owners.map(({ description }, i) => ({ owner: i + 1, files: [description + '.mjs'], plan: 'fix ' + description }))
const edit = (file: string, answer: string): MockStep[] => [
  { toolCalls: [{ name: 'Read', input: { file_path: file } }] },
  { toolCalls: [{ name: 'Write', input: { file_path: file, content: 'export default 2\n' } }] },
  { text: answer },
]
let home: string, dir: string
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-replan-')))
  dir = path.join(home, 'checkout')
  fs.mkdirSync(dir)
  for (const job of jobs) fs.writeFileSync(path.join(dir, job.files[0]!), 'export default 1\n')
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

function setup(plan: unknown = { tasks: jobs }, opts: { adaptive?: boolean; denyAt?: number; wrongFile?: string } = {}) {
  const model = new ScriptedMockModel({ turns: [], subagents: [
    { match: '[Split consult]', steps: [{ text: 'Use inclusive boundaries.' }] },
    { match: '[Split coordinate]', steps: [{ text: JSON.stringify(plan) }] },
    ...jobs.map((task, i) => ({ match: task.plan,
      steps: edit(!i && opts.wrongFile || task.files[0]!, `handoff-${i}\nAPI_SECRET=not-for-peers`) })),
  ] }, { chunkDelayMs: 0 })
  const store = new MemorySessionStore()
  const controller = new AbortController()
  const parent = new LiveSession('parent', 'mock', 'lead', 'default', dir)
  parent.session = createSession({ cwd: dir, home, model, store, sessionId: parent.id, skillDirs: [] })
  for (const o of owners) store.create({ id: 'author-' + o.description, parentId: parent.id, parentToolCallId: o.taskId,
    agentRole: 'build', cwd: dir, model: 'mock/' + o.description, createdAt: new Date().toISOString() })
  const children: LiveSession[] = []
  const events: SplitRepairEvent[] = []
  const approvals: string[] = []
  const deps: RetryChildDeps = {
    store, ensureSession: async l => l.session!, getUiLocale: () => 'zh-CN',
    async openSession(body, meta, prepare) {
      // Prior child must be fully disposed before a new writer takes the same checkout.
      expect(children.every(child => !child.listeners.size)).toBe(true)
      const child = new LiveSession('child-' + children.length, 'mock', body.model!, 'default', body.cwd!)
      prepare(child)
      const scope = retryScopes.get(child)!
      child.session = createSession({ cwd: body.cwd!, model, home, store, sessionId: child.id, skillDirs: [], ...scope.options })
      store.updateMeta(child.id, meta)
      children.push(child)
      return { l: child }
    },
    async runTurn(child, text) {
      child.controller = new AbortController()
      for await (const e of child.session!.send(text, { signal: child.controller.signal })) {
        child.emit(e)
        if (e.type === 'permission.request') {
          approvals.push(e.name)
          child.session!.respond(e.requestId, opts.denyAt === approvals.length ? 'deny' : 'approve')
        }
        if (e.type === 'message.done') child.lastAnswer = e.text
        if (e.type === 'done') return e.reason
      }
    },
  }
  const context: SplitRepairContext = {
    kind: 'tests', branch: branches[0]!, branches, relatedBranches: [branches[0]!], candidate: 'base', attempt: 1,
    output: 'price.mjs: expected 2', files: jobs.flatMap(j => j.files), signal: controller.signal,
    worktree: {
      path: dir, root: home, branch: 'agent/split-check-id', base: 'main', baseSha: 'base', createdAt: '',
      id: 'check-id', ahead: 0, behind: 0, dirty: 1, mergedUp: false, missing: false, commits: [],
    },
  }
  const team = owners.map(o => ({ ...o, adaptive: opts.adaptive ?? true }))
  const run = (ctx = context) => coordinateSplitRepair(deps, parent, ctx, team, controller, e => events.push(e))
  return { children, events, approvals, context, run }
}

describe('adaptive test failure replanning', () => {
  it('uses sequential scoped writers and passes only bounded, redacted evidence to subsequent owners', async () => {
    const { run, children, approvals, events } = setup()
    await run()
    expect(children.map(c => c.model)).toEqual(['price', 'delivery', 'tax', 'lead', 'price', 'delivery', 'tax'])
    expect(approvals).toEqual(['Write', 'Write', 'Write'])
    const writer = retryScopes.get(children.at(-1)!)!.options
    const briefing = writer.systemPrompt
    expect(briefing).toContain('handoff-0')
    expect(briefing).toContain('handoff-1')
    expect(briefing).not.toContain('not-for-peers')
    expect(briefing).not.toContain('price brief')
    expect(events.filter(e => e.message?.includes('重新规划'))).toHaveLength(3)
    expect(events.filter(e => e.message?.includes('已移交'))).toHaveLength(2)
    expect(JSON.stringify(events)).not.toContain('not-for-peers')
  })

  it('counts a batch as one repair and retests its combined changes on a new Git checkout', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@localhost')
    git('config', 'commit.gpgsign', 'false')
    fs.writeFileSync(path.join(dir, 'delivery.test.mjs'), [
      "import assert from 'node:assert/strict'",
      "import amount from './price.mjs'",
      "import deadline from './delivery.mjs'",
      'assert.equal(amount + deadline, 4)',
    ].join('\n'))
    git('add', 'delivery.test.mjs')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    for (const [i, branch] of branches.slice(0, 2).entries()) {
      git('checkout', '-qb', branch)
      git('add', jobs[i]!.files[0]!)
      git('commit', '-qm', branch)
      git('checkout', '-q', 'main')
    }
    const { run, approvals } = setup({ tasks: jobs.slice(0, 2) })
    const checkouts: string[] = []
    const codes: Array<number | null> = []
    const result = await verifySplitCandidate(dir, branches.slice(0, 2), {
      repair: run, maxRepairs: 1,
      async run(ctx) {
        await ctx.assertClean()
        checkouts.push(ctx.worktree.path)
        const out = spawnSync(process.execPath, ['--test'], { cwd: ctx.worktree.path, encoding: 'utf8' })
        codes.push(out.status)
        return { exitCode: out.status, output: out.stdout + out.stderr }
      },
    })
    expect(result, result.error).toMatchObject({ status: 'passed', repairs: 1, exitCode: 0 })
    expect(approvals).toEqual(['Write', 'Write'])
    expect(codes).toEqual([1, 0])
    expect(new Set(checkouts).size).toBe(2)
    expect(git('rev-parse', 'HEAD')).toBe(base)
    expect(fs.existsSync(path.join(dir, 'price.mjs'))).toBe(false)
  })

  it.each([
    { tasks: [] },
    { tasks: [...jobs, jobs[0]] },
    { tasks: [jobs[0], { ...jobs[1], owner: 4 }] },
    { tasks: [jobs[0], { ...jobs[1], owner: 1 }] },
    { tasks: [jobs[0], { ...jobs[1], files: ['price.mjs'] }] },
    { tasks: [jobs[0], { ...jobs[1], files: ['delivery.test.mjs'] }] },
    { tasks: [jobs[0], { ...jobs[1], files: ['../outside.mjs'] }] },
    { tasks: [jobs[0], { ...jobs[1], command: 'not allowed' }] },
  ])('rejects the entire invalid assignment before any edit %#', async plan => {
    const { run, children, approvals } = setup(plan)
    await expect(run()).rejects.toThrow('valid owner')
    expect(approvals).toHaveLength(0)
    expect(children).toHaveLength(4)
  })

  it('rejects links in a later task before the first writer starts', async () => {
    const link = path.join(dir, 'tax.mjs')
    fs.unlinkSync(link)
    fs.symlinkSync(path.join(dir, 'price.mjs'), link)
    const { run, children } = setup()
    await expect(run()).rejects.toThrow('valid owner')
    expect(children).toHaveLength(4)
  })

  it('will not accept batch instructions for ordinary Split runs or conflicts', async () => {
    await expect(setup(undefined, { adaptive: false }).run()).rejects.toThrow('valid owner')
    const { context, run } = setup()
    context.kind = 'conflict'
    await expect(run()).rejects.toThrow('valid owner')
  })

  it('denies an edit targeting another author’s file, including during an approved round', async () => {
    const { run, approvals } = setup(undefined, { wrongFile: 'delivery.mjs' })
    await expect(run()).rejects.toThrow('no successful source edit')
    expect(approvals).toHaveLength(0)
    expect(fs.readFileSync(path.join(dir, 'delivery.mjs'), 'utf8')).toBe('export default 1\n')
  })

  it('stops at a denied edit and never hands off the unfinished task', async () => {
    const { run, children, approvals } = setup(undefined, { denyAt: 2 })
    await expect(run()).rejects.toThrow('permission denied')
    expect(approvals).toHaveLength(2)
    expect(children.at(-1)?.model).toBe('delivery')
    expect(fs.readFileSync(path.join(dir, 'tax.mjs'), 'utf8')).toBe('export default 1\n')
  })

  it('keeps single-owner responses compatible', async () => {
    const { run, approvals } = setup({ owner: 1, plan: 'fix price' })
    await run()
    expect(approvals).toEqual(['Write'])
  })
})
