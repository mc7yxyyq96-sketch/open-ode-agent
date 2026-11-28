import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  forkSession,
  listRestorePoints,
  MemorySessionStore,
  RESTORE_POINTS_MAX,
  reviewList,
  saveRestorePoint,
  ScriptedMockModel,
  SqliteSessionStore,
  undoRewind,
  type MockScript,
  type SessionStore,
} from '../src'

// INV-2a 「时光倒流」 slice 1: every rewind leaves a restore point, so it can be undone; nothing you edited is lost
let dir: string
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rp-'))
  fs.writeFileSync(f('a.txt'), 'alpha\n')
  fs.writeFileSync(f('b.txt'), 'bravo\n')
})

const script: MockScript = {
  turns: [
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }, { name: 'Read', input: { file_path: 'b.txt' } }] }, { toolCalls: [{ name: 'Write', input: { file_path: 'a.txt', content: 'ALPHA\n' } }, { name: 'Write', input: { file_path: 'c.txt', content: 'charlie\n' } }] }, { text: 'one' }],
    [{ toolCalls: [{ name: 'Write', input: { file_path: 'a.txt', content: 'ALPHA 2\n' } }, { name: 'Write', input: { file_path: 'b.txt', content: 'BRAVO\n' } }] }, { text: 'two' }],
  ],
}

async function run(store: SessionStore = new MemorySessionStore()) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('make it loud')) void _
  for await (const _ of s.send('louder')) void _
  return { s, store, cps: store.checkpoints!, users: s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : [])) }
}
const state = () => [read('a.txt'), read('b.txt'), read('c.txt')]

