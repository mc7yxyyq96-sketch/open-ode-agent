// BL-246: "Don't remember this message" over the server, the phone gateway and in the phone page
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MockStep } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentClient, applyEvent, emptyState, historyToItems, type ChatState } from '../src'


let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-nr-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(home, { recursive: true, force: true })
})

async function boot(mockScript: unknown, remote = false) {
  const s = await startServer({
    home,
    sessionsDir: path.join(home, 'sessions'),
    skillDirs: [],
    env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: mockScript as any },
    heartbeatMs: 50,
    ...(remote ? { remote: { hostname: '127.0.0.1', addresses: () => ['127.0.0.1'], defaultPort: 0, machine: 'test-box' } } : {}),
  })
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}
function collect(c: AgentClient, id: string, until: (e: WireEvent) => boolean, on?: (e: WireEvent) => void | Promise<void>) {
  const events: WireEvent[] = []
  const finished = new Promise<WireEvent[]>((resolve, reject) => {
    const sub = c.subscribe(id, async (e) => {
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
const script: MockStep[] = [{ text: 'One thing first.', toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] }, { text: 'Done.' }]

describe('BL-246 over the server', () => {
  it('a message sent with the switch on is tagged live and in the saved chat; queued ones keep the switch until they run', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: home, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    let dones = 0
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done' && ++dones === 3,
      async (e) => {
        state = applyEvent(state, e)
        if (e.type !== 'question.request') return
        const q = await c.send(id, 'Always use 2 spaces', 'queue', undefined, { remember: false })
        expect(q.pending).toMatchObject({ kind: 'queue', remember: false })
        const w = await c.send(id, "use tabs, don't remember this", 'queue')
        expect(w.pending!.remember).toBeUndefined()
        await c.answerQuestion(id, e.requestId, { answers: [{ selected: ['CSV'] }] })
      },
    )
    await ready
    await c.send(id, 'export', undefined, undefined, { remember: false })
    const events = await finished
    expect(events.filter((e) => e.type === 'turn.start').map((e: any) => e.notRemembered)).toEqual(['switch', 'switch', 'words'])
    expect(state.items.filter((i) => i.kind === 'user').map((i: any) => [i.text, i.notRemembered])).toEqual([
      ['export', 'switch'],
      ['Always use 2 spaces', 'switch'],
      ["use tabs, don't remember this", 'words'],
    ])
    const d = await c.getSession(id)
    expect(d.meta.notRemembered!.map((x) => x.by)).toEqual(['switch', 'switch', 'words'])
    const h = historyToItems(d.messages, [], undefined, [], [], [], d.meta.notRemembered)
    expect(h.items.filter((i) => i.kind === 'user').map((i: any) => i.notRemembered)).toEqual(['switch', 'switch', 'words'])
    // without the saved list nothing is tagged
    expect(historyToItems(d.messages).items.some((i: any) => i.notRemembered)).toBe(false)
  })

})

