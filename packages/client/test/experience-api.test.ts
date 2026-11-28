import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// BL-083: experience store over the API — two sessions vouch for a lesson, the user approves / undoes / deletes it

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function boot(home: string, script: unknown) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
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

describe('experience over the API (BL-083)', () => {
  it('records lessons from two sessions, then approve, undo, edit, delete, restore', async () => {
    const home = tmp('exp-api-home-')
    const dir = tmp('exp-api-')
    const propose = { name: 'ProposeExperience', input: { kind: 'rule', title: 'Typecheck first', text: 'Run pnpm typecheck before pnpm test; type errors make tests fail late.' } }
    const c = await boot(home, { turns: [[{ toolCalls: [propose] }, { text: 'Done.' }]] })
    const run = async () => {
      const s = await c.createSession({ cwd: dir, provider: 'mock' })
      const done = until(c, s.meta.id, 'done')
      await c.send(s.meta.id, 'fix it')
      return { id: s.meta.id, ev: await done }
    }
    const first = await run()
    const recd = first.ev.find((e) => e.type === 'experience.recorded') as any
    expect(recd.items[0]).toMatchObject({ title: 'Typecheck first', runs: 1, ready: false, created: true })
    let list = await c.experience(dir)
    expect(list).toMatchObject({ enabled: true, memoryEnabled: true, minRuns: 2, file: path.join(home, '.ode', 'experience.json'), tombstones: [] })
    expect(list.items[0]).toMatchObject({ status: 'candidate', runs: 1, ready: false, applies: true, canUndo: false })
    const id = list.items[0]!.id
    expect(await fail(c.promoteExperience(id))).toMatch(/Not ready/)

    await run()
    list = await c.experience(dir)
    expect(list.items[0]).toMatchObject({ id, runs: 2, ready: true })
    const p = await c.promoteExperience(id)
    expect(p.item).toMatchObject({ status: 'active', canUndo: true })
    // a new session carries it in its prompt and is attributed
    const third = await run()
    expect(third.ev.some((e) => e.type === 'experience.recorded')).toBe(true)
    list = await c.experience(dir)
    expect(list.items[0]!.uses.sessions).toContain(third.id)
    expect(list.items[0]!.runs).toBe(3)

    expect((await c.editExperience(id, { text: 'Run pnpm typecheck first.' })).item.text).toBe('Run pnpm typecheck first.')
    expect(await fail(c.editExperience(id, { text: 'token: a8F3kd92Lq0x' }))).toMatch(/secrets/)
    expect((await c.rollbackExperience(id)).undid).toBe('edited')
    expect((await c.retireExperience(id)).item.status).toBe('retired')
    expect((await c.promoteExperience(id)).item.status).toBe('active')

    await c.deleteExperience(id)
    list = await c.experience(dir)
    expect(list.items).toEqual([])
    expect(list.tombstones).toEqual([expect.objectContaining({ id, title: 'Typecheck first' })])
    // a deleted lesson is not recorded again
    const again = await run()
    expect(again.ev.some((e) => e.type === 'experience.recorded')).toBe(false)
    expect((await c.restoreExperience(id)).item.status).toBe('retired')
    expect(await fail(c.restoreExperience(id))).toMatch(/No deleted/)
    expect(await fail(c.promoteExperience('exp_nope'))).toMatch(/No such/)
    expect(await fail(c.experience('rel'))).toMatch(/absolute/)

    expect(await c.setExperienceEnabled(false)).toEqual({ enabled: false, autoRetire: true })
    expect((await c.experience()).enabled).toBe(false)
  })
})
