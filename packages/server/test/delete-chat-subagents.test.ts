// Deleting a chat in the app takes the transcripts of sub-agents started by its sub-agents too (agents.maxDepth 2–3);
// only the first level went before, the rest stayed in the sessions database with nothing left to show or delete them
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

const closers: Array<() => unknown> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

describe('DELETE /api/sessions/:id and deep sub-agents', () => {
  it('the chat, its sub-agents and theirs all go; another chat keeps its own', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delete-deep-')))
    const a = createApp({ home, token: 't', sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50, modelOptions: { mockScript: [] } } as any)
    closers.push(() => a.close?.())
    const del = async (id: string) => (await a.app.request(`/api/sessions/${id}`, { method: 'DELETE', headers: { authorization: 'Bearer t' } })).status
    const made: string[] = []
    for (const _ of [0, 1]) {
      const r = await a.app.request('/api/sessions', { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify({ cwd: home }) })
      made.push(((await r.json()) as any).meta.id)
    }
    const [main, other] = made as [string, string]
    const sub = (id: string, parentId: string, depth: number) => {
      a.store.create({ id, cwd: home, model: 'mock', createdAt: new Date().toISOString(), parentId, agentDepth: depth })
      a.store.append(id, { role: 'user', content: `research for ${id}: the launch date` })
    }
    sub('kid', main, 1)
    sub('grandkid', 'kid', 2)
    sub('great', 'grandkid', 3)
    sub('other-kid', other, 1)
    expect((await a.app.request(`/api/sessions/${main}/agents`, { headers: { authorization: 'Bearer t' } })).status).toBe(200)

    expect(await del(main)).toBe(200)
    expect(a.store.get('kid')).toBeUndefined()
    expect(a.store.get('grandkid')).toBeUndefined() // stayed before
    expect(a.store.get('great')).toBeUndefined() // stayed before
    expect(a.store.search('launch date').map((h) => h.id)).toEqual(['other-kid'])
    expect(a.store.get(other)).toBeDefined()
    expect(await del(main)).toBe(404)
  })
})
