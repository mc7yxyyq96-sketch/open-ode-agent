import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorktree, MemorySessionStore, openLiveBrowser, type LiveSource, type LiveView } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

vi.mock('@ode/core', async original => {
  const core = await original<typeof import('@ode/core')>()
  return { ...core, openLiveBrowser: vi.fn(core.openLiveBrowser) }
})

const entry = 'index.html'
const open = { kind: 'open', viewport: { width: 640, height: 480 }, entry } as const
const toolCallId = 'call-ab'
const ref = (i: number) => ({ toolCallId, taskId: toolCallId + ':' + i })
const source = ref(0)
const branch = (i: number) => 'agent/split-author-' + i
const page = (name: string) => '<!doctype html><title>' + name + '</title><button id="run">Choose</button><script src="app.js"></script>'
const text = (name: string) => 'document.querySelector("#run").onclick=e=>e.target.textContent="' + name + '"'
const launcher = vi.mocked(openLiveBrowser)
const frame = (view: LiveView) => ({ kind: 'frame', token: view.token, digest: view.digest } as const)
let client: AgentClient, server: ReturnType<typeof createApp>, store: MemorySessionStore
let repo: string, home: string, sid: string, base: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
const write = (file: string, value: string, cwd = repo) => fs.writeFileSync(path.join(cwd, file), value)
const launch = (source?: LiveSource) => client.livePreview(sid, { ...open, source }) as Promise<LiveView>
function fake() {
  const close = vi.fn(async () => {})
  launcher.mockImplementation(async (_, project) => ({
    close,
    frame: async () => ({ ...open.viewport, jpeg: 'img', title: project.assets.get('app.js')!.bytes.toString() }),
  }))
  return close
}
beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-branch-')))
  repo = path.join(home, 'repo')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'local@localhost')
  git('config', 'commit.gpgsign', 'false')
  write(entry, page('Main'))
  write('app.js', text('Main'))
  git('add', '.')
  git('commit', '-qm', 'seed')
  base = git('rev-parse', 'HEAD')
  store = new MemorySessionStore()
  server = createApp({ token: 'local', home, store, usageLog: false, skillDirs: [], rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  client = new AgentClient('http://localhost', 'local', async (url, init) => server.app.request(String(url), init))
  sid = (await client.createSession({ cwd: repo, provider: 'mock', memory: false })).meta.id
})
afterEach(async () => {
  await server.close()
  launcher.mockReset()
  fs.rmSync(home, { recursive: true, force: true })
})

function make(i: number, change?: () => void) {
  git('checkout', '-qb', branch(i))
  write(entry, page('Author ' + i))
  write('app.js', text('Author ' + i))
  change?.()
  git('add', '.')
  git('commit', '-qm', 'Author ' + i)
  git('checkout', '-q', 'main')
}

function record(adaptive = true, old = false) {
  const tasks = [0, 1].map(i => ({ description: 'Author ' + i, subagent_type: 'build', prompt: 'edit script' }))
  const value = JSON.stringify({ adaptive, tasks: tasks.map((task, i) => ({
    ...task, id: ref(i).taskId, wave: 1, branch: branch(i), baseSha: base, headSha: old ? undefined : git('rev-parse', branch(i)),
    cleaned: true, files: 2, status: 'done', tests: 'not-run',
  })) })
  store.append(sid,
    { role: 'assistant', content: [{ type: 'tool-call', toolName: 'Split', input: { tasks, adaptive }, toolCallId }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName: 'Split', output: { type: 'text', value }, toolCallId }] })
}

it.each([false, true])('previews two distinct retained trees with the main page unchanged (adaptive=%s)', async adaptive => {
  fake()
  make(0, () => write('first.html', page('Unique')))
  make(1)
  record(adaptive)
  const before = git('worktree', 'list')
  const revision = git('rev-parse', branch(0))
  expect(await client.livePreview(sid, { kind: 'list', source })).toEqual({ kind: 'list', entries: [entry, 'first.html'], revision, source })
  const [main, first, second] = await Promise.all([launch(), launch(source), launch(ref(1))])
  expect(first).toMatchObject({ source, revision, title: text('Author 0') })
  expect(second).toMatchObject({ source: ref(1), title: text('Author 1') })
  expect(main.title).toBe(text('Main'))
  expect(new Set([main, first, second].map(v => v.digest)).size).toBe(3)
  expect(git('worktree', 'list')).toBe(before)
  expect(git('status', '--porcelain')).toBe('')
  expect(git('rev-parse', 'HEAD')).toBe(base)
  write('app.js', text('Changed'))
  expect(await client.livePreview(sid, frame(first))).toEqual(first)
  await expect(client.livePreview(sid, { ...frame(second), digest: first.digest, action: { kind: 'click', x: 3, y: 9 } }))
    .rejects.toMatchObject({ code: 'live_stale' })
})

