import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, openLiveBrowser, type LiveAction, type LiveFrame, type LiveView } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

// Use real workspace snapshots, permission checks and HTTP handlers even for
// lifecycle tests. Substitute only the browser for scheduling races.
vi.mock('@ode/core', async original => {
  const core = await original<typeof import('@ode/core')>()
  return { ...core, openLiveBrowser: vi.fn(core.openLiveBrowser) }
})

const open = { kind: 'open', entry: 'index.html', viewport: { width: 640, height: 480 } } as const
const page = '<!doctype html><title>Count</title><button id="counter" style="width:150px;height:80px">Start</button><script src="ui.js"></script>'
const script = "document.querySelector('button').onclick = e => e.target.textContent = 'Added'"
let cwd: string, home: string, sid: string, server: ReturnType<typeof createApp>
let client: AgentClient
let store: MemorySessionStore
let keys: string[]
const launcher = vi.mocked(openLiveBrowser)
const response: LiveFrame = { ...open.viewport, jpeg: 'data', title: 'Demo' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(ok => { resolve = ok })
  return { promise, resolve }
}

function connect() {
  return new AgentClient('http://localhost', 'local', async (url, init) => {
    keys.push(String(url))
    return server.app.request(String(url), init)
  })
}
const start = (signal?: AbortSignal) => client.livePreview(sid, open, signal) as Promise<LiveView>
const request = ({ token, digest }: LiveView, action?: LiveAction) => ({ kind: 'frame', token, digest, action } as const)
const frame = (view: LiveView, action?: LiveAction) => client.livePreview(sid, request(view, action)) as Promise<LiveView>
const drop = (view: LiveView) => client.livePreview(sid, { kind: 'close', token: view.token })
function fake() {
  const close = vi.fn(async () => {})
  const capture = vi.fn(async (_?: LiveAction): Promise<LiveFrame> => response)
  launcher.mockImplementation(async () => ({ close, frame: capture }))
  return { close, capture }
}
beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-live-test-')))
  cwd = path.join(home, 'site')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, open.entry), page)
  fs.writeFileSync(path.join(cwd, 'ui.js'), script)
  store = new MemorySessionStore()
  server = createApp({ token: 'local', home, store, usageLog: false, skillDirs: [], rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  keys = []
  client = connect()
  sid = (await client.createSession({ cwd, provider: 'mock', memory: false })).meta.id
})
afterEach(async () => {
  vi.useRealTimers()
  await server.close()
  launcher.mockReset()
  fs.rmSync(home, { recursive: true, force: true })
})

it('discovers only permitted entries. Requesting a list never executes the project', async () => {
  expect((await client.config()).livePreview).toBe(true)
  fs.writeFileSync(path.join(cwd, 'hidden.html'), page)
  fs.mkdirSync(path.join(cwd, '.ode'))
  fs.writeFileSync(path.join(cwd, '.ode/settings.json'), JSON.stringify({ permissions: { deny: ['Read(hidden.html)'] } }))
  expect(await client.livePreview(sid, { kind: 'list' })).toEqual({ kind: 'list', entries: ['index.html'] })
  await expect(client.livePreview(sid, { ...open, entry: 'hidden.html' })).rejects.toMatchObject({ code: 'live_denied' })
  expect(launcher).not.toHaveBeenCalled()
  expect(store.get(sid)?.messages).toEqual([])
})

it('authenticates reads, keeps tokens out of URLs and refuses external paths or arbitrary input commands', async () => {
  const route = '/api/sessions/' + sid + '/live-preview'
  const post = (req: unknown, token = 'local') => server.app.request(route, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ client: crypto.randomUUID(), request: req }),
  })
  expect((await post(open, 'other')).status).toBe(401)
  expect((await post({ kind: 'list' })).headers.get('cache-control')).toBe('no-store')
  for (const entry of ['../page.html', 'foo//bar.html', '.secret.html', 'http://localhost/page.html', '/etc/a.html', 'about:blank'])
    expect((await post({ ...open, entry })).status).toBe(400)
  for (const width of [-1, 300, 490.5, 1441]) expect((await post({ ...open, viewport: { width, height: 600 } })).status).toBe(400)
  const base = { kind: 'frame', token: 'a'.repeat(64), digest: 'e'.repeat(64) }
  for (const action of [{ kind: 'type', text: 'x'.repeat(2049) }, { kind: 'click', x: 1, y: -1 },
    { kind: 'key', key: 'F12' }, { kind: 'locate', selector: '' }, { kind: 'run', script: 'window' }])
    expect((await post({ ...base, action })).status).toBe(400)
  expect((await post({ ...open, cwd: '/other' })).status).toBe(400)
  expect((await post({ ...base, payload: 'x'.repeat(20000) })).status).toBe(413)
  expect(launcher).not.toHaveBeenCalled()
})

