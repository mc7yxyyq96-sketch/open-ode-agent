// perf: 自动归档 against the session store it sits on. For 1k and 10k chats in a real SQLite store (60% idle past
// 30 days, 10% pinned, 5% bot chats, the rest recent) it times the list read and a message append — on the store as it
// was before (`--before <dir>`: a copy of packages/core/src at the base commit) and after — plus the sweep itself
// (plan, plan + archive in one transaction), restore-all, a message waking an auto-archived chat, and the preview /
// switch over HTTP. ¥0, no model calls, throwaway folders, prints no environment values.
// Usage: npx tsx packages/server/scripts/bench-session-store.ts [--before packages/core-before/src] [--out file.json]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { openSessionStore, planAutoArchive, restoreArchived, runAutoArchive, type SessionMeta } from '@ode/core'
import { startServer } from '../src/index'
import { AgentClient } from '../../client/src/index'

const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined)
const out = arg('--out')
const beforeDir = arg('--before')
const DAY = 86_400_000
const NOW = Date.now()
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const r2 = (x: number) => Math.round(x * 100) / 100
const timeSync = (f: () => unknown, n = 7) => {
  const xs: number[] = []
  for (let i = 0; i < n; i++) {
    const t = performance.now()
    f()
    xs.push(performance.now() - t)
  }
  return r2(med(xs))
}
const shape = (i: number): Partial<SessionMeta> & { idle: number } => {
  const k = i % 20
  if (k < 12) return { idle: 31 + (i % 300) } // idle past 30 days
  if (k < 14) return { idle: 40 + (i % 100), pinnedAt: new Date(NOW - 50 * DAY).toISOString() }
  if (k < 15) return { idle: 60, openbot: { botId: `b${i % 3}` } }
  return { idle: i % 20 } // recent
}
function fill(store: any, n: number) {
  ;(store as any).db.exec('BEGIN')
  for (let i = 0; i < n; i++) {
    const { idle, ...extra } = shape(i)
    const at = new Date(NOW - idle * DAY).toISOString()
    store.create({ id: `s${i}`, cwd: `/w/proj${i % 7}`, model: 'mock/m', createdAt: at, updatedAt: at, title: `chat ${i}`, ...extra })
  }
  ;(store as any).db.exec('COMMIT')
  for (let i = 0; i < Math.min(n, 200); i++) store.append(`s${i}`, { role: 'user', content: `hello ${i}` })
  ;(store as any).db.prepare('UPDATE sessions SET updated_at = created_at').run()
  ;(store as any).cache?.clear?.()
}
async function storeRun(open: (o: { home: string }) => { store: any }, n: number, after: boolean) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-a-bench-')))
  const { store } = open({ home })
  fill(store, n)
  const row: Record<string, number> = {}
  row.listMs = timeSync(() => store.list())
  let k = 0
  row.appendMs = timeSync(() => store.append(`s${n - 1 - (k++ % 50)}`, { role: 'user', content: 'x' }), 50)
  if (after) {
    row.planMs = timeSync(() => planAutoArchive(store.list(), { now: NOW, days: 30 }))
    const t = performance.now()
    const r = runAutoArchive(store, home, { now: NOW, days: 30 }, 'manual')
    row.sweepMs = r2(performance.now() - t)
    row.archived = r.sweep.archived
    row.kept = r.sweep.kept
    row.secondSweepMs = timeSync(() => runAutoArchive(store, home, { now: NOW, days: 30 }, 'daily'), 3)
    row.listAfterSweepMs = timeSync(() => store.list())
    const t2 = performance.now()
    store.append(r.sweep.ids[0], { role: 'user', content: 'wake up' })
    row.wakeAppendMs = r2(performance.now() - t2)
    row.woke = store.list().find((m: SessionMeta) => m.id === r.sweep.ids[0])?.archivedAt ? 0 : 1
    const t3 = performance.now()
    row.restored = restoreArchived(store, r.sweep.ids).length
    row.restoreAllMs = r2(performance.now() - t3)
  }
  store.close()
  fs.rmSync(home, { recursive: true, force: true })
  return row
}
async function httpRun(n: number) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-a-bench-http-')))
  const { store } = openSessionStore({ home })
  fill(store, n)
  const s = await startServer({ home, store, skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any } })
  const c = new AgentClient(s.url, s.token)
  const xs: number[] = []
  for (let i = 0; i < 5; i++) {
    const t = performance.now()
    await c.autoArchivePreview(30)
    xs.push(performance.now() - t)
  }
  const ls: number[] = []
  for (let i = 0; i < 5; i++) {
    const t = performance.now()
    await c.listSessions()
    ls.push(performance.now() - t)
  }
  const t = performance.now()
  const on = await c.setAutoArchive({ enabled: true })
  const switchOnMs = r2(performance.now() - t)
  const t2 = performance.now()
  const u = await c.undoAutoArchive()
  const undoMs = r2(performance.now() - t2)
  await s.close()
  fs.rmSync(home, { recursive: true, force: true })
  return { previewHttpMs: r2(med(xs)), listSessionsHttpMs: r2(med(ls)), switchOnHttpMs: switchOnMs, switchOnArchived: on.swept?.archived ?? 0, undoHttpMs: undoMs, undoRestored: u.restored ?? 0 }
}

const result: any = { name: 'session-store-bench', at: new Date().toISOString(), node: process.version, chats: {} }
const before = beforeDir ? ((await import(pathToFileURL(path.resolve(beforeDir, 'session/sqlite.ts')).href)) as { openSessionStore: (o: { home: string }) => { store: any } }) : undefined
for (const n of [1000, 10000]) {
  const key = n === 1000 ? '1k' : '10k'
  result.chats[key] = {
    ...(before ? { before: await storeRun(before.openSessionStore, n, false) } : {}),
    after: await storeRun(openSessionStore, n, true),
    http: await httpRun(n),
  }
}
console.log(JSON.stringify(result, null, 2))
if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n')
