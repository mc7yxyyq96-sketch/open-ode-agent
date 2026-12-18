import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SqliteSessionStore } from '@ode/core'
import { startServer, type RunningServer, type SplitCheck } from '@ode/server'
import { AgentClient, ApiError } from '../src'

process.env.GIT_AUTHOR_NAME = 't'
process.env.GIT_AUTHOR_EMAIL = 't@t'
process.env.GIT_COMMITTER_NAME = 't'
process.env.GIT_COMMITTER_EMAIL = 't@t'
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString()

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'split-api-')))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'split-api-home-'))
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n')
  fs.writeFileSync(path.join(dir, 'base.test.mjs'), `import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
test('the base remains readable', () => assert.equal(readFileSync('base.txt', 'utf8').trim(), 'base'))
`)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})
const err = (p: Promise<unknown>) => p.then(() => undefined, (e: ApiError) => ({ status: e.status, code: e.code, files: e.files, message: e.message }))

function branch(name: string, file: string, body: string) {
  const b = `agent/split-${name}`
  git(dir, 'checkout', '-q', '-b', b)
  fs.writeFileSync(path.join(dir, file), body)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', `Split: ${name}`)
  git(dir, 'checkout', '-q', 'main')
  return b
}

async function checkedClient() {
  const store = new SqliteSessionStore(path.join(home, 'sessions.db'))
  const s = await startServer({
    home, store, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } },
    rulesWatchMs: 0, proxyAutostart: false,
  })
  servers.push(s)
  const client = new AgentClient(s.url, s.token)
  const sid = 'parent'
  store.create({ id: sid, cwd: dir, mode: 'default', model: 'mock/test', createdAt: new Date().toISOString() })
  function record(branches: string[]) {
    const toolCallId = randomUUID()
    const tasks = branches.map(description => ({ description, prompt: 'Implement ' + description }))
    const value = JSON.stringify({ tasks: branches.map((branch, i) => ({
      id: toolCallId + ':' + i, description: branch, branch, status: 'done', cleaned: true, tests: 'not-run', files: 1,
    })) })
    store.append(sid,
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'Split', input: { tasks } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName: 'Split', output: { type: 'text', value } }] })
    return toolCallId
  }
  async function check(toolCallId: string, branches: string[], status: 'passed' | 'conflict' = 'passed') {
    const row = await client.startSplitCheck(sid, { toolCallId, requestId: randomUUID(), branches, command: 'node --test', maxRepairs: 0 })
    const wait = (expected: SplitCheck['status']) => vi.waitFor(async () => {
      const current = (await client.splitChecks(sid)).checks.find(check => check.id === row.id)
      expect(current?.status, current?.error).toBe(expected)
      expect(current?.active).toBe(expected === 'awaiting_test')
      return current!
    }, { timeout: 10_000, interval: 35 })
    if (status === 'passed') {
      const pending = await wait('awaiting_test')
      expect(pending.approvalId).toBeTruthy()
      await client.answerSplitCheck(sid, row.id, pending.approvalId!, true)
    }
    return wait(status)
  }
  return { client, server: s, record, check }
}

