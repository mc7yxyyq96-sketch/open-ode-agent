import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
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

describe('Split merge API (BL-310c)', () => {
  it('merges and discards retained branches; ordered merge returns conflict help', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'hi' }]] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = branch('a', 'a.txt', 'A\n')
    const b = branch('b', 'b.txt', 'B\n')
    const m = await c.mergeSplitBranch(dir, a, { message: 'Merge a' })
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
    const ordered = await c.mergeSplitOrdered(dir, [one, two, 'agent/split-three'])
    expect(ordered.merged.map((x) => x.branch)).toEqual([one, two])
    expect(ordered.conflict?.files).toContain('clash.txt')
    expect(ordered.remaining).toEqual(['agent/split-three'])
    expect(ordered.conflict?.steps.some((line) => line.includes('git merge --no-ff'))).toBe(true)
  })
})

describe('Split re-run API (BL-310c-rerun)', () => {
  it('re-runs one child via the injected runner: new agent/split-rerun-* branch, old branch kept, then merge works', async () => {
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
    const m = await c.mergeSplitBranch(dir, r.task.branch!)
    expect(m).toMatchObject({ into: 'main', commits: 1 })
    expect(fs.readFileSync(path.join(dir, 'rerun.txt'), 'utf8')).toBe('search\n')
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
