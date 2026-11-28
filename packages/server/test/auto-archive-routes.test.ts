// AR-a 自动归档: what only the running app knows (running / waiting / queued / open, routines, unread results) and
// the sweep timer (once at startup, then daily, only while on).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemorySessionStore, type SessionMeta } from '@ode/core'
import { autoArchiveRoutes } from '../src/auto-archive-routes'
import type { ActivityEvent } from '../src/protocol'

const DAY = 86_400_000
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString()
let home: string
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-a-routes-')))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))
function seeded() {
  const store = new MemorySessionStore()
  const add = (id: string, idle: number, extra: Partial<SessionMeta> = {}) => store.create({ id, cwd: home, model: 'mock/m', createdAt: ago(idle + 1), updatedAt: ago(idle), title: `chat ${id}`, ...extra })
  add('old1', 45)
  add('old2', 90)
  add('fresh', 3)
  add('pinned', 60, { pinnedAt: ago(60) })
  return store
}

describe('AR-a routes', () => {
  it('protected live chats: running / waiting / queued / open come from the app', async () => {
    const store = seeded()
    const app = new Hono()
    const live = new Map<string, any>([
      ['old1', { id: 'old1', busy: true, waiting: new Map([['r1', 'approval']]), queue: [{ kind: 'queue' }], listeners: new Set([() => {}]) }],
    ])
    fs.mkdirSync(path.join(home, '.ode', 'queues'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'queues', 'old2.json'), '{}')
    const r = autoArchiveRoutes(app, { home, store, live, startDelayMs: 0 })
    const p = (await (await app.request('/api/auto-archive/preview')).json()) as any
    expect(p.archive).toEqual([])
    expect(Object.fromEntries(p.kept.map((k: any) => [k.id, k.reasons]))).toMatchObject({ old1: ['running', 'queued', 'waiting', 'open'], old2: ['queued'] })
    r.close()
  })

  it('the timer sweeps once at startup and then daily, only while on', async () => {
    const store = seeded()
    const app = new Hono()
    let now = Date.now()
    const events: ActivityEvent[] = []
    const r1 = autoArchiveRoutes(app, { home, store, live: new Map(), startDelayMs: 20, checkMs: 20, now: () => now, activityListeners: new Set([(e: ActivityEvent) => void events.push(e)]) })
    await new Promise((res) => setTimeout(res, 120))
    expect(store.list().filter((m) => m.archivedBy === 'auto')).toEqual([]) // off: never runs
    r1.close()
    // on: the startup sweep runs once; the hourly check does nothing until a day passed
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoArchive: { enabled: true, days: 30 } }))
    const r2 = autoArchiveRoutes(new Hono(), { home, store, live: new Map(), startDelayMs: 20, checkMs: 20, now: () => now, activityListeners: new Set([(e: ActivityEvent) => void events.push(e)]) })
    await new Promise((res) => setTimeout(res, 150))
    const first = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'auto-archive.json'), 'utf8')).lastSweep
    expect(first).toMatchObject({ by: 'startup', archived: 2 })
    store.updateMeta('fresh', { createdAt: ago(41), updatedAt: ago(40) })
    await new Promise((res) => setTimeout(res, 100))
    expect(store.get('fresh')!.meta.archivedAt).toBeUndefined() // not a day yet
    now += DAY + 1000
    await new Promise((res) => setTimeout(res, 120))
    const daily = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'auto-archive.json'), 'utf8')).lastSweep
    expect(daily).toMatchObject({ by: 'daily', archived: 1 })
    expect(store.get('fresh')!.meta.archivedBy).toBe('auto')
    expect(events.filter((e) => e.kind === 'archived').map((e: any) => e.count)).toEqual([2, 1])
    r2.close()
  })
})
