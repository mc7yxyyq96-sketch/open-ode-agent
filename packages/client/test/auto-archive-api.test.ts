// AR-a 自动归档 over the API, the phone gateway and the phone page: off by default, preview before on, turning on
// tidies up at once, protected chats stay with their reason, restore / undo / keep, the phone sees archived chats and
// can only bring one back, and the computer's list hears about every change. Nothing is ever deleted.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemorySessionStore, type SessionMeta } from '@ode/core'
import { startServer, type ActivityEvent, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const DAY = 86_400_000
const _IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString()
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-a-api-')))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(home, { recursive: true, force: true })
})
function seeded() {
  const store = new MemorySessionStore()
  const add = (id: string, idle: number, extra: Partial<SessionMeta> = {}) => {
    store.create({ id, cwd: home, model: 'mock/m', createdAt: ago(idle + 1), updatedAt: ago(idle), title: `chat ${id}`, ...extra })
    store.get(id)!.messages.push({ role: 'user', content: `hi ${id}` })
  }
  add('old1', 45)
  add('old2', 90)
  add('fresh', 3)
  add('pinned', 60, { pinnedAt: ago(60) })
  add('mine', 70, { archivedAt: ago(20) })
  return store
}
async function boot() {
  const store = seeded()
  const s = await startServer({ home, store, skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any } })
  servers.push(s)
  const events: ActivityEvent[] = []
  s.onActivity((e) => events.push(e))
  return { s, store, c: new AgentClient(s.url, s.token), events }
}

describe('AR-a API', () => {
  it('off by default; the preview changes nothing; turning on tidies up and says so; undo puts them back', async () => {
    const { c, store, events } = await boot()
    const a = await c.autoArchive()
    expect(a).toMatchObject({ settings: { enabled: false, days: 30 }, limits: { min: 1, max: 365, default: 30 }, archived: 1, autoArchived: 0 })
    expect(a.nextSweepAt).toBeUndefined()
    const p = await c.autoArchivePreview()
    expect(p.archive.map((x) => x.id)).toEqual(['old2', 'old1'])
    expect(p.kept.map((x) => [x.id, x.reasons])).toEqual([['pinned', ['pinned']]])
    expect(p.reasons).toEqual({ pinned: 1 })
    expect(store.list().filter((m) => m.archivedAt).map((m) => m.id)).toEqual(['mine'])
    expect((await c.autoArchivePreview(100)).archiveCount).toBe(0)
    await expect(c.autoArchivePreview(0)).rejects.toThrow(/1 to 365/)
    await expect(c.runAutoArchive()).rejects.toThrow(/off/)

    const on = await c.setAutoArchive({ enabled: true })
    expect(on).toMatchObject({ settings: { enabled: true, days: 30 }, swept: { archived: 2, kept: 1 }, archived: 3, autoArchived: 2, lastSweep: { by: 'switch', archived: 2, undoable: 2 } })
    expect(on.nextSweepAt).toBeTruthy()
    expect(events.find((e) => e.kind === 'archived')).toMatchObject({ kind: 'archived', by: 'auto', count: 2 })
    expect(store.get('old1')!.meta).toMatchObject({ archivedBy: 'auto' })
    expect(store.get('old1')!.messages).toHaveLength(1)
    const list = await c.listSessions()
    expect(list.find((x) => x.id === 'old2')).toMatchObject({ archivedBy: 'auto' })

    const u = await c.undoAutoArchive()
    expect(u).toMatchObject({ restored: 2, archived: 1, autoArchived: 0, lastSweep: { undoable: 0 } })
    expect(store.get('old1')!.meta.archivedAt).toBeUndefined()
    expect(store.get('old1')!.meta.restoredAt).toBeTruthy()
    // just restored: the next sweep leaves them alone (the idle clock started again)
    expect((await c.runAutoArchive()).swept?.archived).toBe(0)
    expect(store.get('mine')!.meta.archivedAt).toBeTruthy() // yours stays yours
  })

  it('whitelisted body; restore by id; keep / allow; manual archive is yours; restore by PATCH restarts the clock', async () => {
    const { c, store } = await boot()
    const put = (b: unknown) => fetch(`${c.baseUrl}/api/auto-archive`, { method: 'PUT', headers: { authorization: `Bearer ${(c as any).token}`, 'content-type': 'application/json' }, body: JSON.stringify(b) })
    expect((await put({ enabled: true, everything: true })).status).toBe(400)
    expect((await put({ days: 500 })).status).toBe(400)
    expect((await put({ enabled: 'yes' })).status).toBe(400)
    expect((await c.autoArchive()).settings.enabled).toBe(false)
    expect((await c.setAutoArchive({ days: 60 })).settings).toEqual({ enabled: false, days: 60 })
    expect((await c.autoArchivePreview()).archive.map((x) => x.id)).toEqual(['old2'])

    await c.keepFromAutoArchive('old2', true)
    const p = await c.autoArchivePreview()
    expect(p.archive).toEqual([])
    expect(p.kept.find((x) => x.id === 'old2')?.reasons).toEqual(['kept'])
    expect((await c.autoArchive()).keptByYou).toBe(1)
    await c.keepFromAutoArchive('old2', false)
    expect((await c.autoArchivePreview()).archive.map((x) => x.id)).toEqual(['old2'])
    await expect(c.keepFromAutoArchive('nope', true)).rejects.toThrow()

    expect((await c.restoreArchived(['mine', 'old1'])).restored).toBe(1)
    expect(store.get('mine')!.meta.archivedAt).toBeUndefined()
    await expect(c.restoreArchived([])).rejects.toThrow()
    await expect(c.restoreArchived(['../x'])).rejects.toThrow()

    await c.archive('fresh')
    expect(store.get('fresh')!.meta).toMatchObject({ archivedAt: expect.any(String) })
    expect(store.get('fresh')!.meta.archivedBy).toBeUndefined()
    store.updateMeta('old1', { archivedAt: ago(1), archivedBy: 'auto' })
    await c.archive('old1', false)
    expect(store.get('old1')!.meta.archivedBy).toBeUndefined()
    expect(store.get('old1')!.meta.restoredAt).toBeTruthy()
  })

})