it('binds a token to one window and one session even if both sessions point to the same folder', async () => {
  const { close } = fake()
  const view = await start()
  const second = connect()
  const other = (await client.createSession({ cwd, provider: 'mock' })).meta.id
  for (const [c, id] of [[second, sid], [client, other]] as const) {
    await expect(c.livePreview(id, request(view))).rejects.toMatchObject({ code: 'live_closed' })
    expect(await c.livePreview(id, { kind: 'close', token: view.token })).toEqual({ kind: 'closed' })
  }
  expect(await frame(view)).toEqual(view)
  expect(keys.some(k => k.includes(view.token) || k.includes('index.html'))).toBe(false)
  expect(close).not.toHaveBeenCalled()
  expect(await drop(view)).toEqual({ kind: 'closed' })
  expect(await drop(view)).toEqual({ kind: 'closed' })
  expect(close).toHaveBeenCalledTimes(1)
  await expect(frame(view)).rejects.toMatchObject({ code: 'live_closed' })
  expect(store.get(sid)?.messages).toEqual([])
})

it('validates project changes before dispatching input and resets on refresh even when bytes are identical', async () => {
  const { close, capture } = fake()
  const old = await start()
  expect(old.files).toEqual(['index.html', 'ui.js'])
  const click = { kind: 'click', x: 35, y: 25 } as const
  await expect(frame(old, { ...click, x: old.width })).rejects.toMatchObject({ code: 'live_invalid' })
  fs.appendFileSync(path.join(cwd, 'ui.js'), '\n// update')
  await expect(frame(old, click)).rejects.toMatchObject({ code: 'live_stale' })
  expect(capture).toHaveBeenCalledTimes(1)
  const next = await frame(old)
  expect(next.digest).not.toBe(old.digest)
  expect(next.token).toBe(old.token)
  expect(close).toHaveBeenCalledTimes(1)
  await expect(frame(old, click)).rejects.toMatchObject({ code: 'live_stale' })
  await expect(client.livePreview(sid, { ...request(next, click), refresh: true })).rejects.toMatchObject({ code: 'live_invalid' })
  expect(await frame(next, click)).toEqual(next)
  expect(await client.livePreview(sid, { ...request(next), refresh: true })).toEqual(next)
  expect(launcher).toHaveBeenCalledTimes(3)
  expect(close).toHaveBeenCalledTimes(2)
  expect(capture.mock.calls.filter(c => c[0])).toEqual([[click]])
})

it('bounds passive checks and automatically reloads the edited dependency on the next check', async () => {
  const { close } = fake()
  const old = await start()
  vi.useFakeTimers({ toFake: ['Date'] })
  fs.appendFileSync(path.join(cwd, 'ui.js'), '\n// modified')
  for (let i = 0; i < 3; i++) expect(await frame(old)).toEqual(old)
  expect(close).not.toHaveBeenCalled()
  vi.setSystemTime(Date.now() + 1200)
  expect((await frame(old)).digest).not.toBe(old.digest)
  expect(close).toHaveBeenCalledTimes(1)
})

it('survives a temporarily missing script during a passive reload without replaying the previous click', async () => {
  const { close, capture } = fake()
  const view = await start()
  const scriptPath = path.join(cwd, 'ui.js')
  fs.unlinkSync(scriptPath)
  await expect(frame(view, { kind: 'click', x: 20, y: 30 })).rejects.toMatchObject({ code: 'live_stale' })
  close.mockImplementationOnce(async () => {
    setTimeout(() => fs.writeFileSync(scriptPath, script.replace('Added', 'Restored')), 40)
  })
  const revised = await frame(view)
  expect(revised.token).toBe(view.token)
  expect(revised.digest).not.toBe(view.digest)
  expect(launcher).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(1)
  expect(capture.mock.calls).toEqual([[undefined], [undefined]])
})

it('invalidates the view when permission is revoked, even during a capture', async () => {
  const { capture, close } = fake()
  const view = await start()
  capture.mockImplementationOnce(async () => {
    fs.mkdirSync(path.join(cwd, '.ode'))
    fs.writeFileSync(path.join(cwd, '.ode/settings.json'), JSON.stringify({ permissions: { ask: ['Read(ui.js)'] } }))
    return response
  })
  await expect(frame(view)).rejects.toMatchObject({ code: 'live_denied' })
  expect(close).toHaveBeenCalledTimes(1)
  await expect(frame(view)).rejects.toMatchObject({ code: 'live_closed' })
})

it('invalidates the previous token on archive and never restores it with the chat', async () => {
  const { close } = fake()
  const view = await start()
  await client.updateSession(sid, { archived: true })
  expect(close).toHaveBeenCalledTimes(1)
  await expect(start()).rejects.toMatchObject({ code: 'live_closed' })
  await client.updateSession(sid, { archived: false })
  await expect(frame(view)).rejects.toMatchObject({ code: 'live_closed' })
  expect((await start()).token).not.toBe(view.token)
})

