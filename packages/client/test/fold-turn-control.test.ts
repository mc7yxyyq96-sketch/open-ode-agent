import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore } from '@ode/core'
import { createApp, type WireEvent } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClient, applyEvent, emptyState } from '../src'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

// The question holds step 1 deterministically. No external model, HTTP listener or timing race.
async function boot() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-turn-control-')))
  const cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  const questions = [{ question: 'Format?', options: [{ label: 'CSV' }, { label: 'JSON' }] }]
  const server = createApp({
    home, store: new MemorySessionStore(), token: 'local', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [
      { toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] },
      { text: 'Report ready' },
    ] },
  })
  cleanups.push(async () => {
    await server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  const create = async () => (await client.createSession({ cwd, provider: 'mock' })).meta.id
  const wait = (test: () => void) => vi.waitFor(test, { interval: 10, timeout: 3500 })
  const run = async () => {
    const id = await create()
    await client.send(id, 'Make report')
    const live = server.live.get(id)!
    const state = () => live.buffer.reduce(applyEvent, emptyState())
    await wait(() => expect(live.buffer.some(e => e.type === 'question.request')).toBe(true))
    const question = live.buffer.find(e => e.type === 'question.request')!
    const turnId = state().turnControl!.id
    const control = (action: 'pause' | 'resume') => client.controlTurn(id, turnId, action)
    const answer = () => client.answerQuestion(id, question.requestId, { answers: [{ selected: ['CSV'] }] })
    const paused = () => wait(() => expect(state().turnControl?.state).toBe('paused'))
    const idle = () => wait(() => expect(live.busy).toBe(false))
    return { id, turnId, live, state, control, answer, paused, idle }
  }
  return { client, run }
}

describe('Fold foreground turn pause', () => {
  it('holds the next main step, leaves the current question open and delivers new steering on resume', async () => {
    const { client, run } = await boot()
    const { id, turnId, live, state, control, answer, paused, idle } = await run()
    await control('pause')
    await control('pause')
    expect(state().turnControl).toEqual({ id: turnId, state: 'requested' })
    expect(state().items.some(i => i.kind === 'tool' && i.status === 'awaiting')).toBe(true)
    await answer()
    await paused()
    expect((await client.getSession(id)).busy).toBe(true)
    expect(live.buffer.filter(e => e.type === 'step.start')).toHaveLength(1)
    await client.send(id, 'Include totals', 'steer')
    await control('resume')
    await idle()
    expect(live.buffer.filter(e => e.type === 'turn.control').map(e => e.control.state)).toEqual(['requested', 'paused', 'running'])
    expect(live.buffer.filter(e => e.type === 'step.start')).toHaveLength(2)
    expect(live.buffer.find(e => e.type === 'done')).toMatchObject({ reason: 'stop' })
    expect(state().items.some(i => i.kind === 'assistant' && i.text.includes('Include totals'))).toBe(true)
    expect(state().turnControl).toBeUndefined()
    await expect(control('pause')).rejects.toMatchObject({ status: 409 })
  })

  it('can withdraw a request and rejects the wrong chat, a stale run and invalid actions', async () => {
    const { client, run } = await boot()
    const a = await run()
    const b = await run()
    await expect(client.controlTurn(a.id, b.turnId, 'pause')).rejects.toMatchObject({ status: 409 })
    await expect(client.controlTurn(a.id, a.turnId, 'unexpected' as 'pause')).rejects.toMatchObject({ status: 400 })
    await a.control('pause')
    await a.control('resume')
    expect(a.state().turnControl?.state).toBe('running')
    expect(b.live.buffer.some(e => e.type === 'turn.control')).toBe(false)
    await a.answer()
    await a.idle()
    expect(a.live.buffer.some(e => e.type === 'turn.control' && e.control.state === 'paused')).toBe(false)
    await client.abort(b.id)
    await b.idle()
  })

  it('aborts cleanly during the hold, does not advance the model or consume queued work', async () => {
    const { client, run } = await boot()
    const { id, live, state, control, answer, paused, idle } = await run()
    await control('pause')
    await answer()
    await paused()
    await client.send(id, 'Follow up', 'queue')
    await client.abort(id)
    await idle()
    expect(live.buffer.filter(e => e.type === 'step.start')).toHaveLength(1)
    expect(live.buffer.some(e => e.type === 'message.done')).toBe(false)
    expect(live.buffer.find(e => e.type === 'done')).toMatchObject({ reason: 'aborted' })
    expect(state().turnControl).toBeUndefined()
    expect((await client.getSession(id)).queue?.map(q => q.text)).toEqual(['Follow up'])
    await expect(control('resume')).rejects.toMatchObject({ status: 409 })
  })

  it('ignores stale replayed controls even when the next turn has already started', () => {
    const events: WireEvent[] = [
      { seq: 1, type: 'turn.start', text: 'one', controlId: 'a' },
      { seq: 2, type: 'turn.control', control: { id: 'a', state: 'paused' } },
      { seq: 3, type: 'done', reason: 'aborted' },
      { seq: 4, type: 'turn.start', text: 'two', controlId: 'b' },
      { seq: 5, type: 'turn.control', control: { id: 'a', state: 'paused' } },
    ]
    const state = events.reduce(applyEvent, emptyState())
    expect(state.turnControl).toEqual({ id: 'b', state: 'running' })
    expect(applyEvent(state, { seq: 6, type: 'hello', busy: false }).turnControl).toBeUndefined()
    expect(applyEvent(state, { seq: 7, type: 'turn.start', text: 'automatic' }).turnControl).toBeUndefined()
  })
})
