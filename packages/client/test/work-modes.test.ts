import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { McpManager, MemorySessionStore, type MockScript } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanups.splice(0)) await close()
})

async function boot(mockScript: MockScript = [{ text: 'ok' }]) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-modes-')))
  const cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'note.md'), 'A local note.')
  const server = createApp({
    home, store: new MemorySessionStore(), token: 'test', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript },
  })
  cleanups.push(async () => { await server.close(); fs.rmSync(home, { recursive: true, force: true }) })
  const client = new AgentClient('http://127.0.0.1', 'test', async (url, init) => server.app.request(String(url), init))
  const { meta: { id } } = await client.createSession({ cwd, provider: 'mock' })
  const live = server.live.get(id)!
  const idle = () => vi.waitFor(() => expect(live.busy).toBe(false), { timeout: 4000 })
  return { client, id, live, server, idle }
}

it('requires explicit mode support and keeps the next request independent', async () => {
  const requests: unknown[] = []
  let enabled = false
  const client = new AgentClient('http://127.0.0.1', 'test', async (_, init) => {
    if (init?.method !== 'POST') return Response.json({
      teamTurns: true, workTeamTurns: true, workModes: enabled, workLong: true, workResearch: true, workRetry: true,
    })
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ ok: true })
  })
  const send = (opts: Parameters<AgentClient['send']>[4], text = 'review') => client.send('id', text, undefined, undefined, opts)
  const quick = { team: 'work', workMode: 'quick' } as const
  const council = { team: 'work', workMode: 'council', workLong: true, workResearch: true, workResume: 'call_prev' } as const
  await expect(send(quick)).rejects.toMatchObject({ code: 'team_unavailable' })
  enabled = true
  for (const bad of [{ ...quick, workResume: 'call_prev' }, { ...quick, workRetry: 'call_test' }, { ...quick, workLong: true },
    { ...quick, workResearch: true }, { workMode: 'quick' }] as const) {
    await expect(send(bad)).rejects.toMatchObject({ code: 'work_mode_invalid' })
  }
  await expect(send(quick, 'see https://example.org')).rejects.toMatchObject({ code: 'work_mode_invalid' })
  await send(quick)
  await send(council)
  await send({ team: 'work', workRetry: 'call_test' })
  await send({})
  expect(requests).toEqual([
    { text: 'review', ...quick }, { text: 'review', ...council },
    { text: 'review', team: 'work', workRetry: 'call_test' }, { text: 'review' },
  ])
})

it('rejects unexpected and incompatible modes before a core session starts', async () => {
  const { client, id, live, server } = await boot()
  expect((await client.config()).workModes).toBe(true)
  const send = vi.spyOn(live.session!, 'send')
  const quick = { team: 'work', workMode: 'quick' }
  for (const opts of [{ workMode: 'council' }, { ...quick, workMode: 'other' }, { ...quick, workMode: null },
    { ...quick, workMode: {} }, { ...quick, team: 'develop' }, { ...quick, workLong: true },
    { ...quick, text: '从https://example.org查' }, { ...quick, workResearch: true }, { ...quick, workResume: 'call_prev' },
    { ...quick, workMode: 'council', workRetry: 'call_saved' }]) {
    const res = await server.app.request('/api/sessions/' + id + '/messages', {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Read note.md', ...opts }),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'work_mode_invalid' })
  }
  expect(send).not.toHaveBeenCalled()
  expect((await client.getSession(id)).messages).toEqual([])
})

it.each(['quick', 'council'] as const)('passes %s through HTTP to exactly one core turn', async workMode => {
  const { client, id, live, idle } = await boot()
  const send = vi.spyOn(live.session!, 'send')
  const opts = { team: 'work', workMode } as const
  await client.send(id, 'Read note.md', undefined, undefined, opts)
  await idle()
  expect(send).toHaveBeenCalledWith('Read note.md', expect.objectContaining(opts))
  await client.send(id, 'ordinary')
  await idle()
  expect(send.mock.calls[1][1]).not.toHaveProperty('workMode')
})

it.each(['chat', 'work', 'queue', 'compact', 'goal'])('Stop during initialization cancels %s without starting it', async kind => {
  const { client, id, live, idle } = await boot()
  const send = vi.spyOn(live.session!, 'send')
  const compact = vi.spyOn(live.session!, 'compact')
  const goal = vi.spyOn(live.session!, 'runGoal')
  let release!: (version: number) => void
  const gate = new Promise<number>(r => { release = r })
  const opening = vi.spyOn(McpManager.prototype, 'retryFailed').mockReturnValueOnce(gate)
  if (kind === 'queue') live.queue.push({ id: 'wait', kind: 'queue', at: new Date().toISOString(), text: 'queued', remember: false })
  const pending = (kind === 'queue' ? client.sendQueued(id, 'wait')
    : kind === 'compact' ? client.compact(id)
    : kind === 'goal' ? client.startGoal(id, { objective: 'Read note.md', criteria: ['Read the note'] })
    : client.send(id, 'Read note.md', undefined, undefined, kind === 'work' ? { team: 'work', workMode: 'quick' } : {})
  ).catch(e => e)
  try {
    await vi.waitFor(() => expect(opening).toHaveBeenCalled())
    expect(await client.abort(id)).toEqual({ ok: true, wasBusy: true })
  } finally {
    release(-1)
  }
  expect(await pending).toMatchObject({ status: 409, code: 'turn_cancelled' })
  await idle()
  expect(send).not.toHaveBeenCalled()
  expect(compact).not.toHaveBeenCalled()
  expect(goal).not.toHaveBeenCalled()
  expect((await client.getSession(id)).messages).toEqual([])
  if (kind === 'queue') expect(live.queue[0]).toMatchObject({ id: 'wait', remember: false })
  else {
    await client.send(id, 'New request')
    await idle()
    expect(send).toHaveBeenCalledTimes(1)
  }
})
