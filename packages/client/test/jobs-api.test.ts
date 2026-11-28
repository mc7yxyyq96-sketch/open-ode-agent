import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, type ChatState } from '../src'
import type { MockStep } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-jobs-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-jobs-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(mockScript: MockStep[]) {
  const s = await startServer({
    home,
    sessionsDir: path.join(home, 'sessions'),
    skillDirs: [],
    env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: mockScript as any },
    heartbeatMs: 50,
  })
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (f: () => boolean | Promise<boolean>, ms = 5000) => {
  const t = Date.now()
  while (!(await f())) {
    if (Date.now() - t > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const script: MockStep[] = [
  { text: 'Starting it.', toolCalls: [{ name: 'Bash', input: { command: 'echo up; while true; do echo tick; sleep 0.1; done', run_in_background: true, description: 'ticker' } }] },
  { text: 'It is running.' },
]

describe('background jobs over the server', () => {
  it('lists, streams, pages and kills jobs; they survive a model switch and die with the session', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta
    let state: ChatState = emptyState()
    const events: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      state = applyEvent(state, e)
    })
    await until(() => events.some((e) => e.type === 'hello'))
    await c.send(id, 'start a ticker')
    await until(() => events.some((e) => e.type === 'done'))
    // the turn ended; the job keeps running and keeps streaming
    await until(() => state.jobs[0]?.tail.split('tick').length > 4)
    expect(state.jobs).toHaveLength(1)
    expect(state.jobs[0]).toMatchObject({ id: 'bg-1', status: 'running', description: 'ticker', cwd: dir })
    const live = events.filter((e) => e.type === 'jobs.updated')
    // output is coalesced, not one event per line
    expect(live.length).toBeLessThan(30)

    const d = await c.getSession(id)
    expect(d.jobs.map((j) => j.id)).toEqual(['bg-1'])
    const list = await c.jobs(id)
    expect(list[0].status).toBe('running')
    const out = await c.jobOutput(id, 'bg-1')
    expect(out.output.startsWith('up\ntick\n')).toBe(true)
    expect(out.next).toBe(out.output.length)
    await until(async () => (await c.jobOutput(id, 'bg-1', out.next)).output.includes('tick'))
    await expect(c.jobOutput(id, 'nope')).rejects.toThrow(/no such job/)
    await expect(c.killJob(id, 'nope')).rejects.toThrow(/no such job/)

    // switching the model rebuilds the core session; the job stays
    await c.updateSession(id, { model: 'mock-2' })
    expect((await c.jobs(id)).map((j) => j.status)).toEqual(['running'])

    const killed = await c.killJob(id, 'bg-1')
    expect(killed.status).toBe('killed')
    await until(() => state.jobs[0]?.status === 'killed')
    sub.close()
  })

  it('deleting the session kills its jobs', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta
    await c.send(id, 'start')
    await until(async () => (await c.getSession(id)).busy === false && (await c.jobs(id)).length === 1)
    const pid = (await c.jobs(id))[0].pid!
    expect(alive(pid)).toBe(true)
    await c.deleteSession(id)
    await until(() => !alive(pid))
  })
})
