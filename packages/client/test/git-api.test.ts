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
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-api-')))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'git-api-home-'))
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const err = (p: Promise<unknown>) => p.then(() => undefined, (e: ApiError) => ({ status: e.status, message: e.message }))

describe('git over the API', () => {
  it('status → stage → diff → draft → commit, with no push anywhere', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n')
    fs.writeFileSync(path.join(dir, 'b.txt'), 'new\n')
    let st = (await c.gitStatus(dir)).status!
    expect(st).toMatchObject({ root: dir, branch: 'main', staged: [] })
    expect(st.unstaged.map((f) => f.path)).toEqual(['a.txt'])
    expect(st.untracked.map((f) => f.path)).toEqual(['b.txt'])
    expect((await c.gitDiff(dir, 'a.txt')).diff).toContain('+two')
    st = (await c.gitStage(dir, ['a.txt'])).status!
    expect(st.staged.map((f) => f.path)).toEqual(['a.txt'])
    expect((await c.gitDiff(dir, 'a.txt', true)).diff).toContain('-one')
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const d = await c.gitDraft(id)
    expect(d).toMatchObject({ scope: 'staged', model: 'mock/scripted', message: 'Update a.txt\n\n- modified a.txt' })
    const r = await c.gitCommit(dir, d.message)
    expect(r).toMatchObject({ subject: 'Update a.txt', files: 1 })
    expect(r.status.staged).toEqual([])
    expect(r.status.untracked.map((f) => f.path)).toEqual(['b.txt'])
    expect(git(dir, 'log', '--format=%s').trim().split('\n')).toEqual(['Update a.txt', 'init'])
    expect(git(dir, 'remote').trim()).toBe('')
    const all = await c.gitCommit(dir, 'Add b', { all: true })
    expect(all.status.untracked).toEqual([])
    // validation and errors
    expect(await err(c.gitCommit(dir, 'nothing'))).toMatchObject({ status: 409, message: /nothing staged/ })
    expect(await err(c.gitCommit(dir, ' '))).toMatchObject({ status: 400 })
    expect(await err(c.gitStage(dir, ['../outside']))).toMatchObject({ status: 400, message: /outside/ })
    expect(await err(c.gitStage(dir, []))).toMatchObject({ status: 400 })
    expect(await err(c.gitStatus('relative/path'))).toMatchObject({ status: 400 })
    expect(await err(c.gitDraft('nope'))).toMatchObject({ status: 404 })
    expect(await err(c.gitDraft(id))).toMatchObject({ status: 409, message: /no changes/ })
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'git-api-plain-'))
    expect(await c.gitStatus(plain)).toEqual({ cwd: plain, status: null })
    expect(await err(c.gitCommit(plain, 'x'))).toMatchObject({ status: 404 })
    const res = await fetch(`${s.url}/api/git/push`, { method: 'POST', headers: { Authorization: `Bearer ${s.token}` } })
    expect(res.status).toBe(404)
  })

  it('drafts with DeepSeek (fake fetch): thinking off, diff in the prompt, spend in the ledger', async () => {
    const bodies: any[] = []
    const fakeFetch = (async (_u: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response(
        JSON.stringify({
          id: 'x',
          object: 'chat.completion',
          created: 0,
          model: 'deepseek-flash',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Change greeting to two' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 400, completion_tokens: 8, total_tokens: 408, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 400 },
        }),
        { headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch
    const s = await startServer({ home, env: { DEEPSEEK_API_KEY: 'test-not-real' }, modelOptions: { fetch: fakeFetch } as any, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n')
    const id = (await c.createSession({ cwd: dir, provider: 'deepseek' })).meta.id
    const d = await c.gitDraft(id)
    expect(d).toMatchObject({ message: 'Change greeting to two', scope: 'all', model: 'deepseek/deepseek-flash' })
    expect(d.costUSD).toBeGreaterThan(0)
    expect(bodies[0].thinking).toEqual({ type: 'disabled' })
    expect(JSON.stringify(bodies[0].messages)).toContain('+two')
    const ledger = fs.readFileSync(path.join(home, '.ode', 'logs', 'usage.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(ledger.at(-1)).toMatchObject({ provider: 'deepseek', sessionId: id, inputTokens: 400, outputTokens: 8 })
  })
})
