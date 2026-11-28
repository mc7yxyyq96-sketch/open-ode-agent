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
  fs.writeFileSync(path.join(dir, 'math.js'), 'export const add = (a, b) => a - b\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const fixScript: MockStep[] = [
  { text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'math.js' } }] },
  { text: 'Fixing it.', toolCalls: [{ name: 'Edit', input: { file_path: 'math.js', old_string: 'a - b', new_string: 'a + b' } }] },
  { toolCalls: [{ name: 'TodoWrite', input: { todos: [{ content: 'fix add', status: 'completed' }] } }] },
  { text: 'All **done**.' },
]

async function boot(mockScript: unknown = fixScript, extra: Record<string, unknown> = {}) {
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

describe('auth and basics', () => {
  it('rejects requests without the token and with a wrong Host', async () => {
    const { s } = await boot()
    expect((await fetch(`${s.url}/api/config`)).status).toBe(401)
    expect((await fetch(`${s.url}/api/config?token=nope`)).status).toBe(401)
    expect((await fetch(`${s.url}/api/sessions/x/events`)).status).toBe(401)
    expect((await fetch(`${s.url}/api/config`, { headers: { Authorization: `Bearer ${s.token}` } })).status).toBe(200)
    expect((await fetch(`${s.url}/api/config?token=${s.token}`)).status).toBe(200)
    // CORS preflight is answered without a token
    const pre = await fetch(`${s.url}/api/config`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'GET' } })
    expect(pre.status).toBeLessThan(300)
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(s.token.length).toBeGreaterThanOrEqual(40)
  })

  it('reports providers without leaking key values', async () => {
    const { c } = await boot(fixScript, { env: { DEEPSEEK_API_KEY: 'sk-secret-value-123', ODE_MOCK_SCRIPT: 'x' } })
    const cfg = await c.config()
    const ds = cfg.providers.find((p) => p.id === 'deepseek')!
    expect(ds).toMatchObject({ available: true, keyEnv: 'DEEPSEEK_API_KEY', defaultModel: 'deepseek-flash' })
    expect(ds.models).toContain('deepseek-flash')
    expect(cfg.providers.find((p) => p.id === 'anthropic')!.available).toBe(false)
    expect(cfg.defaultProvider).toBe('mock') // a mock script never falls through to a paid provider
    expect(JSON.stringify(cfg)).not.toContain('sk-secret-value-123')
  })

  it('validates session creation', async () => {
    const { c } = await boot()
    await expect(c.createSession({ cwd: 'relative/path', provider: 'mock' })).rejects.toThrow(/absolute/)
    await expect(c.createSession({ cwd: path.join(dir, 'nope'), provider: 'mock' })).rejects.toThrow(/not a directory/)
    await expect(c.createSession({ cwd: dir, provider: 'deepseek' })).rejects.toThrow(/DEEPSEEK_API_KEY/)
    const d = await c.createSession({ cwd: dir, provider: 'mock', mode: 'plan' })
    expect(d.mode).toBe('plan')
    expect((await c.listSessions()).map((s) => s.id)).toEqual([d.meta.id])
    await expect(c.getSession('missing')).rejects.toThrow(/not found/)
  })
})

