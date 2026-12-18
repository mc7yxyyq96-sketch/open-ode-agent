import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanups.splice(0)) await close() })

async function boot() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-long-')))
  const cwd = path.join(home, 'factory')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'order.md'), '40 enclosures')
  const server = createApp({
    home, store: new MemorySessionStore(), token: 'test', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: {
      turns: [],
      byPrompt: [{ match: '"phase":"PlanWork"', steps: [{ toolCalls: [{ name: 'PlanWork', input: {
        tasks: [{ kind: 'file', description: 'Read order', prompt: 'Verify quantity' }],
      } }] }] }],
      subagents: [{ match: 'Verify quantity', steps: [{ text: 'Working', hangMs: 60_000 }] }],
    } },
  })
  cleanups.push(async () => { await server.close(); fs.rmSync(home, { recursive: true, force: true }) })
  const client = new AgentClient('http://127.0.0.1', 'test', async (url, init) => server.app.request(String(url), init))
  const id = (await client.createSession({ cwd, provider: 'mock' })).meta.id
  const status = async () => (await client.workBackground(id)).items.find(t => t.sessionId === id)
  const dir = path.join(home, '.ode', 'work-restarts')
  const grants = () => fs.existsSync(dir) ? fs.readdirSync(dir) : []
  const live = server.live.get(id)!
  return { client, id, server, status, grants, live }
}

it('sends the option only with explicit support and refuses to combine it with checkpoint retry', async () => {
  const sent: unknown[] = []
  let enabled = false
  const client = new AgentClient('http://127.0.0.1', 'test', async (_, init) => {
    if (init?.method !== 'POST') return Response.json({ teamTurns: true, workTeamTurns: true, workLong: enabled })
    sent.push(JSON.parse(String(init.body)))
    return Response.json({ ok: true })
  })
  const opts = { team: 'work', workLong: true } as const
  const send = (o: Parameters<AgentClient['send']>[4]) => client.send('id', 'order', undefined, undefined, o)
  await expect(send(opts)).rejects.toMatchObject({ code: 'team_unavailable' })
  enabled = true
  await expect(send({ ...opts, workRetry: 'call_123' })).rejects.toMatchObject({ code: 'work_long_invalid' })
  await expect(send({ workLong: true })).rejects.toMatchObject({ code: 'work_long_invalid' })
  await send(opts)
  await send({})
  expect(sent).toEqual([{ text: 'order', team: 'work', workLong: true }, { text: 'order' }])
})

it('rejects malformed options and client-supplied automatic recovery before activity', async () => {
  const { id, server, client } = await boot()
  expect((await client.config()).workLong).toBe(true)
  for (const body of [{ workLong: 1 }, { workLong: false }, { workLong: null }, { workLong: true, team: 'brief' },
    { workLong: true, workRetry: 'call_x' }, { workAuto: true, workRetry: 'call_x' }]) {
    const response = await server.app.request('/api/sessions/' + id + '/messages', {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'order', team: 'work', ...body }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'work_long_invalid' })
  }
  expect((await client.getSession(id)).messages).toEqual([])
})

it.each(['stop', 'pause', 'queue', 'approval', 'child-stop', 'child-message', 'private', 'regular'])('does not silently restart after %s', async action => {
  const { id, client, status, grants, live } = await boot()
  const long = action !== 'regular'
  const armed = long && action !== 'private'
  await client.send(id, 'Read order.md', undefined, undefined, {
    team: 'work', workLong: long ? true : undefined, remember: action !== 'private',
  })
  await vi.waitFor(async () => expect((await status())?.progress?.total).toBe(2), { timeout: 4000 })
  const point = (await status())!
  expect(!!point.progress?.long).toBe(long)
  expect(!!point.progress?.autoResume).toBe(armed)
  expect(grants()).toHaveLength(armed ? 1 : 0)
  const turn = point.control!.id
  if (action === 'pause') await client.controlTurn(id, turn, 'pause')
  if (action === 'queue') await client.send(id, 'Later', 'queue')
  if (action === 'approval') live.emit({ type: 'permission.request', requestId: 'test', toolCallId: 'read1', name: 'Read', input: {}, reason: 'test' })
  if (action.startsWith('child-')) {
    const child = () => live.buffer.find(e => e.type === 'subagent.start')
    await vi.waitFor(() => expect(child()).toBeDefined())
    const agent = child()!.agentId
    if (action === 'child-stop') await client.stopAgent(id, agent)
    else await client.messageAgent(id, agent, { text: 'Recheck units' })
    expect(grants()).toEqual([])
  }
  if (['pause', 'queue', 'approval'].includes(action)) {
    expect(grants()).toEqual([])
    expect((await status())?.progress?.autoResume).toBeUndefined()
  }
  if (action !== 'child-stop') await client.controlTurn(id, turn, 'stop')
  expect(grants()).toEqual([])
  await vi.waitFor(() => expect(live.busy).toBe(false), { timeout: 3000 })
  expect((await status())?.progress?.autoResume).toBeUndefined()
})
