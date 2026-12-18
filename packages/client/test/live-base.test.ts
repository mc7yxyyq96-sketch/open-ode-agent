import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, loadLiveProject, runGit } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

let home: string
let cwd: string
let client: AgentClient
let server: ReturnType<typeof createApp>
let sid: string
let head: string
const entry = '预览/index.html'
let liveBase: { entry: string; digest: string }
const amend = (file: string, source: string) => fs.writeFileSync(path.join(cwd, file), source)
const file = '预览/页面 [1].js'
const source = 'document.body.textContent = "首版"'
const script = '<script src="./页面 [1].js"></script>'
const snapshot = async () => ({ entry, digest: (await loadLiveProject(cwd, entry, () => true)).digest })
const send = (base = liveBase) => client.send(sid, '补充往返票价测试', undefined, undefined, {
  team: 'develop', developHead: head, liveBase: base,
})

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-mark-')))
  cwd = path.join(home, 'project', 'nested')
  fs.mkdirSync(path.join(cwd, '预览'), { recursive: true })
  amend(entry, script)
  amend(file, source)
  await runGit(path.dirname(cwd), ['init', '-q'])
  await runGit(cwd, ['add', '.'])
  await runGit(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base'])
  head = (await runGit(cwd, ['rev-parse', 'HEAD'])).trim()
  server = createApp({ home, store: new MemorySessionStore(), token: 'local', skillDirs: [], usageLog: false,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'ok' }]] } }, rulesWatchMs: 0 })
  client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  sid = (await client.createSession({ cwd, provider: 'mock', model: 'main' })).meta.id
  liveBase = await snapshot()
})
afterEach(async () => {
  await server?.close()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('element references remain bound to local files on send', () => {
  it('accepts a committed preview even with unrelated edits in a nested Git folder', async () => {
    amend('unrelated.txt', 'not part of the preview')
    expect(await send()).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(server.live.get(sid)?.busy).toBe(false), { timeout: 3000 })
  })
  it('rejects changed dependencies before any author starts and leaves the chat usable', async () => {
    amend(file, source + ' + "changed"')
    await expect(send()).rejects.toMatchObject({ code: 'live_changed' })
    expect(server.live.get(sid)?.busy).toBe(false)
    await expect(client.send(sid, 'work', undefined, undefined, { liveBase })).rejects.toMatchObject({ code: 'live_changed' })
    expect((await client.agents(sid))).toEqual([])
    amend(file, source)
    expect(await client.send(sid, 'work', undefined, undefined, { liveBase })).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(server.live.get(sid)?.busy).toBe(false))
  })
  it.each(['modified', 'added', 'staged'])('does not give a %s preview to authors running at HEAD', async kind => {
    if (kind === 'added') {
      amend(entry, script + '<link rel="stylesheet" href="new.css">')
      amend('预览/new.css', 'body { color: green }')
    } else amend(file, source + ' + "changed"')
    if (kind === 'staged') await runGit(cwd, ['add', '.'])
    const fresh = await snapshot()
    await expect(send(fresh)).rejects.toMatchObject({ code: 'live_uncommitted' })
    expect(server.live.get(sid)?.busy).toBe(false)
    expect(await client.send(sid, 'working tree', undefined, undefined, { liveBase: fresh })).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(server.live.get(sid)?.busy).toBe(false))
  })
  it('refuses a visual turn without matching preview authority or server support', async () => {
    const visual = { entry, clicks: ['#next'], expect: { selector: '#done', text: 'Paid' } }
    const post = (body: object) => server.app.request('/api/sessions/' + sid + '/messages', {
      method: 'POST', headers: { Authorization: 'Bearer local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'work', team: 'develop', liveBase, visual, ...body }),
    })
    for (const body of [{ team: undefined }, { team: 'work' }, { liveBase: undefined }, { visual: null },
      { visual: { ...visual, entry: 'other.html' } }, { visual: { ...visual, passed: true } },
      { visual: { ...visual, clicks: ['button,input'] } }, { visual: { ...visual, clicks: Array(11).fill('button') } }]) {
      expect((await post(body)).status).toBe(400)
    }
    const old = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      expect(init?.method).not.toBe('POST')
      return Response.json({ teamTurns: true, developTeamTurns: true, livePreview: true })
    })
    await expect(old.send(sid, 'work', undefined, undefined, { team: 'develop', liveBase, visual }))
      .rejects.toMatchObject({ code: 'team_unavailable' })
    await expect(client.send(sid, 'work', undefined, undefined, { team: 'develop', visual }))
      .rejects.toMatchObject({ code: 'visual_invalid' })
    expect(await client.agents(sid)).toEqual([])
    expect(server.live.get(sid)?.busy).toBe(false)
  })

  it('checks even if the browser is closed and rejects missing dependencies', async () => {
    fs.unlinkSync(path.join(cwd, file))
    await expect(send()).rejects.toMatchObject({ code: 'live_changed' })
  })
  it('rejects combinations that could defer a stale element or silently change its meaning', async () => {
    const post = (body: object) => server.app.request('/api/sessions/' + sid + '/messages', {
      method: 'POST', headers: { Authorization: 'Bearer local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'work', liveBase, ...body }),
    })
    for (const body of [{ team: 'work' }, { delivery: 'queue' }, { planFirst: true }, { liveBase: {} },
      { liveBase: { ...liveBase, jpeg: 'extra' } }, { liveBase: null }]) {
      expect((await post(body)).status).toBe(400)
    }
    await expect(client.send(sid, 'wrong', 'steer', undefined, { liveBase })).rejects.toMatchObject({ code: 'live_unavailable' })
    const old = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      expect(init?.method).not.toBe('POST')
      return Response.json({ teamTurns: true })
    })
    await expect(old.send(sid, 'wrong', undefined, undefined, { liveBase })).rejects.toMatchObject({ code: 'live_unavailable' })
  })
})