it('requires a unique pinned receipt, session ownership and strict identifiers', async () => {
  fake()
  make(0); make(1); record(false, true)
  await expect(launch(source)).rejects.toMatchObject({ code: 'live_source' })
  store.truncate(sid, 0)
  record()
  const other = (await client.createSession({ cwd: repo, provider: 'mock' })).meta.id
  await expect(client.livePreview(other, { ...open, source })).rejects.toMatchObject({ code: 'live_source' })
  for (const src of [{ ...source, path: repo }, { ...source, branch: branch(0) }, { checkId: 'HEAD' }, { ...source, commit: base }]) {
    await expect(launch(src)).rejects.toMatchObject({ code: 'live_invalid' })
  }
  await expect(launch(ref(3))).rejects.toMatchObject({ code: 'live_source' })
  await expect(launch({ checkId: randomUUID() })).rejects.toMatchObject({ code: 'live_source' })
  expect(launcher).not.toHaveBeenCalled()
})

it('revokes on moved references, rewind and read-rule changes', async () => {
  const close = fake()
  make(0); make(1); record()
  const first = await launch(source)
  const moved = await launch(ref(1))
  git('branch', '-f', branch(1), base)
  await expect(client.livePreview(sid, frame(moved))).rejects.toMatchObject({ code: 'live_source' })
  await expect(launch(ref(1))).rejects.toMatchObject({ code: 'live_source' })
  fs.mkdirSync(path.join(repo, '.ode'), { recursive: true })
  write('.ode/settings.json', JSON.stringify({ permissions: { deny: ['Read(app.js)'] } }))
  await expect(client.livePreview(sid, frame(first))).rejects.toMatchObject({ code: 'live_denied' })
  await expect(launch(source)).rejects.toMatchObject({ code: 'live_denied' })
  write('.ode/settings.json', '{}')
  const reopened = await launch(source)
  store.truncate(sid, 0)
  await expect(client.livePreview(sid, frame(reopened))).rejects.toMatchObject({ code: 'live_source' })
  expect(close).toHaveBeenCalledTimes(3)
})

it('supports binary and UTF-8 files, never checks out links or falls back to main on missing blobs', async () => {
  fake()
  const bytes = Buffer.from('89504e470d0a1a0a00affeff', 'hex')
  make(0, () => {
    fs.writeFileSync(path.join(repo, '封面.png'), bytes)
    write(entry, page('Art') + '<img src="封面.png">')
    write('.hidden.html', 'hidden')
  })
  make(1, () => fs.unlinkSync(path.join(repo, 'app.js')))
  git('checkout', '-q', branch(1))
  const id = git('hash-object', '-w', 'index.html')
  git('update-index', '--add', '--cacheinfo', '120000', id, 'alias.html')
  git('commit', '-qm', 'link record')
  git('checkout', '-q', 'main')
  record()
  await launch(source)
  expect(launcher.mock.calls[0][1].assets.get('封面.png')?.bytes).toEqual(bytes)
  expect(await client.livePreview(sid, { kind: 'list', source })).toMatchObject({ entries: [entry] })
  expect(await client.livePreview(sid, { kind: 'list', source: ref(1) })).toMatchObject({ entries: [entry] })
  await expect(client.livePreview(sid, { ...open, source: ref(1), entry: 'alias.html' })).rejects.toMatchObject({ code: 'live_project' })
  await expect(launch(ref(1))).rejects.toMatchObject({ code: 'live_project' })
  expect(launcher).toHaveBeenCalledTimes(1)
})

