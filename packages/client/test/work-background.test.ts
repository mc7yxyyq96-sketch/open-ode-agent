import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, type SessionMeta } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

async function boot() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-background-')))
  const cwd = path.join(home, 'folder')
  fs.mkdirSync(cwd)
  const store = new MemorySessionStore()
  const server = createApp({
    store, home, token: 'local', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [
      { toolCalls: [{ name: 'AskUserQuestion', input: { questions: [{ question: 'Private question?', options: [{ label: 'CSV' }, { label: 'JSON' }] }] } }] },
      { text: 'Report ready' },
    ] },
  })
  cleanups.push(async () => { await server.close(); fs.rmSync(home, { recursive: true, force: true }) })
  const client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  const create = async () => (await client.createSession({ cwd, provider: 'mock' })).meta.id
  const anchor = await create()
  const get = async () => (await client.workBackground(anchor)).items
  const run = async () => {
    const id = await create()
    await client.send(id, 'Make report')
    const live = server.live.get(id)!
    await vi.waitFor(() => expect(live.waiting.size).toBe(1), { interval: 10, timeout: 3000 })
    const question = live.buffer.find(e => e.type === 'question.request')!
    const turn = (await get()).find(item => item.sessionId === id)!.control!.id
    const answer = () => client.answerQuestion(id, question.requestId, { answers: [{ selected: ['CSV'] }] })
    const idle = () => vi.waitFor(() => expect(live.busy).toBe(false), { interval: 10, timeout: 3000 })
    return { id, turn, answer, idle, live }
  }
  return { server, store, get, client, run, anchor, cwd, home }
}

describe('project background work', () => {
  it('keeps questions and pending messages private, pauses the matched turn, resumes, and drains the queue', async () => {
    const { get, client, run, anchor } = await boot()
    const a = await run()
    await client.send(a.id, 'Private next request', 'queue')
    await client.getSession(anchor)
    const board = await get()
    expect(board).toMatchObject([{ sessionId: a.id, status: 'waiting', attention: 'question', queued: 1 }])
    expect(JSON.stringify(board)).not.toContain('Private')
    await client.controlTurn(a.id, a.turn, 'pause')
    expect((await get())[0]).toMatchObject({ status: 'waiting', control: { state: 'requested' } })
    expect(a.live.waiting.size).toBe(1)
    await a.answer()
    await vi.waitFor(async () => expect((await get())[0].status).toBe('paused'))
    await client.controlTurn(a.id, a.turn, 'resume')
    await a.idle()
    expect((await client.getSession(a.id)).queue).toEqual([])
    expect(await get()).toEqual([])
  })

  it('never stops a different turn, preserves a stopped queue and cannot use a stale identifier', async () => {
    const { get, client, run } = await boot()
    const a = await run(), b = await run()
    await client.send(a.id, 'Next request', 'queue')
    await expect(client.controlTurn(b.id, a.turn, 'stop')).rejects.toMatchObject({ status: 409 })
    expect(b.live.busy).toBe(true)
    await client.controlTurn(a.id, a.turn, 'stop')
    await a.idle()
    await expect(client.controlTurn(a.id, a.turn, 'stop')).rejects.toMatchObject({ status: 409 })
    expect((await get()).find(x => x.sessionId === a.id)).toMatchObject({ status: 'queued', queued: 1 })
    expect(b.live.waiting.size).toBe(1)
    await client.controlTurn(b.id, b.turn, 'stop')
    await b.idle()
  })

  it('finds cold queues and checkpoints without opening them and excludes other folders, children, and archives', async () => {
    const { get, home, cwd, server, store, client, anchor } = await boot()
    const at = new Date().toISOString()
    function add(id: string, meta: Partial<SessionMeta>) {
      store.create({ id, model: 'mock', cwd, createdAt: at, ...meta })
    }
    add('checkpoint', { title: 'Private title', keepOutOfPastChats: at, workCheckpoint: {
      version: 1, workId: 'call_1', sessionId: 'checkpoint', title: 'Private task', stage: 'review', completed: 2, total: 3,
    } })
    add('cold', {})
    const folder = path.join(home, '.ode', 'queues')
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'cold.json'), JSON.stringify({ version: 1, items: [{ id: 'q', at, text: 'Private prompt' }] }))
    const stepPause = { steps: 1, at }
    add('elsewhere', { cwd: home, stepPause })
    add('child', { parentId: anchor, stepPause })
    add('archive', { archivedAt: at, stepPause })
    const board = await get()
    expect(board).toMatchObject([
      { sessionId: 'checkpoint', status: 'recoverable', progress: { stage: 'review', completed: 2, total: 3 } },
      { sessionId: 'cold', status: 'queued', queued: 1 },
    ])
    expect(JSON.stringify(board)).not.toContain('Private')
    expect(server.live.has('cold')).toBe(false)
    await expect(client.workBackground('child')).rejects.toMatchObject({ status: 404 })
    await expect(client.workBackground('archive')).rejects.toMatchObject({ status: 404 })
  })

  it('shows an unsuccessful turn without echoing its error or tool output', async () => {
    const { get, server, anchor } = await boot()
    const l = server.live.get(anchor)!
    l.emit({ type: 'error', message: 'Private error' })
    l.emit({ type: 'done', reason: 'error' })
    expect(await get()).toMatchObject([{ status: 'failed', sessionId: anchor }])
    expect(JSON.stringify(await get())).not.toContain('Private')
  })
})
