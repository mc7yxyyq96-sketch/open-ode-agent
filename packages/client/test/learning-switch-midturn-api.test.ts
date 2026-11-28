import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addMemory } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// BL-202: PATCH memory / experience while a turn runs reaches the running chat before its next step

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
function collect(c: AgentClient, id: string) {
  const events: WireEvent[] = []
  const done = new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === 'done') {
        sub.close()
        resolve()
      }
    })
  })
  return { events, done }
}

describe('BL-202 switch memory / lessons mid-turn over the API', () => {
  it('memory off during a turn: accepted (no 409), pending until the next step, then learning.switched + session.updated', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lsw-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lsw-ws-'))
    fs.writeFileSync(path.join(ws, 'README.md'), '# hi\n')
    addMemory(home, { text: 'Use pnpm, not npm' })
    const script = { turns: [[{ text: 'looking around '.repeat(30), toolCalls: [{ name: 'Glob', input: { pattern: '*.md' } }] }, { text: 'done' }]] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, mockChunkDelayMs: 15 }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const d = await c.createSession({ cwd: ws, provider: 'mock', mode: 'auto' })
    expect(d.memory).toBe(true)
    const { events, done } = collect(c, d.meta.id)
    await c.send(d.meta.id, 'go')
    await new Promise((r) => setTimeout(r, 80))
    const mid = await c.updateSession(d.meta.id, { memory: false })
    expect(mid.busy).toBe(true)
    expect(mid.memory).toBe(false)
    expect(mid.experience).toBe(false)
    expect(mid.learningPending).toBe(true)
    expect(mid.meta.memory).toBe(false)
    await done
    const sw = events.find((e) => e.type === 'learning.switched') as Extract<WireEvent, { type: 'learning.switched' }>
    expect(sw).toMatchObject({ memory: false, experience: false, changed: ['memory', 'experience'], memories: 0, lessons: 0 })
    const iSw = events.indexOf(sw)
    const after = events.slice(iSw + 1).find((e) => e.type === 'session.updated') as Extract<WireEvent, { type: 'session.updated' }>
    expect(after).toMatchObject({ memory: false, experience: false })
    expect(after.learningPending).toBeUndefined()
    // the PATCH's own settings event said it was still waiting
    const before = events.slice(0, iSw).filter((e) => e.type === 'session.updated') as Array<Extract<WireEvent, { type: 'session.updated' }>>
    expect(before.at(-1)).toMatchObject({ memory: false, learningPending: true })
    const end = await c.getSession(d.meta.id)
    expect(end.learningPending).toBeUndefined()
    expect(end.memory).toBe(false)
    expect(end.memoryOverride).toBe(false)
  })

  it('lessons back to "follow the setting" mid-turn uses the setting; bad values are still 400', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lsw-home-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lsw-ws-'))
    const script = { turns: [[{ text: 'slow '.repeat(40), toolCalls: [{ name: 'Glob', input: { pattern: '*' } }] }, { text: 'done' }]] }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, mockChunkDelayMs: 15 }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const d = await c.createSession({ cwd: ws, provider: 'mock', mode: 'auto' })
    await c.updateSession(d.meta.id, { experience: false })
    expect((await c.getSession(d.meta.id)).experience).toBe(false)
    const { events, done } = collect(c, d.meta.id)
    await c.send(d.meta.id, 'go')
    await new Promise((r) => setTimeout(r, 80))
    await expect(c.updateSession(d.meta.id, { experience: 'yes' as any })).rejects.toThrow(/true, false or null/)
    const mid = await c.updateSession(d.meta.id, { experience: null })
    expect(mid.experience).toBe(true)
    expect(mid.experienceOverride).toBeUndefined()
    await done
    expect(events.find((e) => e.type === 'learning.switched')).toMatchObject({ memory: true, experience: true, changed: ['experience'] })
  })
})
