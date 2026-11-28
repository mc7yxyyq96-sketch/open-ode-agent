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


const questions = [
  { header: 'Format', question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON' }] },
  { question: 'Anything else?' },
]
const askScript: MockStep[] = [{ text: 'One thing first.', toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] }, { text: 'Done.' }]

describe('AskUserQuestion over the server', () => {
  it('question.request → POST answer → result; bad replies are 400; history rebuilds the answer', async () => {
    const { c } = await boot(askScript)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        state = applyEvent(state, e)
        if (e.type === 'question.request') {
          expect(state.items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'awaiting', question: { requestId: e.requestId, questions } })
          // detail exposes nothing secret; unknown id → 404, wrong shape → 400
          await expect(c.answerQuestion(id, 'nope', { skipped: true })).rejects.toThrow(/no such pending question/)
          await expect(c.answerQuestion(id, e.requestId, { answers: [{ selected: ['XML'] }, { selected: [], text: 'x' }] })).rejects.toThrow(/not one of the options/)
          await expect(c.answerQuestion(id, e.requestId, null as any)).rejects.toThrow(/reply must be an object/)
          await c.answerQuestion(id, e.requestId, { answers: [{ selected: ['JSON'] }, { selected: [], text: 'gzip it' }] })
        }
      },
    )
    await ready
    await c.send(id, 'export')
    const events = await finished
    expect(events.map((e) => e.type)).toContain('question.result')
    const tool = state.items.find((i) => i.kind === 'tool')
    expect(tool).toMatchObject({ status: 'done', question: { reply: { answers: [{ selected: ['JSON'] }, { selected: [], text: 'gzip it' }] } } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'Done.' })

    const h = historyToItems((await c.getSession(id)).messages)
    expect(h.items.find((i) => i.kind === 'tool')).toMatchObject({
      status: 'done',
      question: { questions, reply: { answers: [{ selected: ['JSON'] }, { selected: [], text: 'gzip it' }] } },
    })
  })

  it('stopping while a question waits marks it interrupted', async () => {
    const { c } = await boot(askScript)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        state = applyEvent(state, e)
        if (e.type === 'question.request') await c.abort(id)
      },
    )
    await ready
    await c.send(id, 'export')
    await finished
    expect(state.items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'denied', question: { aborted: true } })
    const h = historyToItems((await c.getSession(id)).messages)
    expect(h.items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'denied', question: { aborted: true } })
  })
})
