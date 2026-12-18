import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createSession, defineTool, MemorySessionStore, ScriptedMockModel, splitInput, type AgentEvent, type Session } from '../src'
import { runGit } from '../src/git'
import { verifySplitCandidate } from '../src/engine/split-verification'
import { runSplit, splitChangesFromGit, capSplitDiff } from '../src/engine/split'
import { SPLIT_DIFF_MAX_CHARS, rerunSplitChild, rerunSplitChildToEnd, checkSplitRerun, isSplitBranch, mergeSplitBranch, discardSplitBranch } from '../src'

let dir: string
let home: string
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-split-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-split-home-'))
  await runGit(dir, ['init', '-q'])
  await runGit(dir, ['config', 'user.name', 'Split test'])
  await runGit(dir, ['config', 'user.email', 'split@example.invalid'])
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n')
  await runGit(dir, ['add', '.'])
  await runGit(dir, ['commit', '-qm', 'base'])
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }) })

/** Upper bound for the peak barrier; tests that use it get HOLD_TEST_MS. */
const HOLD_MAX_MS = 45_000
const HOLD_TEST_MS = 120_000
const tasks = ['alpha', 'beta', 'gamma'].map((n) => ({ description: n, prompt: `Implement ${n}`, subagent_type: 'build' }))
function setup(concurrency = 3, extra: Partial<Parameters<typeof createSession>[0]> = {}, waitMs = 160, holdForPeak = 0) {
  const cwds: string[] = []
  let active = 0
  let peak = 0
  let arrived = 0
  let releaseHold: (() => void) | undefined
  const held = holdForPeak > 0 ? new Promise<void>((resolve) => { releaseHold = resolve }) : null
  const write = defineTool({
    name: 'MockWrite', description: 'Test-only delayed write', kind: 'edit', inputSchema: z.object({ file: z.string() }),
    subject: (input, ctx) => ({ tool: 'MockWrite', kind: 'edit', paths: [path.join(ctx.cwd, input.file)] }),
    async execute(input, ctx) {
      cwds.push(ctx.cwd)
      active++; peak = Math.max(peak, active)
      arrived++
      if (holdForPeak > 0 && arrived >= holdForPeak) releaseHold?.()
      try {
        // Hold started writers until `holdForPeak` have entered (or HOLD_MAX_MS). Under
        // load, git worktree setup + child session start of later children can exceed
        // waitMs — and on a memory-tight box during the full suite even the old 8s cap
        // (flake: peak 2 ≠ 3). A sibling that fails never arrives;
        // the status assertions run before the peak check so that shows as its error.
        if (held) await Promise.race([held, delay(HOLD_MAX_MS, undefined, { signal: ctx.signal })])
        await delay(waitMs, undefined, { signal: ctx.signal }); fs.writeFileSync(path.join(ctx.cwd, input.file), 'new content\n')
      }
      finally { active-- }
      return { output: 'wrote file' }
    },
  })
  const model = new ScriptedMockModel({
    turns: [[{ toolCalls: [{ name: 'Split', input: { tasks, concurrency } }] }, { text: 'Parent reviewed branches.' }]],
    subagents: tasks.map((task) => ({ match: task.prompt, steps: [
      { toolCalls: [{ name: 'MockWrite', input: { file: `${task.description}.txt` } }] },
      { text: `Implemented ${task.description}. Test command: mock assertion\nTests: passed` },
    ] })),
  })
  const store = new MemorySessionStore()
  const session = createSession({ model, store, cwd: dir, home, skillDirs: [], mode: 'auto', tools: [write],
    agents: [{ name: 'build', description: 'writer', prompt: 'Build the task', tools: ['MockWrite'], source: 'builtin' }], ...extra })
  return { session, cwds, store, peak: () => peak, model }
}
async function collect(session: Session, signal?: AbortSignal, onEvent?: (e: AgentEvent) => void) {
  const events: AgentEvent[] = []
  const t = performance.now()
  for await (const e of session.send('Implement three independent tasks', { signal })) { events.push(e); onEvent?.(e) }
  const result = events.find((e) => e.type === 'tool.result' && e.name === 'Split') as Extract<AgentEvent, { type: 'tool.result' }>
  return { events, result, ms: performance.now() - t }
}