it('pins a running checkout to its Git registration and changes to its committed result after cleanup', async () => {
  fake()
  const wt = await createWorktree(repo, { name: 'split-author-0' })
  const l = server.live.get(sid)!
  const state = { ...ref(0), type: 'split.task', task: { id: source.taskId, description: 'first',
    status: 'running', branch: wt.branch, path: wt.path, tests: 'not-reported', baseSha: base } } as const
  l.busy = true
  l.emit({ ...state, task: { ...state.task, path: home } })
  await expect(launch(source)).rejects.toMatchObject({ code: 'live_source' })
  l.emit(state)
  write('app.js', text('Author 0'), wt.path)
  const first = await launch(source)
  expect(first).toMatchObject({ revision: 'working', title: text('Author 0') })
  write('app.js', text('Edited'), wt.path)
  await expect(client.livePreview(sid, { ...frame(first), action: { kind: 'click', x: 0, y: 0 } })).rejects.toMatchObject({ code: 'live_stale' })
  const next = await client.livePreview(sid, frame(first)) as LiveView
  expect(next).toMatchObject({ revision: 'working', title: text('Edited') })
  git('-C', wt.path, 'commit', '-am', 'saved')
  git('worktree', 'remove', wt.path)
  make(1); record(); l.busy = false
  expect(await client.livePreview(sid, frame(next))).toMatchObject({ revision: git('rev-parse', wt.branch), title: text('Edited') })
})

it('survives a task finishing while its first browser is starting', async () => {
  const close = fake()
  const wt = await createWorktree(repo, { name: 'split-author-0' })
  const l = server.live.get(sid)!
  const snapshot = { id: source.taskId, description: 'first', branch: wt.branch, path: wt.path, tests: 'not-reported', baseSha: base } as const
  l.busy = true
  l.emit({ type: 'split.task', toolCallId, task: { ...snapshot, status: 'running' } })
  write('app.js', text('Saved'), wt.path)
  launcher.mockImplementationOnce(async () => {
    git('-C', wt.path, 'commit', '-am', 'save while launching')
    git('worktree', 'remove', wt.path)
    const headSha = git('rev-parse', wt.branch)
    l.emit({ type: 'split.task', toolCallId, task: { ...snapshot, status: 'done', headSha, cleaned: true } })
    return { close, frame: async () => ({ ...open.viewport, jpeg: 'obsolete' }) }
  })
  expect(await launch(source)).toMatchObject({ revision: git('rev-parse', wt.branch), jpeg: 'img', title: text('Saved') })
  expect(launcher).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(1)
  l.busy = false
})

it('allows a bounded set of independent views and releases a single slot without disturbing peers', async () => {
  fake()
  make(0); make(1); record()
  const first = await launch()
  const peers = await Promise.all([0, 1, 0, 1, 0].map(i => launch(ref(i))))
  await expect(launch(source)).rejects.toMatchObject({ code: 'live_limit' })
  await client.livePreview(sid, { kind: 'close', token: peers[1].token })
  const fresh = await launch(ref(1))
  expect(fresh.token).not.toEqual(peers[1].token)
  await expect(client.livePreview(sid, frame(peers[1]))).rejects.toMatchObject({ code: 'live_closed' })
  expect(await client.livePreview(sid, frame(first))).toEqual(first)
  expect(await client.livePreview(sid, frame(peers[0]))).toEqual(peers[0])
})

it.skipIf(!process.env.OPENODE_CHROMIUM_PATH)('runs two independent Chromium pages and a verification candidate without merging', async () => {
  make(0); make(1); record()
  const first = await launch(source)
  const second = await launch(ref(1))
  const locate = { kind: 'locate', selector: '#run' } as const
  await client.livePreview(sid, { ...frame(first), action: { kind: 'click', x: 24, y: 16 } })
  expect(await client.livePreview(sid, { ...frame(first), action: locate })).toMatchObject({ target: { label: 'Author 0' } })
  expect(await client.livePreview(sid, { ...frame(second), action: locate })).toMatchObject({ target: { label: 'Choose' } })
  const check = await client.startSplitCheck(sid, { toolCallId, requestId: randomUUID(), branches: [branch(1)], command: 'node --test', maxRepairs: 0 })
  const pending = await vi.waitFor(async () => {
    const r = (await client.splitChecks(sid)).checks.find(c => c.id === check.id)
    expect(r?.status, r?.error).toBe('awaiting_test')
    return r!
  }, { timeout: 10_000 })
  const candidate = await launch({ checkId: check.id })
  expect(candidate).toMatchObject({ revision: pending.candidate, digest: second.digest, title: 'Author 1' })
  await client.answerSplitCheck(sid, check.id, pending.approvalId!, false)
  expect(git('rev-parse', 'HEAD')).toBe(base)
  expect(git('status', '--porcelain')).toBe('')
}, 30_000)
