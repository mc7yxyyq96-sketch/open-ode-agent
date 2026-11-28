import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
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
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-api-')))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-api-home-'))
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const err = (p: Promise<unknown>) => p.then(() => undefined, (e: ApiError) => ({ status: e.status, code: e.code, files: e.files, message: e.message }))
const script = { turns: [[{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { text: 'edited' }]] }
function done(c: AgentClient, id: string) {
  return new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e: WireEvent) => {
      if (e.type === 'done') (sub.close(), resolve())
    })
  })
}

describe('task worktrees over the API', () => {
  it('a session runs in its own worktree; the main checkout is untouched until merge; then remove', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const d = await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto', worktree: { name: 'Shout one' } })
    const wtPath = path.join(dir, '.ode', 'worktrees', 'shout-one')
    expect(d.meta).toMatchObject({ cwd: wtPath, title: 'Shout one', worktree: { id: 'shout-one', branch: 'agent/shout-one', root: dir, base: 'main' } })
    const id = d.meta.id
    const t = done(c, id)
    await c.send(id, 'make it two')
    await t
    expect(fs.readFileSync(path.join(wtPath, 'a.txt'), 'utf8')).toBe('two\n')
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('one\n')
    let list = await c.worktrees(dir)
    expect(list.root).toBe(dir)
    expect(list.worktrees).toHaveLength(1)
    expect(list.worktrees[0]).toMatchObject({ id: 'shout-one', dirty: 1, ahead: 0 })
    // listing from inside the worktree finds the same repo
    expect((await c.worktrees(wtPath)).root).toBe(dir)
    // protected: dirty worktree can't merge or be removed without an explicit choice
    expect(await err(c.mergeWorktree(dir, 'shout-one'))).toMatchObject({ status: 409, code: 'dirty' })
    expect(await err(c.removeWorktree(dir, 'shout-one'))).toMatchObject({ status: 409, code: 'dirty' })
    const m = await c.mergeWorktree(dir, 'shout-one', { strategy: 'squash', commitPending: true, message: 'Shout one' })
    expect(m).toMatchObject({ strategy: 'squash', into: 'main', subject: 'Shout one', commits: 1, files: 1 })
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n')
    expect(git(dir, 'log', '--format=%s').trim().split('\n')).toEqual(['Shout one', 'init'])
    const r = await c.removeWorktree(dir, 'shout-one')
    expect(r).toMatchObject({ id: 'shout-one', keptBranch: false })
    list = await c.worktrees(dir)
    expect(list.worktrees).toEqual([])
    expect(git(dir, 'remote').trim()).toBe('')
  })

  it('validates input and maps git refusals to status codes', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-api-plain-')))
    expect(await c.worktrees(plain)).toEqual({ root: null, worktrees: [] })
    expect(await err(c.createSession({ cwd: plain, provider: 'mock', worktree: {} }))).toMatchObject({ status: 404, code: 'not-a-repo' })
    expect(await err(c.worktrees('rel/path'))).toMatchObject({ status: 400 })
    expect(await err(c.mergeWorktree(dir, 'nope'))).toMatchObject({ status: 404, code: 'not-found' })
    expect(await err(c.mergeWorktree(dir, '../../x'))).toMatchObject({ status: 400 })
    const w = await c.createWorktree(dir, { name: 'clash' })
    expect(await err(c.mergeWorktree(dir, w.id, { strategy: 'octopus' as any }))).toMatchObject({ status: 400 })
    expect(await err(c.mergeWorktree(dir, w.id))).toMatchObject({ status: 409, code: 'nothing-to-merge' })
    fs.writeFileSync(path.join(w.path, 'a.txt'), 'wt\n')
    git(w.path, 'commit', '-qam', 'wt')
    fs.writeFileSync(path.join(dir, 'a.txt'), 'main\n')
    git(dir, 'commit', '-qam', 'main')
    expect(await err(c.mergeWorktree(dir, w.id))).toMatchObject({ status: 409, code: 'conflicts', files: ['a.txt'] })
    expect(await err(c.removeWorktree(dir, w.id))).toMatchObject({ status: 409, code: 'unmerged' })
    expect(await c.removeWorktree(dir, w.id, { force: true })).toMatchObject({ keptBranch: true })
    const res = await fetch(`${s.url}/api/worktrees/x/push`, { method: 'POST', headers: { Authorization: `Bearer ${s.token}` } })
    expect(res.status).toBe(404)
  })
})
