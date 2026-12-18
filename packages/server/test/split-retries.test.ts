import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import type { SplitRetry, SplitRetryList } from '../src/protocol-split'

const url = (id = 'parent') => `/api/sessions/${id}/split-retries`
const headers = { authorization: 'Bearer local-test', 'content-type': 'application/json' }
const request = () => ({ toolCallId: 'x', taskId: 'x:0', requestId: randomUUID() })
let home: string, repo: string, server: ReturnType<typeof createApp>
let held: Promise<void> | undefined, release: (() => void) | undefined
const prompts: string[] = []
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()

function boot() {
  return createApp({
    home, token: 'local-test', env: { ODE_MOCK_SCRIPT: 'inline' }, skillDirs: [], rulesWatchMs: 0, proxyAutostart: false,
    async *splitRerunTask(_id, input, wt) {
      prompts.push(input.prompt)
      fs.writeFileSync(path.join(wt.path, 'answer.txt'), 'isolated changes\n')
      await held
      yield* []
      return { output: 'Tests: passed', isError: false }
    },
  })
}

function seed(sessionId = 'parent', brief = 'original private brief', status: 'done' | 'denied' | 'failed' = 'done') {
  const tasks = [{ description: 'A', prompt: brief }, { description: 'B', prompt: 'another brief' }]
  const result = JSON.stringify({ tasks: tasks.map(({ description }, i) => ({
    id: `x:${i}`, branch: `agent/split-old-${i}`, description, status: i ? 'done' : status, tests: 'not-run',
  })) })
  const value = status === 'denied' ? 'Error: The user denied this tool call.' : status === 'failed' ? `Error: ${result}\n\nA background job finished.` : result
  server.store.append(sessionId,
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'x', toolName: 'Split', input: { tasks } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'x', toolName: 'Split', output: { type: 'text', value } }] },
  )
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'split-retry-')))
  repo = path.join(home, 'repo')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  git('config', 'commit.gpgsign', 'false')
  git('commit', '-q', '--allow-empty', '-m', 'initial')
  prompts.length = 0
  server = boot()
  for (const id of ['parent', 'other']) server.store.create({ id, cwd: repo, model: 'mock/test', mode: 'default', createdAt: new Date().toISOString() })
  seed()
})
afterEach(async () => {
  release?.()
  held = release = undefined
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

const remove = (id: string) => server.app.request('/api/sessions/' + id, { method: 'DELETE', headers })
const post = (body: unknown, endpoint = url()) => server.app.request(endpoint, { method: 'POST', headers, body: JSON.stringify(body) })
async function list(endpoint = url()) {
  const response = await server.app.request(endpoint, { headers })
  expect(response.status).toBe(200)
  return ((await response.json()) as SplitRetryList).retries
}
async function start(body = request()) {
  const response = await post(body)
  expect(response.status).toBe(202)
  return await response.json() as SplitRetry
}
async function settled(id: string, status: SplitRetry['status']) {
  return vi.waitFor(async () => {
    const retry = (await list()).find(r => r.id === id)
    expect(retry?.status).toBe(status)
    return retry!
  }, { timeout: 10_000, interval: 25 })
}

async function awaitingApproval() {
  await server.close()
  const steps = [
    { toolCalls: [{ name: 'Write', input: { file_path: 'retry.txt', content: 'retry branch\n' } }] },
    { text: 'Created file.\nTests: not-run' },
  ]
  server = createApp({
    home, token: 'local-test', env: { ODE_MOCK_SCRIPT: 'inline' }, skillDirs: [], rulesWatchMs: 0, proxyAutostart: false,
    modelOptions: { mockScript: { turns: [], subagents: [{ match: 'original private brief', steps }] }, mockChunkDelayMs: 1 },
  })
  server.store.create({
    id: 'original-child', parentId: 'parent', parentToolCallId: 'x:0', agentRole: 'build',
    cwd: repo, model: 'mock/pinned-model', createdAt: new Date().toISOString(),
  })
  return settled((await start()).id, 'awaiting')
}

describe('session-scoped Split retries', () => {
  it('runs the original child model through the regular approval gate and links back from its transcript', async () => {
    const ready = await awaitingApproval()
    const id = ready.childSessionId!
    const child = server.live.get(id)!
    expect(child.model).toBe('pinned-model')
    expect(child.session!.tools.get('Write')).toBeDefined()
    expect(child.session!.tools.get('Split')).toBeUndefined()
    expect(child.waiting.size).toBe(1)
    expect(fs.existsSync(path.join(child.cwd, 'retry.txt'))).toBe(false)
    expect(await (await server.app.request(url(id), { headers })).json()).toMatchObject({
      parent: { sessionId: 'parent', toolCallId: 'x', taskId: 'x:0' },
    })
    expect((await post({ text: 'race' }, '/api/sessions/' + id + '/messages')).status).toBe(409)
    expect((await remove(id)).status).toBe(409)
    expect((await remove('parent')).status).toBe(409)
    expect((await post({}, '/api/sessions/parent/rewind')).status).toBe(409)
    const rid = [...child.waiting.keys()][0]
    expect((await post({ decision: 'approve' }, '/api/sessions/' + id + '/permissions/' + rid)).status).toBe(200)
    const done = await settled(ready.id, 'done')
    expect(git('show', done.task.branch + ':retry.txt')).toBe('retry branch')
    expect(git('status', '--porcelain')).toBe('')
    server.store.truncate('parent', 0)
    const detail = await (await server.app.request('/api/sessions/' + id, { headers })).json()
    expect(detail).toMatchObject({ retryTranscript: true })
    expect(JSON.stringify(detail)).toContain('original private brief')
    expect(JSON.stringify(detail)).not.toContain('Work only in this isolated worktree')
    expect((await remove('parent')).status).toBe(200)
    expect(server.live.has(id)).toBe(false)
    expect(server.store.get(id)).toBeFalsy()
    expect(server.store.get('other')).toBeTruthy()
    expect(git('show', done.task.branch + ':retry.txt')).toBe('retry branch')
  })

  it('stopping a waiting child from its own chat cancels its retry without writing the file', async () => {
    const ready = await awaitingApproval()
    expect((await post({}, '/api/sessions/' + ready.childSessionId + '/abort')).status).toBe(200)
    const stopped = await settled(ready.id, 'interrupted')
    expect(stopped.task.tests).not.toBe('passed')
    expect(stopped.task.files).toBe(0)
    expect(server.live.get(ready.childSessionId!)!.waiting.size).toBe(0)
    expect((await remove(ready.childSessionId!)).status).toBe(200)
    expect((await list())[0]!.childSessionId).toBeUndefined()
    expect(git('status', '--porcelain')).toBe('')
  })

  it('runs the saved brief in a fresh worktree and retains the isolated branch and diff across a restart', async () => {
    const head = git('rev-parse', 'HEAD')
    const body = request()
    const first = await start(body)
    const done = await settled(first.id, 'done')
    expect(done).toMatchObject({ ...body, sessionId: 'parent', previous: 'agent/split-old-0',
      task: { id: 'x:0', status: 'done', tests: 'passed', files: 1, cleaned: true } })
    expect(done.task.branch).toMatch(/^agent\/split-rerun-/)
    expect(done.task.diff).toContain('+isolated changes')
    expect(JSON.stringify([first, done])).not.toContain('original private brief')
    expect(prompts).toEqual([expect.stringContaining('original private brief')])
    expect(git('show', `${done.task.branch}:answer.txt`)).toBe('isolated changes')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('status', '--porcelain')).toBe('')
    await server.close()
    server = boot()
    expect(await list(url() + '?toolCallId=x')).toEqual([done])
    expect(await list(url() + '?toolCallId=elsewhere')).toEqual([])
    expect(await list(url('other'))).toEqual([])
    const replay = await post(body)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(done)
    expect(prompts).toHaveLength(1)
    expect((await post({}, url() + '/' + done.id + '/stop')).status).toBe(409)
  })

  it('prevents duplicate execution and accepts a stop only for the correct parent and active retry', async () => {
    held = new Promise<void>(resolve => { release = resolve })
    const body = request()
    const job = await start(body)
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 })
    const replay = await post(body)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ id: job.id, status: 'running' })
    expect((await post(request())).status).toBe(409)
    expect((await post({ ...body, taskId: 'x:1' })).status).toBe(409)
    const sibling = await start({ ...request(), taskId: 'x:1' })
    await vi.waitFor(() => expect(prompts).toHaveLength(2), { timeout: 10_000 })
    const stop = `/${job.id}/stop`
    expect((await post({}, url('other') + stop)).status).toBe(404)
    expect((await list()).map(r => r.status)).toEqual(['running', 'running'])
    expect((await post({}, url() + stop)).status).toBe(202)
    release!()
    const stopped = await settled(job.id, 'interrupted')
    expect(stopped.task.status).toBe('interrupted')
    expect(stopped.task.tests).not.toBe('passed')
    const other = await settled(sibling.id, 'done')
    expect(other.task.tests).toBe('passed')
    expect(other.task.branch).not.toBe(stopped.task.branch)
    expect(prompts).toHaveLength(2)
    expect(git('status', '--porcelain')).toBe('')
  })

  it('rejects client-supplied execution parameters, missing tasks and a denied Split without starting work', async () => {
    expect((await server.app.request(url())).status).toBe(401)
    for (const extra of [{ cwd: home }, { prompt: 'override' }, { branch: 'main' }, { mode: 'fullAccess' }])
      expect((await post({ ...request(), ...extra })).status).toBe(400)
    expect((await post(request(), url('other'))).status).toBe(404)
    expect((await post({ ...request(), taskId: 'x:2' })).status).toBe(404)
    seed('other', 'denied', 'denied')
    expect((await post(request(), url('other'))).status).toBe(404)
    expect(await list(url('other'))).toEqual([])
    server.store.create({ id: 'planner', cwd: repo, model: 'mock/test', mode: 'plan', createdAt: new Date().toISOString() })
    seed('planner')
    expect((await post(request(), url('planner'))).status).toBe(409)
    await server.app.request('/api/sessions/parent', { headers })
    const parent = server.live.get('parent')!
    parent.busy = true
    expect((await post(request())).status).toBe(409)
    parent.busy = false
    expect(prompts).toEqual([])
  })

  it('recovers failed tasks from an Error-prefixed result with notices and retains prior attempts in order', async () => {
    server.store.truncate('parent', 0)
    seed('parent', 'retry after failure', 'failed')
    const first = await settled((await start()).id, 'done')
    const second = await settled((await start()).id, 'done')
    expect(second.previous).toBe(first.task.branch)
    expect(second.task.branch).not.toBe(first.task.branch)
    expect(await list()).toEqual([second, first])
    expect(git('show', `${first.task.branch}:answer.txt`)).toBe('isolated changes')
  })

  it('does not attach old attempts to a different brief with reused tool IDs after a conversation rewind', async () => {
    const body = request()
    const first = await start(body)
    await settled(first.id, 'done')
    server.store.truncate('parent', 0)
    expect(await list()).toEqual([])
    expect((await post(request())).status).toBe(404)
    seed('parent', 'new brief')
    expect(await list()).toEqual([])
    expect((await post(body)).status).toBe(409)
    const next = await start()
    await settled(next.id, 'done')
    expect(await list()).toHaveLength(1)
    expect(prompts[1]).toContain('new brief')
  })
})