describe('SSE turn and permission flow', () => {
  it('streams a turn, waits for approval, applies the edit and persists', async () => {
    const { c } = await boot()
    const d = await c.createSession({ cwd: dir, provider: 'mock' })
    const id = d.meta.id
    let state: ChatState = emptyState()
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        state = applyEvent(state, e)
        if (e.type === 'permission.request') {
          expect(e.name).toBe('Edit')
          expect(e.preview).toContain('-')
          expect(state.items.find((i) => i.kind === 'tool' && i.name === 'Edit')).toMatchObject({ status: 'awaiting' })
          await c.answer(id, e.requestId, { decision: 'approve' })
        }
      },
    )
    await ready
    await c.send(id, 'fix add')
    await expect(c.send(id, 'again')).rejects.toThrow(/already running/)
    const events = await finished
    const types = events.map((e) => e.type)
    expect(types[0]).toBe('hello')
    expect(types).toContain('turn.start')
    expect(types).toContain('message.delta')
    expect(types).toContain('todo.update')
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    // seq increases strictly
    const seqs = events.filter((e) => e.type !== 'hello').map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a + b')

    expect(state.busy).toBe(false)
    expect(state.todos).toEqual([{ content: 'fix add', status: 'completed' }])
    const tool = state.items.find((i) => i.kind === 'tool' && i.name === 'Edit')
    expect(tool).toMatchObject({ status: 'done', permission: { decision: 'approve' } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'All **done**.' })

    // reopen: a new server instance reads the same JSONL and rebuilds the transcript
    const sessionsDir = path.join(home, 'sessions')
    const { c: c2 } = await boot(fixScript, { sessionsDir })
    const list = await c2.listSessions()
    expect(list[0]).toMatchObject({ id, title: 'fix add', cwd: dir })
    const again = await c2.getSession(id)
    const h = historyToItems(again.messages)
    expect(h.items[0]).toMatchObject({ kind: 'user', text: 'fix add' })
    expect(h.items.find((i) => i.kind === 'tool' && i.name === 'Edit')).toMatchObject({ status: 'done' })
    expect(h.todos).toHaveLength(1)
  })

  it('passes a deny reason back to the model', async () => {
    const { c } = await boot()
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        if (e.type === 'permission.request') await c.answer(id, e.requestId, { decision: 'deny', message: 'use a different approach' })
      },
    )
    await ready
    await c.send(id, 'fix add')
    const events = await finished
    expect(events.find((e) => e.type === 'permission.result')).toMatchObject({ decision: 'deny', message: 'use a different approach' })
    const r = events.find((e) => e.type === 'tool.result' && e.name === 'Edit') as any
    expect(r.isError).toBe(true)
    expect(r.output).toContain('use a different approach')
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a - b')
  })

  it('approve_always adds a session rule and reports it', async () => {
    const script: MockStep[] = [
      { toolCalls: [{ name: 'Bash', input: { command: 'echo one' } }] },
      { toolCalls: [{ name: 'Bash', input: { command: 'echo one more' } }] },
      { text: 'ok' },
    ]
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let asked = 0
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        if (e.type === 'permission.request') {
          asked++
          await c.answer(id, e.requestId, { decision: 'approve_always' })
        }
      },
    )
    await ready
    await c.send(id, 'run echo')
    const events = await finished
    expect(asked).toBe(1)
    expect((events.find((e) => e.type === 'permission.result') as any).rule).toMatch(/^Bash\(echo/)
    expect(events.filter((e) => e.type === 'tool.result').map((e: any) => e.output.trim())).toEqual(['one', 'one more'])
  })

  it('abort while an approval is pending ends the turn and frees the session', async () => {
    const { c } = await boot()
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        if (e.type === 'permission.request') expect((await c.abort(id)).wasBusy).toBe(true)
      },
    )
    await ready
    await c.send(id, 'fix add')
    const events = await finished
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
    expect((events.find((e) => e.type === 'tool.result' && e.name === 'Edit') as any).output).toMatch(/Interrupted/)
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a - b')
    expect((await c.getSession(id)).busy).toBe(false)
  })

  it('replays the running turn to a client that connects late', async () => {
    const { c } = await boot()
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const first = collect(c, id, (e) => e.type === 'permission.request')
    await first.ready
    await c.send(id, 'fix add')
    const [req] = (await first.finished).filter((e) => e.type === 'permission.request') as any[]
    // a second window connects mid-turn and still sees the pending request
    const late = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        if (e.type === 'permission.request') await c.answer(id, e.requestId, { decision: 'approve' })
      },
    )
    const events = await late.finished
    expect(events[0]).toMatchObject({ type: 'hello', busy: true })
    expect(events.find((e) => e.type === 'permission.request')).toMatchObject({ requestId: req.requestId })
    // BL-220: answering it again says it was already answered (409), not "no such request"
    await expect(c.answer(id, req.requestId, { decision: 'approve' })).rejects.toMatchObject({ status: 409, code: 'already_answered' })
    await expect(c.answer(id, 'never-asked', { decision: 'approve' })).rejects.toThrow(/no such pending/)
  })

  it('switches mode and model between turns', async () => {
    const { c } = await boot()
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    expect((await c.updateSession(id, { mode: 'acceptEdits' })).mode).toBe('acceptEdits')
    const { finished, ready } = collect(c, id, (e) => e.type === 'done')
    await ready
    await c.send(id, 'fix add')
    const events = await finished
    // acceptEdits: the edit runs without a prompt
    expect(events.some((e) => e.type === 'permission.request')).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'math.js'), 'utf8')).toContain('a + b')
    await expect(c.updateSession(id, { provider: 'openai' })).rejects.toThrow(/OPENAI_API_KEY/)
    const d = await c.updateSession(id, { model: 'other' })
    expect(d.meta.model).toBe('mock/other')
    expect(d.mode).toBe('acceptEdits')
  })
})