describe('INV-2a restore points', () => {
  it('undoes a code rewind exactly, and the undone edits can be rewound again', async () => {
    const { s, store, cps } = await run()
    const r = s.rewind(0, { code: true, conversation: false })
    expect(state()).toEqual(['alpha\n', 'bravo\n', undefined])
    expect(r.restorePoint).toBe(-1)
    expect(listRestorePoints(cps, s.id)).toMatchObject([{ id: -1, kind: 'rewind', toIndex: 0, prompt: 'make it loud', conversation: false }])
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u).toMatchObject({ id: -1, kept: [], failed: [], conversation: false })
    expect(u.restored.map((p) => path.basename(p)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(state()).toEqual(['ALPHA 2\n', 'BRAVO\n', 'charlie\n'])
    // INV-2c: the undo itself can be reversed (redo)
    expect(u.redo).toBe(-2)
    expect(listRestorePoints(cps, s.id)).toMatchObject([{ id: -2, kind: 'undo', undoes: 'rewind', toIndex: 0 }])
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/undid a rewind/)
    const r2 = undoRewind({ store, checkpoints: cps, sessionId: s.id, id: -2 })
    expect(r2).toMatchObject({ kind: 'undo', failed: [], kept: [] })
    expect(state()).toEqual(['alpha\n', 'bravo\n', undefined])
    expect(listRestorePoints(cps, s.id)).toMatchObject([{ id: r2.redo, kind: 'rewind' }])
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/redid a rewind/)
    undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(state()).toEqual(['ALPHA 2\n', 'BRAVO\n', 'charlie\n'])
    // rewind once more: back to the start, and that rewind is undoable again
    expect(s.rewindPreview(0).files.map((x) => path.basename(x.path)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])
    s.rewind(0, { code: true, conversation: false })
    expect(state()).toEqual(['alpha\n', 'bravo\n', undefined])
  })

  it('a rewind keeps a file you edited; undo leaves files changed after the rewind alone and keeps their copy', async () => {
    const { s, store, cps } = await run()
    fs.writeFileSync(f('b.txt'), 'my own edit\n')
    const r = s.rewind(0, { code: true, conversation: false })
    expect(r.kept).toEqual([f('b.txt')])
    expect(state()).toEqual(['alpha\n', 'my own edit\n', undefined])
    // now change a file the rewind wrote
    fs.writeFileSync(f('a.txt'), 'later edit\n')
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u.kept).toEqual([f('a.txt')])
    expect(u.restored).toEqual([f('c.txt')])
    expect(state()).toEqual(['later edit\n', 'my own edit\n', 'charlie\n'])
    // the copy of a.txt from before the rewind is still in the point
    expect(listRestorePoints(cps, s.id)).toMatchObject([{ kind: 'undo', files: [f('c.txt')] }, { id: -1, files: [f('a.txt')] }])
    // once a.txt is back as the rewind left it, the rest can be undone
    fs.writeFileSync(f('a.txt'), 'alpha\n')
    expect(undoRewind({ store, checkpoints: cps, sessionId: s.id }).restored).toEqual([f('a.txt')])
    expect(read('a.txt')).toBe('ALPHA 2\n')
    expect(listRestorePoints(cps, s.id).map((p) => p.kind)).toEqual(['undo', 'undo'])
  })

  it('a conversation rewind can be undone for its files; the removed messages stay removed', async () => {
    const { s, store, cps, users } = await run()
    s.rewind(users[1], { code: true, conversation: true })
    expect(state()).toEqual(['ALPHA\n', 'bravo\n', 'charlie\n'])
    expect(s.messages()).toHaveLength(users[1])
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u.conversation).toBe(true)
    expect(state()).toEqual(['ALPHA 2\n', 'BRAVO\n', 'charlie\n'])
    // the undone edits land in the newest step that is left, so they can be rewound from there
    s.rewind(0, { code: true, conversation: false })
    expect(state()).toEqual(['alpha\n', 'bravo\n', undefined])
  })

  it('keeps at most RESTORE_POINTS_MAX points, newest first; no rewind means nothing to undo', async () => {
    const { s, store, cps, users } = await run()
    expect(() => undoRewind({ store, checkpoints: cps, sessionId: s.id })).toThrow(/nothing to undo/)
    s.rewind(users[1], { code: true, conversation: false })
    s.rewind(0, { code: true, conversation: false })
    expect(listRestorePoints(cps, s.id).map((p) => p.toIndex)).toEqual([0, users[1]])
    for (let i = 0; i < RESTORE_POINTS_MAX; i++) saveRestorePoint(cps, s.id, {}, { kind: 'rewind', toIndex: 0, prompt: `p${i}`, conversation: false })
    const list = listRestorePoints(cps, s.id)
    expect(list).toHaveLength(RESTORE_POINTS_MAX)
    expect(list[0].id).toBeLessThan(list[1].id)
    expect(() => undoRewind({ store, checkpoints: cps, sessionId: s.id, id: 5 })).toThrow(/no restore point 5/)
  })

  it('fork and review ignore restore points', async () => {
    const { s, store, cps } = await run()
    s.rewind(0, { code: true, conversation: false })
    fs.writeFileSync(f('a.txt'), 'x\n')
    const fork = forkSession({ store, sessionId: s.id })
    expect(cps.list(fork.meta.id).every((c) => c.index >= 0)).toBe(true)
    const rl = await reviewList({ store, checkpoints: cps, sessionId: s.id, cwd: dir, scope: 'session' })
    expect(rl.turns.every((t) => t.index >= 0)).toBe(true)
  })

  it('SQLite: content-addressed blobs stay deduplicated across rewinds, and undo works in a new process', async () => {
    const file = path.join(dir, 'sessions.db')
    const { s, store } = await run(new SqliteSessionStore(file))
    const blobs = (st: SqliteSessionStore) => Number((st.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as any).n)
    const db = store as SqliteSessionStore
    s.rewind(0, { code: true, conversation: false })
    undoRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id })
    const base = blobs(db)
    for (let i = 0; i < 5; i++) {
      s.rewind(0, { code: true, conversation: false })
      undoRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id })
    }
    // five more round trips store no new content: same files, same hashes
    expect(blobs(db)).toBe(base)
    s.rewind(0, { code: true, conversation: false })
    db.close()
    const again = new SqliteSessionStore(file)
    expect(undoRewind({ store: again, checkpoints: again.checkpoints!, sessionId: s.id }).failed).toEqual([])
    expect(state()).toEqual(['ALPHA 2\n', 'BRAVO\n', 'charlie\n'])
    again.close()
  })
})
