import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// BL-190: a chat keeps its own lessons (experience) switch next to its memory switch, over the API

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function boot(home: string, script: unknown) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return { c: new AgentClient(s.url, s.token), s }
}
function until(c: AgentClient, id: string, type: string) {
  const events: WireEvent[] = []
  return new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)
const propose = [{ toolCalls: [{ name: 'ProposeExperience', input: { kind: 'rule', title: 'Typecheck first', text: 'Run pnpm typecheck before pnpm test.' } }] }, { text: 'ok' }]

describe('a chat’s own lessons switch over the API (BL-190)', () => {
  it('creates, switches and resets lessons per chat; memory off blocks them; the switch survives a restart', async () => {
    const home = tmp('learn-api-home-')
    const dir = tmp('learn-api-')
    let { c, s } = await boot(home, { turns: [propose, propose] })
    const a = await c.createSession({ cwd: dir, provider: 'mock' })
    const id = a.meta.id
    expect(a.experience).toBe(true)
    expect(a.experienceOverride).toBeUndefined()
    expect(a.experienceBlockedByMemory).toBeUndefined()

    // lessons off for this chat: ProposeExperience is not offered
    await c.setChatLearning(id, { experience: false })
    let d = await c.getSession(id)
    expect(d).toMatchObject({ experience: false, experienceOverride: false, memory: true })
    expect(d.meta.experience).toBe(false)
    let done = until(c, id, 'done')
    await c.send(id, 'fix it')
    let r = (await done).find((e) => e.type === 'tool.result') as any
    expect(r).toMatchObject({ name: 'ProposeExperience', isError: true, output: 'Unknown tool: ProposeExperience' })

    expect(await fail(c.updateSession(id, { experience: 'yes' as any }))).toMatch(/experience must be true, false or null/)
    expect(await fail(c.createSession({ cwd: dir, provider: 'mock', experience: 'no' as any }))).toMatch(/experience must be true or false/)

    // memory off blocks lessons even when the chat's lessons switch says on
    await c.setChatLearning(id, { experience: true, memory: false })
    d = await c.getSession(id)
    expect(d).toMatchObject({ memory: false, experience: false, experienceOverride: true, experienceBlockedByMemory: true })

    // back to the settings; the setting off turns lessons off for chats without their own switch
    await c.setChatLearning(id, { experience: null, memory: null })
    d = await c.getSession(id)
    expect(d.experience).toBe(true)
    expect(d.experienceOverride).toBeUndefined()
    expect(d.meta.experience).toBeUndefined()
    await c.setExperienceEnabled(false)
    const b = await c.createSession({ cwd: dir, provider: 'mock' })
    expect(b.experience).toBe(false)
    const on = await c.createSession({ cwd: dir, provider: 'mock', experience: true })
    expect(on).toMatchObject({ experience: true, experienceOverride: true })
    expect(on.meta.experience).toBe(true)

    // a restart reads the chat's switch from the saved chat
    await s.close()
    servers.splice(servers.indexOf(s), 1)
    ;({ c, s } = await boot(home, { turns: [propose] }))
    d = await c.getSession(on.meta.id)
    expect(d).toMatchObject({ experience: true, experienceOverride: true })
    done = until(c, on.meta.id, 'done')
    await c.send(on.meta.id, 'again')
    r = (await done).find((e) => e.type === 'tool.result') as any
    expect(r).toMatchObject({ name: 'ProposeExperience', isError: false })
    expect(r.output).toMatch(/^Staged: rule "Typecheck first"/)

    // a fork keeps the switch
    const f = await c.fork(on.meta.id, {})
    expect(f.session.experienceOverride).toBe(true)
    expect((await c.getSession(f.session.meta.id)).experienceOverride).toBe(true)
  })
})
