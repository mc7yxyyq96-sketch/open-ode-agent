import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClient, applyEvent, emptyState } from '../src'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

const wait = (check: () => unknown) => vi.waitFor(check, { interval: 5, timeout: 3000 })
const instruction = 'Use the amended dates.'

// Real client, routes, parent and child runners. The mock supplies exactly one
// answer unless a redirect actually reaches another model step.
async function run() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-child-control-')))
  const cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  const server = createApp({
    home, store: new MemorySessionStore(), token: 'local', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: {
      turns: [], subagents: [
        { match: 'Answer the request', steps: [{ text: 'Old dates', hangMs: 280 }, { text: 'Corrected dates' }] },
        { match: 'Independently look', steps: [{ text: 'Counterexample', hangMs: 280 }] },
      ],
    } },
  })
  cleanups.push(async () => {
    await server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  const { meta: { id } } = await client.createSession({ cwd, provider: 'mock' })
  await client.send(id, 'Check the dates', undefined, undefined, { team: 'brief' })
  const live = server.live.get(id)!
  const state = () => live.buffer.reduce(applyEvent, emptyState())
  const idle = () => wait(() => expect(live.busy).toBe(false))
  const starts = () => live.buffer.filter(e => e.type === 'subagent.start')
  await wait(() => expect(starts()).toHaveLength(2))
  const child = starts().find(e => e.role === 'analyst')!.agentId
  const sibling = starts().find(e => e.role === 'challenger')!.agentId
  const control = (agentId: string) => state().items.flatMap(item => item.kind === 'tool' && item.agent?.id === agentId ? [item.agent.control] : [])[0]
  const paused = (agentId: string) => wait(() => expect(control(agentId)).toBe('paused'))
  const checkRedirect = async () => {
    const transcript = (await client.agentTranscript(id, child)).messages
    expect(transcript.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(JSON.stringify(transcript[2])).toContain(instruction)
    expect(JSON.stringify(transcript[3])).toContain('Corrected dates')
    expect(JSON.stringify((await client.agentTranscript(id, sibling)).messages)).not.toContain(instruction)
  }
  return { client, id, live, child, sibling, state, idle, control, paused, checkRedirect }
}

describe('live team member controls', () => {
  it('holds one result, lets its sibling finish and applies a private redirect when resumed', async () => {
    const { client, id, live, child, sibling, state, idle, control, paused, checkRedirect } = await run()
    const turnId = state().turnControl!.id
    expect(await client.controlAgent(id, child, { action: 'pause' })).toEqual({ control: 'requested' })
    await client.controlAgent(id, child, { action: 'pause' })
    await client.controlTurn(id, turnId, 'pause')
    expect(control(child)).toBe('requested')
    expect(control(sibling)).toBe('running')
    await paused(child)
    await wait(async () => expect((await client.agents(id)).find(a => a.id === sibling)?.status).toBe('done'))
    expect(await client.agents(id)).toHaveLength(2)
    expect((await client.agents(id)).find(a => a.id === child)?.control).toBe('paused')
    await expect(client.controlAgent(id, sibling, { action: 'redirect', text: instruction })).rejects.toMatchObject({ status: 409 })
    expect(await client.controlAgent(id, child, { action: 'redirect', text: instruction })).toEqual({ control: 'paused' })
    expect(JSON.stringify(live.buffer)).not.toContain(instruction)
    await client.controlAgent(id, child, { action: 'resume' })
    await wait(() => expect(state().turnControl?.state).toBe('paused'))
    expect((await client.agents(id)).find(a => a.role === 'verifier')?.status).toBe('done')
    await client.controlTurn(id, turnId, 'resume')
    await idle()
    await checkRedirect()
    expect(control(child)).toBeUndefined()
    expect(live.buffer.filter(e => e.type === 'subagent.control').map(e => e.control)).toEqual(['requested', 'paused', 'running'])
    await expect(client.controlAgent(id, child, { action: 'pause' })).rejects.toMatchObject({ status: 409 })
  })

  it('can withdraw a pause and redirect during the last response without changing another chat', async () => {
    const { client, id, child, idle, checkRedirect, live } = await run()
    await expect(client.controlAgent('unknown', child, { action: 'pause' })).rejects.toMatchObject({ status: 404 })
    await expect(client.controlAgent(id, child, { action: 'pause', text: 'no' } as { action: 'pause' })).rejects.toMatchObject({ status: 400 })
    for (const text of [' ', 'x'.repeat(8001)]) {
      await expect(client.controlAgent(id, child, { action: 'redirect', text })).rejects.toMatchObject({ status: 400 })
    }
    await client.controlAgent(id, child, { action: 'pause' })
    await client.controlAgent(id, child, { action: 'resume' })
    await client.controlAgent(id, child, { action: 'redirect', text: instruction })
    await idle()
    await checkRedirect()
    expect(live.buffer.some(e => e.type === 'subagent.control' && e.control === 'paused')).toBe(false)
  })

  it('stops a held member without ending sibling work or publishing the held report', async () => {
    const { client, id, child, sibling, idle, paused } = await run()
    await client.controlAgent(id, child, { action: 'pause' })
    await paused(child)
    expect(await client.controlAgent(id, child, { action: 'stop' })).toEqual({ control: 'stopping' })
    await idle()
    const agents = await client.agents(id)
    expect(agents.find(a => a.id === child)?.status).toBe('interrupted')
    expect(agents.find(a => a.id === sibling)?.status).toBe('done')
    expect(JSON.stringify((await client.getSession(id)).messages)).not.toContain('Old dates')
  })

  it('releases all holds when the parent is aborted', async () => {
    const { client, id, live, child, sibling, paused, idle } = await run()
    for (const agent of [child, sibling]) await client.controlAgent(id, agent, { action: 'pause' })
    await Promise.all([paused(child), paused(sibling)])
    await client.abort(id)
    await idle()
    expect((await client.agents(id)).map(a => a.status)).toEqual(['interrupted', 'interrupted'])
    expect(live.buffer.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
  })
})
