import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyRewind, autoPruneSnapshots, createSession, formatSnapshotBytes, MemorySessionStore, pruneSnapshots, ScriptedMockModel, snapshotStorage, SqliteSessionStore, type MockScript, type SessionStore } from '../src'

// INV-2g 「时光倒流」 slice 7: snapshot storage caps (per chat / global / restore-point age), records only
let dir: string
let store: SqliteSessionStore | undefined
const KB = 1024
type Turns = Array<Array<Record<string, unknown>>>
const big = (ch: string, n = 40) => `${ch.repeat(n * KB - 1)}\n`
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-budget-')))
})
afterEach(() => store?.close())
const write = (file: string, content: string) => ({ toolCalls: [{ name: 'Write', input: { file_path: file, content } }] })
async function chat(s: SessionStore, sub: string, turns: Turns) {
  fs.mkdirSync(path.join(dir, sub), { recursive: true })
  const session = createSession({ model: new ScriptedMockModel({ turns } as MockScript), cwd: path.join(dir, sub), skillDirs: [], mode: 'auto', store: s })
  for (let i = 0; i < turns.length; i++) for await (const _ of session.send(`turn ${i + 1}`)) void _
  return { id: session.id, users: session.messages().flatMap((m, i) => (m.role === 'user' ? [i] : [])) }
}
const threeTurns = (shared: string): Turns => [
  [write('a.txt', big('a')), { text: '1' }],
  [write('b.txt', shared), { text: '2' }],
  [write('c.txt', big('c')), { text: '3' }],
]
const filesOnDisk = () => {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : e.name.startsWith('s.db') ? undefined : (out[path.relative(dir, path.join(d, e.name))] = fs.readFileSync(path.join(d, e.name), 'utf8'))
  }
  walk(dir)
  return out
}

describe('INV-2g snapshot storage caps', () => {
  it('measures storage per chat (shared blobs count in each) and in total', async () => {
    store = new SqliteSessionStore(path.join(dir, 's.db'))
    const shared = big('s')
    const A = await chat(store, 'A', threeTurns(shared))
    const B = await chat(store, 'B', [[write('s.txt', shared), { text: 'x' }]])
    const u = snapshotStorage(store.checkpoints)
    expect(u.chats[A.id]).toBeGreaterThanOrEqual(120 * KB)
    expect(u.chats[B.id]).toBe(40 * KB)
    expect(u.totalBytes).toBe(u.chats[A.id]) // B's only blob is shared with A
    expect(formatSnapshotBytes(u.totalBytes)).toMatch(/KB$/)
    // the memory store measures from the records
    const m = new MemorySessionStore()
    const C = await chat(m, 'C', [[write('m.txt', big('m', 2)), { text: 'x' }]])
    expect(snapshotStorage(m.checkpoints).chats[C.id]).toBe(2 * KB)
  })

  it('drops restore points past the age cap, keeps message checkpoints', async () => {
    store = new SqliteSessionStore(path.join(dir, 's.db'))
    const A = await chat(store, 'A', threeTurns(big('b')))
    applyRewind({ store, checkpoints: store.checkpoints, sessionId: A.id, index: A.users[2]!, code: true, conversation: false })
    expect(store.checkpoints.list(A.id).filter((c) => c.index < 0)).toHaveLength(1)
    const fresh = pruneSnapshots(store.checkpoints)
    expect(fresh.removed).toEqual([])
    const r = pruneSnapshots(store.checkpoints, { now: Date.now() + 31 * 86_400_000 })
    expect(r.removed.map((x) => [x.kind, x.reason])).toEqual([['restore-point', 'age']])
    expect(store.checkpoints.list(A.id).map((c) => c.index)).toEqual(A.users.slice(0, 2))
    // c.txt's content was only in the (rewound) step record and the point: now gone from the database
    expect(r.freedBytes).toBe(40 * KB)
  })

  it('per-chat cap: oldest records go first, the newest message stays, shared blobs and files on disk are untouched', async () => {
    store = new SqliteSessionStore(path.join(dir, 's.db'))
    const shared = big('s')
    const A = await chat(store, 'A', threeTurns(shared))
    const B = await chat(store, 'B', [[write('s.txt', shared), { text: 'x' }]])
    const disk = filesOnDisk()
    const sharedHash = Object.values(store.checkpoints.list(B.id)[0]!.files)[0]!.after!
    const r = pruneSnapshots(store.checkpoints, { budget: { perChatBytes: 50 * KB } })
    expect(r.removed.map((x) => [x.sessionId, x.index, x.reason])).toEqual([
      [A.id, A.users[0], 'chat'],
      [A.id, A.users[1], 'chat'],
    ])
    expect(store.checkpoints.list(A.id).map((c) => c.index)).toEqual([A.users[2]])
    expect(store.checkpoints.list(B.id)).toHaveLength(1)
    expect(store.checkpoints.getBlob(sharedHash)?.length).toBe(40 * KB) // still referenced by B
    expect(r.freedBytes).toBe(40 * KB) // a.txt only; the shared one stays
    expect(r.after.chats[A.id]).toBe(40 * KB)
    expect(filesOnDisk()).toEqual(disk)
  })

  it('global cap across chats skips chats in a running turn; startup prune never throws', async () => {
    store = new SqliteSessionStore(path.join(dir, 's.db'))
    const A = await chat(store, 'A', threeTurns(big('b')))
    const B = await chat(store, 'B', threeTurns(big('d')))
    const r = pruneSnapshots(store.checkpoints, { budget: { totalBytes: 0 }, skip: [B.id] })
    expect(r.removed.every((x) => x.sessionId === A.id && x.reason === 'total')).toBe(true)
    expect(store.checkpoints.list(A.id)).toHaveLength(1)
    expect(store.checkpoints.list(B.id)).toHaveLength(3)
    const all = pruneSnapshots(store.checkpoints, { budget: { totalBytes: 0 } })
    expect(store.checkpoints.list(B.id).map((c) => c.index)).toEqual([B.users[2]])
    expect(all.freedBytes).toBe(80 * KB)
    store.close()
    expect(autoPruneSnapshots(store.checkpoints)).toBeUndefined()
    store = undefined
  })
})
