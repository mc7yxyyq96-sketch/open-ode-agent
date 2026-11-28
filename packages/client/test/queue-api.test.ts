import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, historyToItems, type ChatState } from '../src'
import type { MockStep } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-srv-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-srv-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(mockScript: unknown, extra: Record<string, unknown> = {}) {
  const s = await startServer({
    home,
    sessionsDir: path.join(home, 'sessions'),
    skillDirs: [],
    env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: mockScript as any },
    heartbeatMs: 50,
    ...extra,
  })
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}

/** Collect events until `until` returns true; respond to them via `on`. */
function collect(c: AgentClient, id: string, until: (e: WireEvent) => boolean, on?: (e: WireEvent) => void | Promise<void>) {
  const events: WireEvent[] = []
  let sub!: ReturnType<AgentClient['subscribe']>
  const finished = new Promise<WireEvent[]>((resolve, reject) => {
    sub = c.subscribe(id, async (e) => {
      events.push(e)
      try {
        await on?.(e)
      } catch (err) {
        reject(err)
      }
      if (until(e)) {
        sub.close()
        resolve(events)
      }
    })
    sub.done.catch(reject)
  })
  const ready = new Promise<void>((r) => {
    const t = setInterval(() => {
      if (events.some((e) => e.type === 'hello')) {
        clearInterval(t)
        r()
      }
    }, 5)
  })
  return { finished, ready }
}

const questions = [{ question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON' }] }]
// the AskUserQuestion holds the turn open, so the test can steer and queue deterministically
const script: MockStep[] = [{ text: 'One thing first.', toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] }, { text: 'Done.' }]

describe('steering and queued messages over the server', () => {
  it('steer reaches the running turn, queued messages run after it, edits and removals apply', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    let dones = 0
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done' && ++dones === 2,
      async (e) => {
        state = applyEvent(state, e)
        if (e.type !== 'question.request') return
        await expect(c.send(id, 'plain')).rejects.toThrow(/already running/)
        await expect(c.send(id, 'x', 'later' as any)).rejects.toThrow(/bad delivery/)
        const a = await c.send(id, 'queue A', 'queue')
        expect(a.pending).toMatchObject({ kind: 'queue', text: 'queue A' })
        const b = await c.send(id, '  steer B ', 'steer')
        expect(b.pending).toMatchObject({ kind: 'steer', text: 'steer B' })
        const x = await c.send(id, 'drop me', 'queue')
        await c.updateQueued(id, a.pending!.id, { text: 'queue A2' })
        await c.removeQueued(id, x.pending!.id)
        await expect(c.removeQueued(id, x.pending!.id)).rejects.toThrow(/no such pending message/)
        await expect(c.updateQueued(id, a.pending!.id, { text: '  ' })).rejects.toThrow(/non-empty/)
        const d = await c.getSession(id)
        expect(d.queue.map((q) => [q.kind, q.text])).toEqual([
          ['steer', 'steer B'],
          ['queue', 'queue A2'],
        ])
        await c.answerQuestion(id, e.requestId, { answers: [{ selected: ['CSV'] }] })
      },
    )
    await ready
    await c.send(id, 'export')
    const events = await finished
    const types = events.map((e) => e.type)
    expect(types.filter((t) => t === 'turn.start')).toHaveLength(2)
    const applied = events.find((e) => e.type === 'steer.applied') as any
    expect(applied.text).toBe('steer B')
    // the steer was the latest user message of the next model call (the mock echoes it)
    const answers = state.items.filter((i) => i.kind === 'assistant').map((i: any) => i.text)
    expect(answers).toEqual(['One thing first.', '(mock) You said: steer B', '(mock) You said: queue A2'])
    expect(state.items.filter((i) => i.kind === 'user').map((i: any) => [i.text, !!i.steered])).toEqual([
      ['export', false],
      ['steer B', true],
      ['queue A2', false],
    ])
    expect(state.queue).toEqual([])
    expect((await c.getSession(id)).queue).toEqual([])
    // history keeps the steer as an ordinary user message in place
    const h = historyToItems((await c.getSession(id)).messages)
    expect(h.items.filter((i) => i.kind === 'user').map((i: any) => i.text)).toEqual(['export', 'steer B', 'queue A2'])
  })

  it('a stop keeps everything pending (undelivered steers first) and nothing auto-runs; send-now starts it', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        state = applyEvent(state, e)
        if (e.type !== 'question.request') return
        await c.send(id, 'queued one', 'queue')
        const s = await c.send(id, 'steer one', 'steer')
        // steer ⇄ queue
        expect(await c.updateQueued(id, s.pending!.id, { kind: 'queue' })).toMatchObject({ kind: 'queue', id: s.pending!.id })
        expect(await c.updateQueued(id, s.pending!.id, { kind: 'steer', text: 'steer one!' })).toMatchObject({ kind: 'steer', text: 'steer one!' })
        await c.abort(id)
      },
    )
    await ready
    await c.send(id, 'export')
    await finished
    await new Promise((r) => setTimeout(r, 150))
    const d = await c.getSession(id)
    expect(d.busy).toBe(false)
    expect(d.queue.map((q) => [q.kind, q.text])).toEqual([
      ['queue', 'steer one!'],
      ['queue', 'queued one'],
    ])
    expect(state.queue.map((q) => q.text)).toEqual(['steer one!', 'queued one'])
    await expect(c.updateQueued(id, d.queue[0].id, { kind: 'steer' })).rejects.toThrow(/no turn is running/)
    // send-now while idle starts a turn with that message; the rest stays queued until the turn ends
    let state2 = state
    const second = collect(
      c,
      id,
      (e) => e.type === 'done' && (e as any).seq > state.lastSeq + 1 && !state2.busy && state2.queue.length === 0,
      async (e) => {
        state2 = applyEvent(state2, e)
        if (e.type === 'question.request') await c.answerQuestion(id, e.requestId, { skipped: true })
      },
    )
    await second.ready
    expect(await c.sendQueued(id, d.queue[1].id)).toEqual({ ok: true })
    await second.finished
    const users = state2.items.filter((i) => i.kind === 'user').map((i: any) => i.text)
    // "queued one" ran first (sent now), then the remaining item drained after it finished normally
    expect(users.slice(-2)).toEqual(['queued one', 'steer one!'])
    expect((await c.getSession(id)).queue).toEqual([])
  })
})
