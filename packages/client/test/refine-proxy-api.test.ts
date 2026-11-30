import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
async function boot(home: string, script: unknown, env: NodeJS.ProcessEnv = {}) {
  const s = await startServer({ home, env: { ...process.env, ODE_HOME: path.join(home, '.ode'), ODE_MANAGED_POLICY: path.join(home, 'no-policy.json'), ODE_MOCK_SCRIPT: 'inline', ...env }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent[]>((resolve) => {
    const events: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) (sub.close(), resolve(events))
    })
  })
}
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)
const RULE = { kind: 'rule', title: 'Typecheck before tests', text: 'Run pnpm typecheck before pnpm test.', scope: 'project' }

describe('/refine over the API', () => {
  it('queues candidates that need a second chat and approval', async () => {
    const home = tmp('refine-api-home-')
    const dir = tmp('refine-api-')
    const c = await boot(home, { turns: [[{ text: 'Done.' }]], refine: JSON.stringify({ proposals: [RULE] }) })
    const chat = async () => {
      const s = await c.createSession({ cwd: dir, provider: 'mock' })
      const done = until(c, s.meta.id, 'done')
      await c.send(s.meta.id, 'fix the build')
      await done
      return s.meta.id
    }
    const a = await chat()
    const r = await c.refine(a, { note: 'tests' })
    expect(r.items).toHaveLength(1)
    expect(r.items[0]).toMatchObject({ title: 'Typecheck before tests', status: 'candidate', runs: 1, ready: false, created: true })
    const list = await c.experience(dir)
    expect(list.items[0]).toMatchObject({ origin: 'refine', status: 'candidate' })
    expect(await fail(c.promoteExperience(r.items[0]!.id))).toMatch(/Not ready/)
    const b = await chat()
    const r2 = await c.refine(b)
    expect(r2.items[0]).toMatchObject({ runs: 2, ready: true, status: 'candidate', created: false })
    expect((await c.promoteExperience(r2.items[0]!.id)).item.status).toBe('active')
    expect((await c.rollbackExperience(r2.items[0]!.id)).item.status).toBe('candidate')
  })

  it('settings: hint off by default; switched off refine answers 403', async () => {
    const home = tmp('refine-api-home-')
    const dir = tmp('refine-api-')
    const c = await boot(home, { turns: [[{ text: 'ok' }]] })
    expect(await c.refineSettings()).toEqual({ enabled: true, autoSuggest: false, autoSuggestLocked: false })
    expect((await c.setRefineSettings({ autoSuggest: true })).autoSuggest).toBe(true)
    await c.setRefineSettings({ enabled: false })
    const s = await c.createSession({ cwd: dir, provider: 'mock' })
    expect(await fail(c.refine(s.meta.id))).toMatch(/switched off/)
  })

  it('a managed policy locks the hint off', async () => {
    const home = tmp('refine-api-home-')
    fs.writeFileSync(path.join(home, 'managed.json'), JSON.stringify({ refine: { autoSuggest: false }, proxy: { allowed: false } }))
    const c = await boot(home, { turns: [] }, { ODE_MANAGED_POLICY: path.join(home, 'managed.json') })
    expect(await c.refineSettings()).toMatchObject({ autoSuggest: false, autoSuggestLocked: true })
    expect(await fail(c.setRefineSettings({ autoSuggest: true }))).toMatch(/administrator/)
    expect(await fail(c.setProxy({ enabled: true }))).toMatch(/administrator/)
  })
})

describe('local proxy switch over the API', () => {
  it('is off by default; switched on it serves on 127.0.0.1 with a token', async () => {
    const home = tmp('proxy-api-home-')
    const c = await boot(home, { turns: [[{ text: 'proxied answer' }]] })
    const off = await c.proxy()
    expect(off).toMatchObject({ enabled: false, running: false, allowed: true })
    expect(off.token).toBeUndefined()
    const port = 20000 + Math.floor(Math.random() * 20000)
    const on = await c.setProxy({ enabled: true, port })
    expect(on).toMatchObject({ enabled: true, running: true, url: `http://127.0.0.1:${port}/v1` })
    const unauth = await fetch(`${on.url}/chat/completions`, { method: 'POST', body: '{}' })
    expect(unauth.status).toBe(401)
    const res = await fetch(`${on.url}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${on.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'mock/scripted', messages: [{ role: 'user', content: 'hi' }] }) })
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).choices[0].message.content).toBe('proxied answer')
    const again = await c.setProxy({ enabled: false })
    expect(again.running).toBe(false)
  })
})
