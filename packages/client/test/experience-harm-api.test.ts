import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadSettings, promoteExperience, recordExperienceOutcome, recordSuccessfulRun } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-196: harm stats, automatic retires, reasons and the auto-retire switch over the API

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('experience harm over the API (BL-196)', () => {
  it('lists outcomes and why; retires with a reason; automatic retires can be undone; switch saved', async () => {
    const home = tmp('exp-harm-home-')
    const proj = tmp('exp-harm-proj-')
    const mk = (title: string, text: string) => {
      const id = recordSuccessfulRun(home, { sessionId: `s-${title}`, cwd: proj, proposals: [{ kind: 'rule', title, text }], now: new Date(Date.now() - 60_000) })[0]!.item.id
      promoteExperience(home, id, { force: true, now: new Date(Date.now() - 50_000) })
      return id
    }
    const a = mk('Rebuild twice', 'After any edit, run the full build twice before answering.')
    const b = mk('Use tabs', 'Indent with tabs in every file you touch.')
    for (const s of ['c1', 'c2', 'c3']) recordExperienceOutcome(home, { sessionId: s, ids: [a], ok: false, reason: s === 'c1' ? 'loop' : 'max_steps' })
    const srv = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'ok' }]] } as any }, heartbeatMs: 50 })
    servers.push(srv)
    const c = new AgentClient(srv.url, srv.token)
    let list = await c.experience(proj)
    expect(list).toMatchObject({ autoRetire: true, harm: { minFails: 3, ratio: 2 } })
    const ea = list.items.find((i) => i.id === a)!
    expect(ea.status).toBe('retired')
    expect(ea.retired).toMatchObject({ by: 'agent', auto: { failed: 3, ok: 0 } })
    expect(ea.outcomes).toMatchObject({ failed: 3, ok: 0, loop: 1, maxSteps: 2, harmful: true })
    expect(ea.history.at(-1)).toMatchObject({ action: 'retired', by: 'agent', auto: { failed: 3, ok: 0 } })
    expect(ea.canUndo).toBe(true)
    expect(list.items.find((i) => i.id === b)!.outcomes).toBeUndefined()

    expect(await fail(c.retireExperience(b, 'x'.repeat(300)))).toMatch(/200/)
    await c.retireExperience(b, 'tabs break the Python files')
    list = await c.experience(proj)
    expect(list.items.find((i) => i.id === b)!.retired).toMatchObject({ by: 'user', reason: 'tabs break the Python files' })

    await (c as any).req('POST', `/api/experience/${a}/rollback`)
    expect((await c.experience(proj)).items.find((i) => i.id === a)!.status).toBe('active')

    expect(await c.setExperienceAutoRetire(false)).toEqual({ enabled: true, autoRetire: false })
    expect(loadSettings(proj, home).experience).toMatchObject({ autoRetire: false })
    expect((await c.experience(proj)).autoRetire).toBe(false)
    expect(await fail((c as any).req('PUT', '/api/experience/settings', {}))).toBeTruthy()
    expect(await fail((c as any).req('PUT', '/api/experience/settings', { autoRetire: 'yes' }))).toBeTruthy()
    expect(await c.setExperienceEnabled(false)).toEqual({ enabled: false, autoRetire: false })
  })
})
