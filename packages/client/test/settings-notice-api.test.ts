import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, emptyState } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

function next(c: AgentClient, id: string) {
  return new Promise<WireEvent>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      if (e.type === 'session.updated') {
        sub.close()
        resolve(e)
      }
    })
  })
}

// BL-104: session.updated names the connection, so clients never show `conn:<id>`
describe('session.updated providerLabel', () => {
  it('carries the saved connection name (current name after a rename) and none for plain built-ins', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-home-'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-proj-'))
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [{ text: 'mock' }] } as any, heartbeatMs: 50, connectionKeys: new Map(), usageLog: false })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const { connection: k } = await c.addConnection({ preset: 'ollama', name: 'Home box', baseURL: 'http://127.0.0.1:9/v1', models: [{ id: 'qwen-a', enabled: true }, { id: 'qwen-b', enabled: true }] })
    const d = await c.createSession({ cwd: dir, provider: 'mock' })

    let ev = next(c, d.meta.id)
    await c.updateSession(d.meta.id, { provider: `conn:${k.id}` as any, model: 'qwen-a' })
    let e = (await ev) as any
    expect(e).toMatchObject({ type: 'session.updated', model: `conn:${k.id}/qwen-a`, providerLabel: 'Home box' })

    let st = applyEvent({ ...emptyState(), settings: { mode: 'default', provider: 'mock', model: 'scripted' } }, e)
    expect(st.items.at(-1)).toMatchObject({ kind: 'notice', text: 'Model: scripted · Mock → qwen-a · Home box' })

    await c.updateConnection(k.id, { name: 'Studio' })
    ev = next(c, d.meta.id)
    await c.updateSession(d.meta.id, { provider: `conn:${k.id}` as any, model: 'qwen-b' })
    e = await ev
    expect(e.providerLabel).toBe('Studio')

    ev = next(c, d.meta.id)
    await c.updateSession(d.meta.id, { provider: 'mock' })
    e = await ev
    expect(e.model).toBe('mock/scripted')
    expect('providerLabel' in e).toBe(false)
  })
})
