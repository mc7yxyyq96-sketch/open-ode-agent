// BL-115c slice 3: auto-continue after background helpers finish (server + client state)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, historyToItems, parseAutoContinue, type ChatState } from '../src'
import { helperContinueText, type MockScript } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ac-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ac-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script: MockScript = {
  turns: [
    [{ text: 'Starting a helper.', toolCalls: [{ name: 'Task', input: { description: 'Write notes', prompt: 'write notes', subagent_type: 'build', run_in_background: true } }] }, { text: 'It is running.' }],
    [{ text: 'The helper wrote notes.md.' }],
  ],
  subagents: [{ match: 'write notes', steps: [{ toolCalls: [{ name: 'Write', input: { file_path: 'notes.md', content: 'hi\n' } }] }, { text: 'wrote notes.md' }] }],
}

async function waitFor<T>(f: () => Promise<T | undefined> | T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

async function run(auto: boolean) {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50, helperContinueDelayMs: 0 })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  expect(await c.helperSettings()).toEqual({ autoContinue: false })
  if (auto) expect(await c.setHelperAutoContinue(true)).toEqual({ autoContinue: true })
  const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
  let state: ChatState = emptyState()
  const events: WireEvent[] = []
  const sub = c.subscribe(id, (e) => {
    events.push(e)
    state = applyEvent(state, e)
  })
  sub.done.catch(() => {})
  await waitFor(() => events.some((e) => e.type === 'hello'))
  await c.send(id, 'go')
  const ask = await waitFor(() => events.find((e): e is Extract<WireEvent, { type: 'permission.request' }> => e.type === 'permission.request'))
  await waitFor(() => events.some((e) => e.type === 'done' && !(e as any).agent))
  await c.answer(id, ask.requestId, { decision: 'approve' })
  await waitFor(async () => (await c.helpers(id)).find((h) => h.status === 'done'))
  return { c, id, events, state: () => state, sub }
}

describe('BL-115c auto-continue over the server', () => {
  it('on: an idle chat picks up the finished helper on its own, shown as a slim line', async () => {
    const r = await run(true)
    await waitFor(() => r.events.filter((e) => e.type === 'done' && !(e as any).agent).length === 2)
    expect(r.events.find((e) => e.type === 'helpers.continue')).toMatchObject({ action: 'started', helpers: ['h-1'] })
    const start = r.events.filter((e): e is Extract<WireEvent, { type: 'turn.start' }> => e.type === 'turn.start')[1]!
    expect(parseAutoContinue(start.text)).toEqual(['h-1'])
    const st = r.state()
    expect(st.items.filter((it) => it.kind === 'user').map((it) => (it as any).text)).toEqual(['go'])
    expect(st.items.find((it) => it.kind === 'auto-continue')).toMatchObject({ helpers: ['h-1'] })
    expect(st.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'The helper wrote notes.md.' })
    // the report went in as the hidden note of that turn; a replay draws the same line
    const detail = await r.c.getSession(r.id)
    const msgs = JSON.stringify(detail.messages)
    expect(msgs).toContain('[background helper h-1 (build: Write notes) done')
    const replay = historyToItems(detail.messages as any).items
    expect(replay.filter((it) => it.kind === 'auto-continue')).toHaveLength(1)
    expect(replay.some((it) => it.kind === 'user' && /auto-continue/.test((it as any).text))).toBe(false)
    // only once
    await new Promise((res) => setTimeout(res, 150))
    expect(r.events.filter((e) => e.type === 'helpers.continue')).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8')).helpers).toEqual({ autoContinue: true })
    r.sub.close()
  })

  it('off (default): the report waits for the next message', async () => {
    const r = await run(false)
    await new Promise((res) => setTimeout(res, 200))
    expect(r.events.filter((e) => e.type === 'done' && !(e as any).agent)).toHaveLength(1)
    expect(r.events.some((e) => e.type === 'helpers.continue')).toBe(false)
    expect((await r.c.getSession(r.id)).busy).toBe(false)
    r.sub.close()
  })

  it('settings route checks its input', async () => {
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const res = await fetch(`${s.url}/api/helpers/settings`, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ autoContinue: 'yes' }) })
    expect(res.status).toBe(400)
  })

  it('client parser mirrors core (drift)', () => {
    for (const ids of [['h-1'], ['h-2', 'h-10', 'h-3']]) expect(parseAutoContinue(helperContinueText(ids))).toEqual(ids)
    expect(parseAutoContinue('[auto-continue] hello')).toBeUndefined()
    // a skip notice draws its own line
    const st = applyEvent(emptyState(), { type: 'helpers.continue', action: 'limit', helpers: ['h-4'] } as any)
    expect(st.items).toMatchObject([{ kind: 'auto-continue', helpers: ['h-4'], skipped: 'limit' }])
    expect(applyEvent(emptyState(), { type: 'helpers.continue', action: 'started', helpers: ['h-4'] } as any).items).toEqual([])
  })
})