it('fails closed for invalid settings and a missing dependency without returning its location', async () => {
  const { close } = fake()
  const view = await start()
  fs.mkdirSync(path.join(cwd, '.ode'))
  fs.writeFileSync(path.join(cwd, '.ode/settings.local.json'), 'not settings')
  await expect(frame(view)).rejects.toMatchObject({ code: 'live_denied' })
  expect(close).toHaveBeenCalledTimes(1)
  fs.rmSync(path.join(cwd, '.ode/settings.local.json'))
  const next = await start()
  fs.unlinkSync(path.join(cwd, 'ui.js'))
  await expect(client.livePreview(sid, { ...request(next), refresh: true })).rejects.toMatchObject({
    code: 'live_project', message: 'The local project is unavailable or unsupported.',
  })
  expect(close).toHaveBeenCalledTimes(2)
})

it('serializes inputs per view and discards a late frame after close', async () => {
  const { capture, close } = fake()
  const view = await start()
  const delayed = deferred<LiveFrame>()
  capture.mockReturnValueOnce(delayed.promise)
  const pending = frame(view)
  await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2))
  await expect(frame(view)).rejects.toMatchObject({ code: 'live_busy' })
  await drop(view)
  delayed.resolve(response)
  await expect(pending).rejects.toMatchObject({ code: 'live_closed' })
  expect(close).toHaveBeenCalledTimes(1)
})

it('cancels a launch if the window is closed before receiving its token', async () => {
  const { close, capture } = fake()
  const ctrl = new AbortController()
  const started = deferred<AbortSignal>()
  const release = deferred<void>()
  launcher.mockImplementationOnce(async (_cwd, _site, _viewport, signal) => {
    started.resolve(signal!)
    await release.promise
    return { close, frame: capture }
  })
  const pending = start(ctrl.signal)
  const signal = await started.promise
  ctrl.abort()
  expect(signal.aborted).toBe(true)
  release.resolve()
  await expect(pending).rejects.toMatchObject({ code: 'live_closed' })
  expect(capture).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it('bounds concurrent browser views, expires idle previews and releases sessions on delete', async () => {
  const { close } = fake()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const first = await start()
  await start()
  await start()
  await expect(start()).rejects.toMatchObject({ code: 'live_limit' })
  vi.advanceTimersByTime(91_000)
  expect(close).toHaveBeenCalledTimes(3)
  await expect(frame(first)).rejects.toMatchObject({ code: 'live_closed' })
  vi.useRealTimers()
  const last = await start()
  await client.deleteSession(sid)
  expect(close).toHaveBeenCalledTimes(4)
  await expect(frame(last)).rejects.toMatchObject({ code: 'live_closed' })
})

it('redacts errors from the browser and releases capacity after failed launches', async () => {
  fake()
  launcher.mockRejectedValueOnce(new Error(cwd + '/private-data'))
  await expect(start()).rejects.toMatchObject({ code: 'live_browser', message: 'The private browser is unavailable or stopped.' })
  expect((await start()).kind).toBe('view')
  fs.rmSync(path.join(cwd, 'ui.js'))
  await expect(start()).rejects.toMatchObject({ code: 'live_project' })
})

it('server shutdown closes active views and awaits the browser cleanup', async () => {
  const { close } = fake()
  const release = deferred<void>()
  close.mockImplementationOnce(async () => { await release.promise })
  await start()
  let done = false
  const shutdown = server.close().then(() => { done = true })
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(done).toBe(false)
  release.resolve()
  await shutdown
  expect(done).toBe(true)
})

it.skipIf(!process.env.OPENODE_CHROMIUM_PATH)('previews, clicks, picks and refreshes a real page with its linked JavaScript in Chromium', async () => {
  const first = await start()
  expect(first.jpeg.startsWith('/9j/')).toBe(true)
  expect(first.title).toBe('Count')
  const pick = { kind: 'pick', x: 45, y: 30 } as const
  const target = (await frame(first, pick)).target
  expect(target).toMatchObject({ tag: 'button', label: 'Start' })
  const missed = await frame(first, { ...pick, kind: 'click', expectedSelector: '#elsewhere' })
  expect(missed.target?.selector).toBe(target?.selector)
  expect((await frame(first, pick)).target?.label).toBe('Start')
  const after = await frame(first, { ...pick, kind: 'click', expectedSelector: target!.selector })
  expect(after.jpeg).not.toEqual(first.jpeg)
  expect((await frame(first, { kind: 'locate', selector: '#counter' })).target?.label).toBe('Added')
  await client.livePreview(sid, { ...request(first), refresh: true })
  expect((await frame(first, pick)).target?.label).toBe('Start')
  fs.writeFileSync(path.join(cwd, 'ui.js'), script.replace('Added', 'Confirmed'))
  await expect(frame(first, { ...pick, kind: 'click' })).rejects.toMatchObject({ code: 'live_stale' })
  const updated = await frame(first)
  expect(updated.digest).not.toBe(first.digest)
  expect((await frame(updated, pick)).target?.label).toBe('Start')
  await frame(updated, { ...pick, kind: 'click' })
  expect((await frame(updated, pick)).target?.label).toBe('Confirmed')
  await drop(first)
}, 35_000)
