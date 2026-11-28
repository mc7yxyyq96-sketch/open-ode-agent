import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient } from '../src'
import { helperStorePath, loadHelperSnapshot, saveHelperSnapshot, type MockScript } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hps-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hps-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const bg = (description: string, prompt: string) => ({ name: 'Task', input: { description, prompt, subagent_type: 'build', run_in_background: true } })
const script: MockScript = {
  turns: [[{ toolCalls: [bg('Slow look', 'slow look')] }, { text: 'Started.' }], [{ text: 'Noted what happened.' }], [{ text: 'ok' }]],
  subagents: [{ match: 'slow look', steps: [{ toolCalls: [{ name: 'Bash', input: { command: 'sleep 5' } }] }, { text: 'never' }] }],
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

const boot = async () => {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, helperSaveDelayMs: 10 } as any)
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}

describe('background helpers survive a restart of the server', () => {
  it('closing Open Ode Agent stops a running helper as "closed"; after a restart the chat shows it and the model is told once', async () => {
    const a = await boot()
    const { id } = (await a.c.createSession({ cwd: dir, provider: 'mock' })).meta
    await a.c.setHelperAutoContinue(true)
    const ev: WireEvent[] = []
    const sub = a.c.subscribe(id, (e) => void ev.push(e))
    sub.done.catch(() => {})
    await waitFor(() => ev.some((e) => e.type === 'hello'))
    await a.c.send(id, 'go')
    await waitFor(async () => (await a.c.helpers(id)).find((h) => h.status === 'running'))
    // the start is on disk already
    expect(loadHelperSnapshot(home, id)!.helpers[0]!.info.status).toBe('running')
    sub.close()
    await a.s.close()
    servers.splice(servers.indexOf(a.s), 1)
    expect(loadHelperSnapshot(home, id)!.helpers[0]!.info).toMatchObject({ id: 'h-1', status: 'stopped', interrupted: 'quit' })

    const b = await boot()
    const hs = await b.c.helpers(id)
    expect(hs).toHaveLength(1)
    expect(hs[0]).toMatchObject({ id: 'h-1', status: 'stopped', interrupted: 'quit', restored: true, description: 'Slow look' })
    const ev2: WireEvent[] = []
    const sub2 = b.c.subscribe(id, (e) => void ev2.push(e))
    sub2.done.catch(() => {})
    await waitFor(() => ev2.some((e) => e.type === 'hello'))
    // no automatic turn on a restart, even with auto-continue on
    expect((await b.c.helperSettings()).autoContinue).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(ev2.some((e) => e.type === 'turn.start')).toBe(false)
    await b.c.send(id, 'what happened to the helper?')
    await waitFor(() => ev2.some((e) => e.type === 'done' && !(e as any).agent))
    const saved = loadHelperSnapshot(home, id)!
    expect(saved.helpers[0]!.noticed).toBe(true)
    sub2.close()
  })

  it('a chat whose helper was still running when Open Ode Agent ended unexpectedly shows it as cut off, with its text so far; deleting the chat removes the record', async () => {
    const a = await boot()
    const { id } = (await a.c.createSession({ cwd: dir, provider: 'mock' })).meta
    await a.s.close()
    servers.splice(servers.indexOf(a.s), 1)
    // what a crash leaves behind: the last save, with the helper still running
    saveHelperSnapshot(home, id, {
      version: 1,
      savedAt: '2026-10-31T11:00:00.000Z',
      next: 2,
      helpers: [
        { info: { id: 'h-1', agentId: 'x1', role: 'explore', description: 'Done earlier', status: 'done', startedAt: '2026-10-31T10:00:00.000Z', endedAt: '2026-10-31T10:02:00.000Z', steps: 2, toolCalls: 1, inputTokens: 0, outputTokens: 0, steers: 0, report: 'all good' } as any, noticed: true },
        { info: { id: 'h-2', agentId: 'x2', role: 'build', description: 'Was running', status: 'running', startedAt: '2026-10-31T10:50:00.000Z', steps: 3, toolCalls: 2, inputTokens: 0, outputTokens: 0, steers: 0, activity: 'Editing a.ts' } as any, noticed: false, lastText: 'Edited a.ts; b.ts next.' },
      ],
    })
    const b = await boot()
    const hs = await b.c.helpers(id)
    expect(hs.map((h) => [h.id, h.status, h.interrupted ?? null, h.restored])).toEqual([
      ['h-1', 'done', null, true],
      ['h-2', 'stopped', 'crash', true],
    ])
    expect(hs[1]).toMatchObject({ report: 'Edited a.ts; b.ts next.', endedAt: '2026-10-31T11:00:00.000Z' })
    expect(fs.existsSync(helperStorePath(home, id)!)).toBe(true)
    await b.c.deleteSession(id)
    expect(fs.existsSync(helperStorePath(home, id)!)).toBe(false)
  })
})
