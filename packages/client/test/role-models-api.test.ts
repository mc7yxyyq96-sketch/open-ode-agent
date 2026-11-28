import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, } from '../src'
import { ScriptedMockModel, type MockScript, type ModelOptions } from '@ode/core'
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

const wait = (c: AgentClient, id: string) => collect(c, id, (e) => e.type === 'done')

describe('BL-051 per-session and per-role models over the server', () => {
  it('two sessions on two mock models run in parallel; switching one leaves the other alone', async () => {
    const mockScript: MockScript = { turns: [[{ text: 'one' }], [{ text: 'two' }]] }
    // record which model every request of every session goes to
    const calls: Array<{ id: string; text: string }> = []
    const createModel = (o: ModelOptions) => {
      const m = new ScriptedMockModel(mockScript, { modelId: o.model, chunkDelayMs: 15 })
      const inner = m.doStream.bind(m)
      m.doStream = async (opts: any) => {
        const last = [...opts.prompt].reverse().find((x: any) => x.role === 'user')
        calls.push({ id: `mock/${o.model}`, text: JSON.stringify(last?.content ?? '') })
        return inner(opts)
      }
      return { model: m, id: `mock/${o.model}` }
    }
    const { c } = await boot(mockScript, { createModel })
    const a = (await c.createSession({ cwd: dir, provider: 'mock', model: 'alpha' })).meta.id
    const b = (await c.createSession({ cwd: dir, provider: 'mock', model: 'beta' })).meta.id
    const wa = wait(c, a)
    const wb = wait(c, b)
    await Promise.all([wa.ready, wb.ready])
    await Promise.all([c.send(a, 'hi a'), c.send(b, 'hi b')])
    // both are busy at once; a model switch in a running session is refused, never applied to the other
    expect((await c.getSession(a)).busy && (await c.getSession(b)).busy).toBe(true)
    await expect(c.updateSession(a, { model: 'gamma' })).rejects.toMatchObject({ status: 409 })
    await Promise.all([wa.finished, wb.finished])
    await c.updateSession(a, { model: 'gamma' })
    expect((await c.getSession(a)).meta.model).toBe('mock/gamma')
    expect((await c.getSession(b)).meta.model).toBe('mock/beta')
    const wa2 = wait(c, a)
    const wb2 = wait(c, b)
    await Promise.all([wa2.ready, wb2.ready])
    await Promise.all([c.send(a, 'again a'), c.send(b, 'again b')])
    await Promise.all([wa2.finished, wb2.finished])
    const to = (needle: string) => calls.filter((x) => x.text.includes(needle)).map((x) => x.id)
    expect(to('hi a')).toEqual(['mock/alpha'])
    expect(to('hi b')).toEqual(['mock/beta'])
    expect(to('again a')).toEqual(['mock/gamma'])
    expect(to('again b')).toEqual(['mock/beta'])
  })

  it('Settings → Sub-agents: PUT pins a role model, GET /api/roles shows it, the next Task uses it; reset and inherit work', async () => {
    const script: MockScript = {
      turns: [
        [{ toolCalls: [{ name: 'Task', input: { description: 'Look', prompt: 'find answer', subagent_type: 'explore' } }] }, { text: 'done 1' }],
        [{ toolCalls: [{ name: 'Task', input: { description: 'Look', prompt: 'find answer', subagent_type: 'explore', model: 'mock/asked' } }] }, { text: 'done 2' }],
      ],
      subagents: [{ match: 'find answer', steps: [{ text: 'answer lives in app.ts' }] }],
    }
    const { c } = await boot(script)
    const id = (await c.createSession({ cwd: dir, provider: 'mock', model: 'main' })).meta.id
    let roles = await c.roles(dir)
    expect(roles.settingsFile).toBe(path.join(home, '.ode', 'settings.json'))
    expect(roles.roles.find((r) => r.name === 'explore')).toMatchObject({ modelSource: 'main' })

    expect(await c.setRoleModel('explore', 'mock/fast')).toMatchObject({ role: 'explore', model: 'mock/fast' })
    roles = await c.roles(dir)
    expect(roles.roles.find((r) => r.name === 'explore')).toMatchObject({ pinned: 'mock/fast', modelSource: 'settings' })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ agentModels: { explore: 'mock/fast' } })

    const starts: string[] = []
    const w1 = collect(c, id, (e) => e.type === 'done', (e) => void (e.type === 'subagent.start' && starts.push((e as any).model)))
    await w1.ready
    await c.send(id, 'go')
    await w1.finished
    // the user's choice beats the model the parent asked for
    await c.setRoleModel('explore', 'inherit')
    const w2 = collect(c, id, (e) => e.type === 'done', (e) => void (e.type === 'subagent.start' && starts.push((e as any).model)))
    await w2.ready
    await c.send(id, 'again')
    await w2.finished
    expect(starts).toEqual(['mock/fast', 'mock/main'])

    expect(await c.setRoleModel('explore', null)).toMatchObject({ model: null, agentModels: {} })
    expect((await c.roles(dir)).roles.find((r) => r.name === 'explore')!.pinned).toBeUndefined()
    await expect(c.setRoleModel('explore', 'nosuch/x')).rejects.toMatchObject({ status: 400 })
    await expect(c.setRoleModel('explore', 'conn:missing/x')).rejects.toMatchObject({ status: 400 })
    await expect(c.setRoleModel('Bad Name', 'mock/x')).rejects.toMatchObject({ status: 400 })
    await expect(c.setRoleModel('explore', '  ')).rejects.toMatchObject({ status: 400 })
  })
})