describe('Split merge API', () => {
  it('reads exact tips across reload, merge, discard, current branch and detached HEAD without writing', async () => {
    const { client: c, server: s, record, check } = await checkedClient()
    const a = branch('a', 'a.txt', 'A\n')
    const b = branch('b', 'b.txt', 'B\n')
    const same = 'agent/split-same'
    const nested = 'agent/split-nested'
    git(dir, 'branch', same)
    git(dir, 'branch', nested + '/child')
    git(dir, 'tag', b)
    git(dir, 'tag', 'main')
    const head = git(dir, 'rev-parse', 'HEAD')
    const refs = git(dir, 'show-ref')
    fs.appendFileSync(path.join(dir, 'base.txt'), 'unsaved\n')
    expect(await c.splitBranchStates(dir, [a, b, same, nested])).toEqual({
      into: 'main', states: { [a]: 'pending', [b]: 'pending', [same]: 'included', [nested]: 'missing' },
    })
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(dir, 'show-ref')).toBe(refs)
    expect(fs.readFileSync(path.join(dir, 'base.txt'), 'utf8')).toBe('base\nunsaved\n')
    git(dir, 'restore', 'base.txt')
    git(dir, 'tag', '-d', 'main', b)
    const proof = await check(record([a, b]), [a])
    await c.mergeSplitBranch(dir, a, { checkId: proof.id })
    await c.discardSplitBranch(dir, b)
    const reload = new AgentClient(s.url, s.token)
    expect(await reload.splitBranchStates(dir, [a, b])).toEqual({ into: 'main', states: { [a]: 'included', [b]: 'missing' } })
    git(dir, 'checkout', '-q', a)
    expect(await reload.splitBranchStates(dir, [a])).toEqual({ into: a, states: { [a]: 'current' } })
    git(dir, 'checkout', '-q', '--detach', 'HEAD')
    expect(await reload.splitBranchStates(dir, [a])).toEqual({ into: 'HEAD', states: { [a]: 'included' } })
  })

  it('requires authentication, a valid directory and a bounded list of literal agent branch names', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' } })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const six = Array.from({ length: 6 }, (_, i) => 'agent/split-' + i)
    expect(await err(new AgentClient(s.url, 'wrong').splitBranchStates(dir, six))).toMatchObject({ status: 401 })
    expect(await err(c.splitBranchStates('.', six))).toMatchObject({ status: 400 })
    for (const bad of [[], [...six, 'agent/extra'], ['main'], ['agent/'], ['agent/*'], ['agent/a?'], ['agent/../main'], ['agent/a^'], ['agent/a.lock'], ['agent/a\n'], ['agent/' + 'x'.repeat(129)]])
      expect(await err(c.splitBranchStates(dir, bad))).toMatchObject({ status: 400, code: 'bad-path' })
    expect(Object.keys((await c.splitBranchStates(dir, six)).states)).toEqual(six)
  })

  it('requires a verified candidate, permits discard and keeps the entire target tree intact on conflict', async () => {
    const { client: c, record, check } = await checkedClient()
    const a = branch('a', 'a.txt', 'A\n')
    const b = branch('b', 'b.txt', 'B\n')
    expect(await err(c.mergeSplitBranch(dir, a))).toMatchObject({ status: 409, code: 'verification-required' })
    const proof = await check(record([a, b]), [a])
    const m = await c.mergeSplitBranch(dir, a, { message: 'Merge a', checkId: proof.id })
    expect(m).toMatchObject({ branch: a, into: 'main', commits: 1 })
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('A\n')
    await c.discardSplitBranch(dir, b)
    expect(await err(c.mergeSplitBranch(dir, b))).toMatchObject({ status: 404, code: 'not-found' })
    expect(await err(c.mergeSplitBranch(dir, 'main'))).toMatchObject({ status: 400, code: 'bad-path' })

    const one = branch('one', 'one.txt', '1\n')
    const two = branch('two', 'clash.txt', 'TWO\n')
    git(dir, 'checkout', '-q', '-b', 'agent/split-three')
    fs.writeFileSync(path.join(dir, 'clash.txt'), 'THREE\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'Split: three')
    git(dir, 'checkout', '-q', 'main')
    const branches = [one, two, 'agent/split-three']
    const tool = record(branches)
    const head = git(dir, 'rev-parse', 'HEAD')
    expect(await err(c.mergeSplitOrdered(dir, branches))).toMatchObject({ status: 409, code: 'verification-required' })
    const conflict = await check(tool, branches, 'conflict')
    expect(conflict.files).toContain('clash.txt')
    expect(await err(c.mergeSplitOrdered(dir, branches, { checkId: conflict.id }))).toMatchObject({ status: 409 })
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(dir, 'status', '--porcelain')).toBe('')
    const passed = await check(tool, [one, two])
    const ordered = await c.mergeSplitOrdered(dir, [one, two], { checkId: passed.id })
    expect(ordered.merged.map(x => x.branch)).toEqual([one, two])
    expect(ordered.remaining).toEqual([])
    expect(fs.readFileSync(path.join(dir, 'one.txt'), 'utf8')).toBe('1\n')
    expect(fs.readFileSync(path.join(dir, 'clash.txt'), 'utf8')).toBe('TWO\n')
  })
})

describe('Split re-run API', () => {
  it('retains both branches after a legacy re-run and refuses to merge from the child report alone', async () => {
    const s = await startServer({
      home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'hi' }]] } as any }, heartbeatMs: 50,
      splitRerunTask: async function* (_id: string, task: { description: string }, wt: { path: string }) {
        fs.writeFileSync(path.join(wt.path, 'rerun.txt'), `${task.description}\n`)
        return { output: 'redid it\nTests: passed', isError: false }
      },
    } as any)
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const old = branch('old', 'old.txt', 'OLD\n')
    const r = await c.rerunSplitChild({ cwd: dir, prompt: 'Redo search', description: 'search', branch: old, id: 'split:0' })
    expect(r).toMatchObject({ id: 'split:0', previous: old, task: { status: 'done', tests: 'passed', cleaned: true, files: 1 } })
    expect(r.task.branch).toMatch(/^agent\/split-rerun-/)
    expect(git(dir, 'branch', '--list', old).trim()).not.toBe('')
    expect(await err(c.rerunSplitChild({ cwd: dir, prompt: '' }))).toMatchObject({ status: 400 })
    expect(await err(c.rerunSplitChild({ cwd: dir, prompt: 'x', branch: 'main' }))).toMatchObject({ status: 400 })
    expect(await err(c.rerunSplitChild({ cwd: dir, prompt: 'x', mode: 'plan' as any }))).toMatchObject({ status: 400 })
    expect(await err(c.mergeSplitBranch(dir, r.task.branch!))).toMatchObject({ status: 409, code: 'verification-required' })
    expect(git(dir, 'show', r.task.branch! + ':rerun.txt')).toBe('search\n')
    expect(fs.existsSync(path.join(dir, 'rerun.txt'))).toBe(false)
    await c.discardSplitBranch(dir, old)
  })

  it('live path: runs the child as a mock-provider chat session inside the new worktree', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'Looked at it.\nTests: not-run' }]] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const r = await c.rerunSplitChild({ cwd: dir, prompt: 'Check the repo', description: 'check' })
    expect(r.task.branch).toMatch(/^agent\/split-rerun-/)
    expect(r.task).toMatchObject({ status: 'done', tests: 'not-run', cleaned: true })
    expect(r.task.report).toContain('Looked at it.')
  })
})
