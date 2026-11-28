// BL-301b: the server tells a client when the last turn was cut off by a crash (SessionDetail.interrupted),
// "Not now" closes the open tool calls, and sending a message carries on (and clears the card).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient } from '../src'
import { INTERRUPTED_RESULT, openSessionStore, type MockScript, type RunMarker } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-int-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-int-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script: MockScript = { turns: [[{ text: 'first' }], [{ text: 'again' }]] }
const dbFile = () => path.join(home, 'sessions', 'sessions.db')
const boot = async () => {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any } } as any)
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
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

/** a chat that a crash left with an unanswered Bash call (marker of a dead process) */
async function crashedChat(pid = 999999): Promise<string> {
  const a = await boot()
  const { id } = (await a.c.createSession({ cwd: dir, provider: 'mock' })).meta
  await a.s.close()
  servers.splice(servers.indexOf(a.s), 1)
  const { store } = openSessionStore({ file: dbFile(), legacyDir: path.join(home, 'sessions') })
  const marker: RunMarker = { runId: 'r1', pid, startedAt: '2026-11-05T10:00:00Z', updatedAt: '2026-11-05T10:00:05Z', userIndex: 0, step: 2, phase: 'tools', pending: ['t1'], prompt: 'run the tests' }
  store.append(
    id,
    { role: 'user', content: 'run the tests' },
    { role: 'assistant', content: [{ type: 'text', text: 'running' }, { type: 'tool-call', toolCallId: 't1', toolName: 'Bash', input: { command: 'pnpm test' } }] },
  )
  store.updateMeta(id, { run: marker })
  store.close?.()
  return id
}

describe('BL-301b Continue card (server side)', () => {
  it('a chat cut off by a crash reports what was running; a healthy chat reports nothing', async () => {
    const id = await crashedChat()
    const { c } = await boot()
    const d = await c.getSession(id)
    expect(d.busy).toBe(false)
    expect(d.interrupted).toMatchObject({ runId: 'r1', step: 2, phase: 'tools', prompt: 'run the tests', pending: [{ toolCallId: 't1', toolName: 'Bash' }] })
    const fresh = await c.createSession({ cwd: dir, provider: 'mock' })
    expect(fresh.interrupted).toBeUndefined()
  })

  it('a turn another live process owns is not a crash', async () => {
    const id = await crashedChat(process.ppid)
    const { c } = await boot()
    expect((await c.getSession(id)).interrupted).toBeUndefined()
  })

  it('"Not now" closes the open tool call and clears the card; a second call has nothing to do', async () => {
    const id = await crashedChat()
    const { c } = await boot()
    expect(await c.dismissInterrupted(id)).toEqual({ ok: true, dismissed: true })
    const d = await c.getSession(id)
    expect(d.interrupted).toBeUndefined()
    expect(d.meta.run).toBeUndefined()
    const last = d.messages[d.messages.length - 1] as any
    expect(last.role).toBe('tool')
    expect(JSON.stringify(last)).toContain(INTERRUPTED_RESULT.slice(0, 30))
    expect(await c.dismissInterrupted(id)).toEqual({ ok: true, dismissed: false })
  })

  it('sending "continue" runs the turn on a repaired history and the card is gone afterwards', async () => {
    const id = await crashedChat()
    const { c } = await boot()
    await c.send(id, 'Continue the unfinished work from where you were interrupted.')
    await waitFor(async () => {
      const d = await c.getSession(id)
      return !d.busy && d.messages.some((m) => m.role === 'assistant' && JSON.stringify(m).includes('again')) ? d : undefined
    })
    const d = await c.getSession(id)
    expect(d.interrupted).toBeUndefined()
    expect(d.meta.run).toBeUndefined()
    // the orphan call got its "Interrupted" result before the new user message
    const i = d.messages.findIndex((m) => m.role === 'tool' && JSON.stringify(m).includes('Interrupted'))
    expect(i).toBeGreaterThan(0)
    expect(d.messages[i + 1]!.role).toBe('user')
  })

  it('BL-301b: a turn the model connection gave up on (after its resume waits) reports cause model + the error', async () => {
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ stream: { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 1, resumeDelayMs: 5 } }))
    const drop: MockScript = { turns: [[{ text: 'looking', toolCalls: [{ name: 'Glob', input: { pattern: '*' } }] }, { text: 'never', dropConnection: 99 }], [{ text: 'back again' }]] }
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: drop as any } } as any)
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    await c.send(id, 'list the files')
    const d = await waitFor(async () => {
      const x = await c.getSession(id)
      return !x.busy && x.interrupted ? x : undefined
    })
    expect(d.interrupted).toMatchObject({ cause: 'model', step: 1, pending: [], prompt: 'list the files' })
    expect(d.interrupted!.error).toMatch(/Connection dropped/)
    expect(await c.dismissInterrupted(id)).toEqual({ ok: true, dismissed: true })
    expect((await c.getSession(id)).interrupted).toBeUndefined()
  })

  it('dismissing a chat that was never cut off does nothing; unknown chat is a 404', async () => {
    const { c } = await boot()
    const fresh = await c.createSession({ cwd: dir, provider: 'mock' })
    expect(await c.dismissInterrupted(fresh.meta.id)).toEqual({ ok: true, dismissed: false })
    await expect(c.dismissInterrupted('nope')).rejects.toThrow()
  })
})