describe('Split isolated Task core', () => {
  it('plans 3 tasks in independent worktrees, snapshots branches, returns stats and cleans folders', async () => {
    const { session, cwds, store, peak } = setup(3, {}, 160, 3)
    const { events, result } = await collect(session)
    expect(result.isError).toBe(false)
    const reports = JSON.parse(result.output).tasks
    expect(reports).toHaveLength(3)
    expect(reports.map((t: any) => [t.status, t.error ?? ''])).toEqual(reports.map(() => ['done', '']))
    expect(new Set(cwds).size).toBe(3)
    expect(peak()).toBe(3)
    expect(reports.every((t: any) => t.status === 'done' && t.cleaned && t.files === 1 && t.additions === 1 && t.tests === 'passed')).toBe(true)
    expect(new Set(reports.map((t: any) => t.branch)).size).toBe(3)
    for (const task of reports) {
      expect(task.changes).toEqual([{ path: `${task.description}.txt`, status: 'added', additions: 1, deletions: 0 }])
      expect(task.diff).toContain(`+++ b/${task.description}.txt`)
      expect(task.diff).toContain('+new content')
      expect(fs.existsSync(task.path)).toBe(false)
      expect(await runGit(dir, ['show', `${task.branch}:${task.description}.txt`])).toBe('new content\n')
      expect(fs.existsSync(path.join(dir, `${task.description}.txt`))).toBe(false)
    }
    expect((await runGit(dir, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1)
    const starts = events.filter((e) => e.type === 'subagent.start')
    expect(starts).toHaveLength(3)
    for (const start of starts) if (start.type === 'subagent.start') expect(store.get(start.agentId)?.meta.cwd).toBe(reports.find((r: any) => r.id === start.toolCallId).path)
  })

  it('is faster in parallel than serial on identical scripted mock work', async () => {
    const serial = setup(1, {}, 350)
    const before = await collect(serial.session)
    const parallel = setup(3, {}, 350, 3)
    const after = await collect(parallel.session)
    const statuses = (r: typeof before) => JSON.parse(r.result.output).tasks.map((t: any) => [t.status, t.error ?? ''])
    expect(statuses(before)).toEqual([['done', ''], ['done', ''], ['done', '']])
    expect(statuses(after)).toEqual([['done', ''], ['done', ''], ['done', '']])
    expect(serial.peak()).toBe(1)
    expect(parallel.peak()).toBe(3)
    expect(after.ms).toBeLessThan(before.ms * .8)
    if (process.env.BL310_SCREENSHOTS) fs.writeFileSync(process.env.BL310_SCREENSHOTS, JSON.stringify({ serial: before, parallel: after }))
    console.log(`mock 3 tasks: serial ${Math.round(before.ms)} ms; parallel ${Math.round(after.ms)} ms; ${(before.ms / after.ms).toFixed(2)}x`)
  }, HOLD_TEST_MS)

  it('honours the shared writer limit even when Split requests 3 slots', async () => {
    const { session, peak } = setup(3, { taskLimits: { maxWriters: 1 } })
    expect((await collect(session)).result.isError).toBe(false)
    expect(peak()).toBe(1)
  })

  it('propagates abort to running children and skips queued children without leaking worktrees', async () => {
    const controller = new AbortController()
    const { session, cwds } = setup(1, {}, 1000)
    const { events } = await collect(session, controller.signal, (e) => { if (e.type === 'tool.call' && e.name === 'MockWrite') controller.abort() })
    const states = events.filter((e) => e.type === 'split.task').map((e) => e.type === 'split.task' ? e.task : undefined)
    expect(states.filter((s) => s?.status === 'interrupted').length).toBeGreaterThanOrEqual(3)
    expect(cwds.length).toBeLessThanOrEqual(1)
    expect((await runGit(dir, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1)
  })

  it('rejects an invalid role before making worktrees', async () => {
    const { session } = setup(3, { agents: [{ name: 'test', description: 'tester', prompt: 'test', tools: ['MockWrite'], source: 'builtin' }] })
    expect((await collect(session)).result).toMatchObject({ isError: true, output: expect.stringContaining('Task roles') })
    expect((await runGit(dir, ['branch'])).trim().split('\n')).toHaveLength(1)
  })

  it('reports an individually stopped writer as interrupted, preserving the other branches', async () => {
    const { session, store } = setup(2, {}, 250)
    let stopped = ''
    const { result, events } = await collect(session, undefined, (event) => {
      if (!stopped && event.type === 'tool.call' && event.name === 'MockWrite' && event.agent) {
        stopped = event.agent.id
        void session.childAgents.stop(stopped)
      }
    })
    const child = store.get(stopped)?.meta
    expect(child?.agentRun?.status).toBe('interrupted')
    const states = JSON.parse(result.output).tasks
    expect(states.find((row: { id: string }) => row.id === child?.parentToolCallId)).toMatchObject({
      status: 'interrupted', cleaned: true, tests: 'not-reported',
    })
    expect(states.filter((row: { status: string }) => row.status === 'done')).toHaveLength(2)
    const saved = store.get(session.id)?.messages.find(message => message.role === 'tool')
    expect(JSON.stringify(saved)).toContain(JSON.stringify(result.output).slice(1, -1))
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('rejects a batch exceeding the turn cap before running any child', async () => {
    const { session, cwds } = setup(3, { taskLimits: { maxPerTurn: 2 } })
    expect((await collect(session)).result).toMatchObject({ isError: true, output: expect.stringContaining('remaining Task') })
    expect(cwds).toEqual([])
  })

  it('does not carry parent uncommitted files into children or snapshot the parent', async () => {
    fs.writeFileSync(path.join(dir, 'parent-only.txt'), 'dirty parent')
    const { session } = setup()
    const { result } = await collect(session)
    for (const task of JSON.parse(result.output).tasks) expect(await runGit(dir, ['ls-tree', '--name-only', task.branch])).not.toContain('parent-only')
    expect(fs.readFileSync(path.join(dir, 'parent-only.txt'), 'utf8')).toBe('dirty parent')
    expect(await runGit(dir, ['status', '--porcelain'])).toContain('?? parent-only.txt')
  })

  it('retains the dirty worktree and reports recovery when a commit hook rejects the snapshot', async () => {
    fs.writeFileSync(path.join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const { session } = setup()
    const { result } = await collect(session)
    expect(result.isError).toBe(true)
    for (const task of JSON.parse(result.output).tasks) {
      expect(task).toMatchObject({ status: 'failed', cleaned: false, error: expect.stringContaining('Recovery worktree retained') })
      expect(fs.existsSync(path.join(task.path, `${task.description}.txt`))).toBe(true)
    }
  })

  it('preserves completed siblings and reports one failed child', async () => {
    const events: AgentEvent[] = []
    const gen = runSplit('s', { tasks: tasks.slice(0, 2), concurrency: 2 }, dir, undefined, async function* (_id, task) {
      yield { type: 'message.done', text: 'report' }
      return { output: 'Tests: failed', isError: task.description === 'beta' }
    })
    let result
    for (;;) { const next = await gen.next(); if (next.done) { result = next.value; break }; events.push(next.value) }
    expect(result!.isError).toBe(true)
    expect(JSON.parse(result!.output).tasks.map((t: any) => [t.status, t.tests, t.cleaned])).toEqual([['done', 'failed', true], ['failed', 'failed', true]])
  })

  it('does not bypass the parent read-only permission mode', async () => {
    const { session, cwds } = setup(3, { mode: 'plan' })
    const { result } = await collect(session)
    expect(result.isError).toBe(true)
    expect(cwds).toEqual([])
    expect((await runGit(dir, ['branch'])).trim().split('\n')).toHaveLength(1)
  })

  it('reports a non-git workspace as a tool error instead of crashing the parent', async () => {
    fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true })
    const { session, cwds } = setup()
    const { result, events } = await collect(session)
    expect(result).toMatchObject({ isError: true, output: expect.stringContaining('Split failed:') })
    expect(cwds).toEqual([])
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('validates planner size and concurrency bounds', () => {
    expect(splitInput.safeParse({ tasks: tasks.slice(0, 1) }).success).toBe(false)
    expect(splitInput.safeParse({ tasks, concurrency: 4 }).success).toBe(false)
    expect(splitInput.safeParse({ tasks: [...tasks, ...tasks, tasks[0]] }).success).toBe(false)
  })
})


describe('split change helpers', () => {
  it('parses numstat + name-status into capped file changes (biggest first)', () => {
    const num = ['3\t1\tb.txt', '10\t0\ta.txt', '-\t-\tbin.dat', ''].join('\n')
    const names = ['M\tb.txt', 'A\ta.txt', 'A\tbin.dat', ''].join('\n')
    expect(splitChangesFromGit(num, names)).toEqual([
      { path: 'a.txt', status: 'added', additions: 10, deletions: 0 },
      { path: 'b.txt', status: 'modified', additions: 3, deletions: 1 },
      { path: 'bin.dat', status: 'added', binary: true },
    ])
  })
  it('caps a long unified diff with a truncation note', () => {
    const big = 'x'.repeat(SPLIT_DIFF_MAX_CHARS + 40)
    const capped = capSplitDiff(big)!
    expect(capped.startsWith('x'.repeat(SPLIT_DIFF_MAX_CHARS))).toBe(true)
    expect(capped).toContain('40 more bytes truncated')
    expect(capSplitDiff('  \n')).toBeUndefined()
  })
})

async function verifyFile(branch: string, file: string, content: string, message?: string) {
  const result = await verifySplitCandidate(dir, [branch], {
    message,
    run: async ({ worktree }) => ({ exitCode: fs.readFileSync(path.join(worktree.path, file), 'utf8') === content ? 0 : 1, output: file }),
  })
  expect(result.status).toBe('passed')
  expect(result.proof).toBeDefined()
  return result.proof!
}

describe('Split merge / discard / ordered merge', () => {
  async function makeSplitBranch(name: string, file: string, content: string) {
    const branch = `agent/split-${name}`
    await runGit(dir, ['checkout', '-q', '-b', branch])
    fs.writeFileSync(path.join(dir, file), content)
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', `Split: ${name}`])
    await runGit(dir, ['checkout', '-q', '-'])
    return branch
  }

  it('merges one retained branch with --no-ff and discards another', async () => {
    const { mergeSplitBranch, discardSplitBranch, isSplitBranch } = await import('../src/engine/split-merge')
    expect(isSplitBranch('agent/split-a')).toBe(true)
    expect(isSplitBranch('main')).toBe(false)
    const a = await makeSplitBranch('a', 'a.txt', 'A\n')
    const b = await makeSplitBranch('b', 'b.txt', 'B\n')
    await expect(mergeSplitBranch(dir, a)).rejects.toMatchObject({ code: 'verification-required' })
    const proof = await verifyFile(a, 'a.txt', 'A\n', 'Merge split a')
    const m = await mergeSplitBranch(dir, a, { proof })
    expect(m.into).toMatch(/master|main/)
    expect(m.commits).toBeGreaterThanOrEqual(1)
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('A\n')
    expect(await runGit(dir, ['log', '-1', '--format=%s'])).toContain('Merge split a')
    await discardSplitBranch(dir, b)
    await expect(runGit(dir, ['rev-parse', '--verify', `${b}^{commit}`])).rejects.toThrow()
    expect(fs.existsSync(path.join(dir, 'b.txt'))).toBe(false)
  })

  it('refuses conflicting merges with file list + help, then ordered merge stops cleanly', async () => {
    const { mergeSplitBranch, splitConflictHelp } = await import('../src/engine/split-merge')
    // conflict: both edit base.txt
    const left = await makeSplitBranch('left', 'base.txt', 'LEFT\n')
    const right = await makeSplitBranch('right', 'base.txt', 'RIGHT\n')
    const proof = await verifyFile(left, 'base.txt', 'LEFT\n')
    await expect(mergeSplitBranch(dir, left, { proof })).resolves.toMatchObject({ branch: left })
    const conflict = await verifySplitCandidate(dir, [right], { run: async () => { throw new Error('unresolved') } })
    expect(conflict.status).toBe('conflict')
    expect(conflict.files).toContain('base.txt')
    expect(conflict.diff).toContain('<<<<<<<')
    expect(conflict.proof).toBeUndefined()
    await expect(mergeSplitBranch(dir, right)).rejects.toMatchObject({ code: 'verification-required' })
    const help = splitConflictHelp(right, 'main', ['base.txt'])
    expect(help.steps.some((s) => s.includes('git branch -D'))).toBe(true)
  })

  it('ordered verification keeps all changes off the target if a later branch conflicts', async () => {
    const { mergeSplitOrdered, discardSplitBranch } = await import('../src/engine/split-merge')
    // reset to clean base
    await runGit(dir, ['checkout', '-q', (await runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()])
    await runGit(dir, ['reset', '--hard', (await runGit(dir, ['rev-list', '--max-parents=0', 'HEAD'])).trim()])
    fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'base'] ).catch(() => {})

    const one = await makeSplitBranch('one', 'one.txt', '1\n')
    const two = await makeSplitBranch('two', 'clash.txt', 'TWO\n')
    // third conflicts with two on clash.txt
    const three = await (async () => {
      const branch = 'agent/split-three'
      await runGit(dir, ['checkout', '-q', '-b', branch])
      fs.writeFileSync(path.join(dir, 'clash.txt'), 'THREE\n')
      await runGit(dir, ['add', '.'])
      await runGit(dir, ['commit', '-qm', 'Split: three'])
      await runGit(dir, ['checkout', '-q', '-'])
      return branch
    })()

    // two and three both add clash.txt from same base → second merge conflicts
    const original = await runGit(dir, ['rev-parse', 'HEAD'])
    const r = await verifySplitCandidate(dir, [one, two, three], { run: async () => { throw new Error('unresolved') } })
    expect(r.status).toBe('conflict')
    expect(r.branch).toBe(three)
    expect(r.files).toContain('clash.txt')
    expect(r.proof).toBeUndefined()
    await expect(mergeSplitOrdered(dir, [one, two, three])).rejects.toMatchObject({ code: 'verification-required' })
    expect(await runGit(dir, ['rev-parse', 'HEAD'])).toBe(original)
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'one.txt'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'clash.txt'))).toBe(false)
    expect((await runGit(dir, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1)
    await discardSplitBranch(dir, three)
  })
})

describe('re-run one Split child', () => {
  it('records an exception as a terminal Task event and preserves the partial diff for recovery', async () => {
    const events: AgentEvent[] = []
    const result = await rerunSplitChildToEnd(dir, { prompt: 'write and fail' }, async function* (_id, _task, wt) {
      fs.writeFileSync(path.join(wt.path, 'partial.txt'), 'draft\n')
      throw new Error('writer disconnected')
    }, { onEvent: e => events.push(e) })
    expect(result.task).toMatchObject({ status: 'failed', cleaned: true, tests: 'not-reported', error: 'writer disconnected' })
    expect(result.task.diff).toContain('+draft')
    expect(events.find(e => e.type === 'tool.result')).toMatchObject({ name: 'Task', isError: true, output: 'writer disconnected' })
    expect(events.at(-1)).toMatchObject({ type: 'split.task', task: { status: 'failed', branch: result.task.branch } })
    expect(await runGit(dir, ['show', result.task.branch + ':partial.txt'])).toBe('draft\n')
  })

  it('keeps only the final test verdict and never labels an interrupted or failed run as passing', async () => {
    for (const [output, isError, stopped, tests] of [
      ['Tests: passed\nTests: failed', false, false, 'failed'],
      ['Tests: passed\nThe final command timed out.', false, false, 'not-reported'],
      ['Tests: passed', true, false, 'not-reported'],
      ['Tests: passed', false, true, 'not-reported'],
    ] as const) {
      const controller = new AbortController()
      const result = await rerunSplitChildToEnd(dir, { prompt: 'verify' }, async function* () {
        if (stopped) controller.abort()
        return { output, isError }
      }, { signal: controller.signal })
      expect(result.task).toMatchObject({ status: stopped ? 'interrupted' : isError ? 'failed' : 'done', tests, cleaned: true })
    }
  })

  it('closes a retry stream before starting the writer and waits for worktree cleanup', async () => {
    let started = false
    const run = rerunSplitChild(dir, { prompt: 'cancel me' }, async function* () {
      started = true
      return { output: 'Tests: not-run', isError: false }
    })
    for await (const e of run) {
      if (e.type === 'split.task' && e.task.status === 'running') break
    }
    expect(started).toBe(false)
    expect((await runGit(dir, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1)
  })

  it('does not snapshot or remove a checkout that moved to a different branch', async () => {
    const result = await rerunSplitChildToEnd(dir, { prompt: 'preserve me' }, async function* (_id, _task, wt) {
      await runGit(wt.path, ['checkout', '-qb', 'unexpected-branch'])
      fs.writeFileSync(path.join(wt.path, 'rescue.txt'), 'uncommitted\n')
      return { output: 'Tests: passed', isError: false }
    })
    expect(result.task).toMatchObject({ status: 'failed', cleaned: false, tests: 'not-reported', error: expect.stringContaining('Recovery worktree retained') })
    expect(await runGit(result.task.path!, ['status', '--porcelain'])).toContain('?? rescue.txt')
    expect(await runGit(dir, ['rev-parse', 'unexpected-branch'])).toBe(await runGit(dir, ['rev-parse', 'HEAD']))
  })

  it('drains an in-flight writer if the retry observer disconnects', async () => {
    let branch = ''
    let aborted = false
    await expect(rerunSplitChildToEnd(dir, { prompt: 'write while observed' }, async function* (_id, _task, wt, signal) {
      branch = wt.branch
      fs.writeFileSync(path.join(wt.path, 'rescue.txt'), 'saved on stop\n')
      yield { type: 'message.done', text: 'waiting' }
      if (!signal!.aborted) await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true }))
      aborted = signal!.aborted
      return { output: 'partial', isError: true }
    }, {
      onEvent: e => { if (e.type === 'message.done') throw new Error('observer closed') },
    })).rejects.toThrow('observer closed')
    expect(aborted).toBe(true)
    expect(await runGit(dir, ['show', branch + ':rescue.txt'])).toBe('saved on stop\n')
    expect((await runGit(dir, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1)
  })

  it('uses actual filenames for rename pairs and preserves meaningful spaces in the patch', async () => {
    const next = '正 文.txt'
    const result = await rerunSplitChildToEnd(dir, { prompt: 'rename' }, async function* (_id, _task, wt) {
      fs.renameSync(path.join(wt.path, 'base.txt'), path.join(wt.path, next))
      fs.writeFileSync(path.join(wt.path, '末尾.txt'), 'a  \n')
      return { output: 'Tests: not-run', isError: false }
    })
    expect(result.task.files).toBe(3)
    expect(result.task.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'base.txt', status: 'deleted' }),
      expect.objectContaining({ path: next, status: 'added' }),
    ]))
    expect(capSplitDiff('@@\n+a  \n')).toBe('@@\n+a  ')
  })

  const fakeWrite = (body: string, isError = false) => async function* (_id: string, _task: unknown, wt: { path: string }) {
    fs.writeFileSync(path.join(wt.path, 'search.ts'), body)
    yield { type: 'message.done', text: 'report' } as AgentEvent
    return { output: isError ? 'Tests: failed' : 'Tests: passed', isError }
  }
  async function firstRun() {
    const gen = runSplit('s', { tasks: tasks.slice(0, 1), concurrency: 1 }, dir, undefined, fakeWrite('v1\n', true) as any)
    let r; for (;;) { const n = await gen.next(); if (n.done) { r = n.value; break } }
    return JSON.parse(r!.output).tasks[0]
  }

  it('re-runs in a fresh agent/split-rerun-* worktree from HEAD, keeps the old branch, cleans the worktree', async () => {
    const old = await firstRun()
    expect(old.branch).toMatch(/^agent\/split-/)
    const events: AgentEvent[] = []
    const prompts: string[] = []
    const r = await rerunSplitChildToEnd(dir, { prompt: 'Implement alpha', description: 'alpha', branch: old.branch, id: 's:0' }, async function* (_id, task, wt) {
      prompts.push(task.prompt)
      fs.writeFileSync(path.join(wt.path, 'search.ts'), 'v2\n')
      return { output: 'done\nTests: passed', isError: false }
    }, { onEvent: (e) => events.push(e) })
    expect(r.id).toBe('s:0')
    expect(r.previous).toBe(old.branch)
    expect(r.task).toMatchObject({ id: 's:0', status: 'done', tests: 'passed', cleaned: true, files: 1, prompt: 'Implement alpha' })
    expect(r.task.branch).toMatch(/^agent\/split-rerun-[0-9a-f]{12}$/)
    expect(r.task.branch).not.toBe(old.branch)
    expect(prompts[0]).toContain('Implement alpha')
    expect(prompts[0]).toContain('Do not merge, push')
    expect(r.task.diff).toContain('+v2')
    const branches = (await runGit(dir, ['branch', '--format=%(refname:short)'])).split('\n')
    expect(branches).toContain(old.branch)
    expect(branches).toContain(r.task.branch)
    expect(fs.existsSync(r.task.path!)).toBe(false)
    expect(events.some((e) => e.type === 'split.task')).toBe(true)
    expect(events.some((e) => e.type === 'tool.call' && (e as any).name === 'Task')).toBe(true)
  })

  it('bases the re-run on current HEAD, not on the old branch', async () => {
    const old = await firstRun()
    fs.writeFileSync(path.join(dir, 'later.txt'), 'later\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'later'])
    const head = (await runGit(dir, ['rev-parse', 'HEAD'])).trim()
    const r = await rerunSplitChildToEnd(dir, { prompt: 'again', branch: old.branch }, fakeWrite('v3\n') as any)
    expect((await runGit(dir, ['merge-base', head, r.task.branch!])).trim()).toBe(head)
    expect(r.task.description).toBe('again')
  })

  it('validates prompt and branch before touching git', async () => {
    const never = (async function* () { throw new Error('should not run') }) as any
    await expect(rerunSplitChildToEnd(dir, { prompt: '  ' }, never)).rejects.toMatchObject({ code: 'bad-path', message: 'prompt is required' })
    await expect(rerunSplitChildToEnd(dir, { prompt: 'x', branch: 'main' }, never)).rejects.toMatchObject({ code: 'bad-path' })
    await expect(rerunSplitChildToEnd(dir, { prompt: 'x', branch: 'agent/split-gone' }, never)).rejects.toMatchObject({ code: 'not-found' })
    await runGit(dir, ['tag', 'agent/split-gone'])
    await expect(rerunSplitChildToEnd(dir, { prompt: 'x', branch: 'agent/split-gone' }, never)).rejects.toMatchObject({ code: 'not-found' })
    expect(checkSplitRerun({ prompt: 'x', branch: 'agent/split-rerun-abc' })).toBeUndefined()
    expect(checkSplitRerun({ prompt: 'x'.repeat(30001) })).toBe('prompt is too long')
    expect((await runGit(dir, ['branch'])).trim().split('\n')).toHaveLength(1)
  })

  it('a failed re-run still retains its new branch for review', async () => {
    const r = await rerunSplitChildToEnd(dir, { prompt: 'try' }, fakeWrite('bad\n', true) as any)
    expect(r.task).toMatchObject({ status: 'failed', tests: 'failed', cleaned: true })
    expect(r.previous).toBeUndefined()
    expect((await runGit(dir, ['rev-parse', '--verify', r.task.branch!])).trim()).toMatch(/^[0-9a-f]{40}$/)
  })

  it('merge and discard accept both agent/split-* and agent/split-rerun-* branches', async () => {
    const old = await firstRun()
    const r = await rerunSplitChildToEnd(dir, { prompt: 'again', branch: old.branch }, fakeWrite('v2\n') as any)
    expect(isSplitBranch(old.branch)).toBe(true)
    expect(isSplitBranch(r.task.branch!)).toBe(true)
    const branch = (await runGit(dir, ['symbolic-ref', '--short', 'HEAD'])).trim()
    const proof = await verifyFile(r.task.branch!, 'search.ts', 'v2\n')
    const m = await mergeSplitBranch(dir, r.task.branch!, { proof })
    expect(m).toMatchObject({ branch: r.task.branch, into: branch, commits: 1 })
    expect(fs.readFileSync(path.join(dir, 'search.ts'), 'utf8')).toBe('v2\n')
    await discardSplitBranch(dir, old.branch)
    expect((await runGit(dir, ['branch', '--list', old.branch])).trim()).toBe('')
  })
})
