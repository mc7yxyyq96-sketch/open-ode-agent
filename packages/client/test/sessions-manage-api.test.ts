import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manage-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'manage-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = { turns: [[{ text: 'Use fake timers in the retry test.' }]] }

async function boot() {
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
async function raw(s: RunningServer, method: string, p: string, body?: unknown) {
  return fetch(s.url + p, {
    method,
    headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

describe('session management over the API (rename, pin, archive, export)', () => {
  it('renames with whitespace collapsed and rejects empty / overlong titles', async () => {
    const { c, s } = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await c.rename(id, '  Retry   test\tfix ')
    expect((await c.listSessions()).find((x) => x.id === id)!.title).toBe('Retry test fix')
    expect((await raw(s, 'PATCH', `/api/sessions/${id}`, { title: '   ' })).status).toBe(400)
    expect((await raw(s, 'PATCH', `/api/sessions/${id}`, { title: 'x'.repeat(201) })).status).toBe(400)
    expect((await raw(s, 'PATCH', `/api/sessions/${id}`, { title: 42 })).status).toBe(400)
    expect((await c.getSession(id)).meta.title).toBe('Retry test fix')
  })

  it('pin and archive are exclusive, persist across restarts and do not reorder by updatedAt', async () => {
    let { c, s } = await boot()
    const a = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const before = (await c.listSessions()).find((x) => x.id === a)!.updatedAt
    await c.pin(a)
    let row = (await c.listSessions()).find((x) => x.id === a)!
    expect(row.pinnedAt).toBeTruthy()
    expect(row.updatedAt).toBe(before)
    await c.archive(a)
    row = (await c.listSessions()).find((x) => x.id === a)!
    expect(row.archivedAt).toBeTruthy()
    expect(row.pinnedAt).toBeUndefined()
    expect((await raw(s, 'PATCH', `/api/sessions/${a}`, { pinned: true, archived: true })).status).toBe(400)
    expect((await raw(s, 'PATCH', `/api/sessions/${a}`, { pinned: 'yes' })).status).toBe(400)
    await s.close()
    servers.length = 0
    ;({ c, s } = await boot())
    row = (await c.listSessions()).find((x) => x.id === a)!
    expect(row.archivedAt).toBeTruthy()
    await c.archive(a, false)
    await c.pin(a)
    await c.pin(a, false)
    row = (await c.listSessions()).find((x) => x.id === a)!
    expect(row.archivedAt).toBeUndefined()
    expect(row.pinnedAt).toBeUndefined()
  })

  it('archived sessions still show up in search', async () => {
    const { c } = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await c.rename(id, 'Zebra migration')
    await c.archive(id)
    const hits = await c.searchSessions('zebra')
    expect(hits.map((h) => h.id)).toContain(id)
    expect(hits.find((h) => h.id === id)!.archivedAt).toBeTruthy()
  })

  it('exports Markdown and JSON, with 404 / 400 for bad requests', async () => {
    const { c, s } = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await turn(c, id, 'Why is retry flaky?')
    await c.rename(id, 'Flaky retry')
    const md = await c.exportSession(id)
    expect(md).toMatchObject({ format: 'markdown', filename: `flaky-retry-${id.slice(0, 8)}.md`, mimeType: 'text/markdown' })
    expect(md.content).toContain('# Flaky retry')
    expect(md.content).toContain('## You\n\nWhy is retry flaky?')
    expect(md.content).toContain('## Agent\n\nUse fake timers in the retry test.')
    const js = await c.exportSession(id, 'json')
    const parsed = JSON.parse(js.content)
    expect(parsed.meta.id).toBe(id)
    expect(parsed.messages.length).toBeGreaterThanOrEqual(2)
    expect((await raw(s, 'GET', `/api/sessions/${id}/export?format=pdf`)).status).toBe(400)
    expect((await raw(s, 'GET', `/api/sessions/nope/export`)).status).toBe(404)
    expect((await raw(s, 'GET', `/api/sessions/${id}/export?format=md`)).status).toBe(200)
  })
})
