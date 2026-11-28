import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadExperience, promoteExperience, recordSuccessfulRun, retiredRulesFor } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-198: why a lesson was deleted, over the API

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('deleted lessons with a reason over the API (BL-198)', () => {
  it('delete takes a reason; the list shows it; PATCH adds / clears it; bad input is refused', async () => {
    const home = tmp('exp-delwhy-home-')
    const proj = tmp('exp-delwhy-proj-')
    const mk = (title: string, text: string) => {
      const id = recordSuccessfulRun(home, { sessionId: `s-${title}`, cwd: proj, proposals: [{ kind: 'rule', title, text }], now: new Date(Date.now() - 60_000) })[0]!.item.id
      promoteExperience(home, id, { force: true, now: new Date(Date.now() - 50_000) })
      return id
    }
    const a = mk('Rebuild twice', 'After any edit, run the full build twice before answering.')
    const b = mk('Use tabs', 'Indent with tabs in every file you touch.')
    const srv = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'ok' }]] } as any }, heartbeatMs: 50 })
    servers.push(srv)
    const c = new AgentClient(srv.url, srv.token)

    expect(await fail(c.deleteExperience(a, 'x'.repeat(300)))).toMatch(/200/)
    expect(loadExperience(home).items.some((i) => i.id === a)).toBe(true)
    const r = await c.deleteExperience(a, 'it breaks CI')
    expect(r).toMatchObject({ ok: true, skillKept: false, tombstone: { id: a, reason: 'it breaks CI', reasonBy: 'user' } })
    await c.deleteExperience(b)
    let list = await c.experience(proj)
    expect(list.tombstones.find((t) => t.id === a)).toMatchObject({ reason: 'it breaks CI', reasonBy: 'user' })
    expect(list.tombstones.find((t) => t.id === b)!.reason).toBeUndefined()
    expect(retiredRulesFor(home, proj).map((x) => x.id)).toEqual([a])

    expect((await c.setExperienceTombstoneReason(b, 'tabs break Python')).tombstone).toMatchObject({ id: b, reason: 'tabs break Python' })
    expect((await c.setExperienceTombstoneReason(a, null)).tombstone.reason).toBeUndefined()
    list = await c.experience(proj)
    expect(list.tombstones.find((t) => t.id === a)!.reason).toBeUndefined()
    expect(retiredRulesFor(home, proj).map((x) => x.id)).toEqual([b])

    expect(await fail(c.setExperienceTombstoneReason('exp_nope', 'x'))).toMatch(/No deleted/)
    expect(await fail((c as any).req('PATCH', `/api/experience/tombstones/${b}`, { reason: 5 }))).toMatch(/reason must be text or null/)
    expect(await fail((c as any).req('PATCH', `/api/experience/tombstones/${b}`, { other: 1 }))).toMatch(/reason must be text or null/)
    expect(await fail((c as any).req('DELETE', `/api/experience/exp_whatever`, { reason: 5 }))).toMatch(/reason must be text/)
    expect(await fail(c.setExperienceTombstoneReason(b, 'password: hunter2hunter2xyz'))).toMatch(/secret|Not kept/)
  })
})
