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

const script = { turns: [[{ text: 'Add a retry budget: 10% of traffic.' }], [{ text: 'The retry budget now caps storms.' }]] }

async function boot() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'search-home-'))
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return { c: new AgentClient(s.url, s.token), s }
}
async function turn(c: AgentClient, id: string, text: string) {
  const done = new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e: WireEvent) => {
      if (e.type === 'done') (sub.close(), resolve())
    })
  })
  await c.send(id, text)
  await done
}

describe('search over the API (BL-096c)', () => {
  it('sidebar hits carry highlight ranges, the best message and a count; find-in-session lists every match', async () => {
    const { c, s } = await boot()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-proj-'))
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await turn(c, id, 'How do we stop retry storms?')
    await turn(c, id, 'Make the budget default')

    const [hit] = await c.searchSessions('retry budget')
    expect(hit).toMatchObject({ id, matchedIn: 'message', matchCount: 2 })
    expect(hit!.match!.role).toBe('assistant')
    expect(hit!.snippetRanges!.map(([a, b]) => hit!.snippet!.slice(a, b).toLowerCase())).toEqual(['retry', 'budget'])

    const r = await c.searchSession(id, 'retry')
    expect(r.q).toBe('retry')
    expect(r.matches.map((m) => [m.index, m.role])).toEqual([
      [0, 'user'],
      [1, 'assistant'],
      [3, 'assistant'],
    ])
    expect((await c.searchSession(id, '"retry budget" -storms')).matches.map((m) => m.index)).toEqual([1])

    const get = (p: string) => fetch(s.url + p, { headers: { authorization: `Bearer ${s.token}` } })
    expect((await get(`/api/sessions/${id}/search?q=`)).status).toBe(400)
    expect((await get(`/api/sessions/${id}/search?q=${'x'.repeat(501)}`)).status).toBe(400)
    expect((await get(`/api/sessions/nope/search?q=retry`)).status).toBe(404)
    expect((await fetch(s.url + `/api/sessions/${id}/search?q=retry`)).status).toBe(401)
  })
})
