import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyRewind,
  CheckpointRecorder,
  createSession,
  MemoryCheckpointStore,
  MemorySessionStore,
  planRewind,
  ScriptedMockModel,
  SqliteSessionStore,
  userText,
  type MockScript,
  type SessionStore,
} from '../src'

let dir: string
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cp-'))
  fs.writeFileSync(f('a.txt'), 'alpha\n')
  fs.writeFileSync(f('b.txt'), 'bravo\n')
})

/** turn 0: edit a, create c; turn 1: edit a again, edit b, run a shell command */
const script: MockScript = {
  turns: [
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] },
      {
        toolCalls: [
          { name: 'Edit', input: { file_path: 'a.txt', old_string: 'alpha', new_string: 'ALPHA' } },
          { name: 'Write', input: { file_path: 'c.txt', content: 'charlie\n' } },
        ],
      },
      { text: 'Turn one done.' },
    ],
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'b.txt' } }] },
      {
        toolCalls: [
          { name: 'Edit', input: { file_path: 'a.txt', old_string: 'ALPHA', new_string: 'ALPHA 2' } },
          { name: 'Edit', input: { file_path: 'b.txt', old_string: 'bravo', new_string: 'BRAVO' } },
          { name: 'Write', input: { file_path: 'c.txt', content: 'charlie 2\n' } },
          { name: 'Bash', input: { command: 'echo side > side.txt' } },
        ],
      },
      { text: 'Turn two done.' },
    ],
  ],
}

const blobs2 = (st: SqliteSessionStore) => Number((st.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as any).n)

async function run(store: SessionStore = new MemorySessionStore(), sessionId?: string) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store, sessionId })
  for await (const _ of s.send('make it loud')) void _
  for await (const _ of s.send('louder, and touch b')) void _
  return s
}

describe('checkpoints and rewind', () => {
  it('restores three files across two turns exactly', async () => {
    const s = await run()
    expect([read('a.txt'), read('b.txt'), read('c.txt'), read('side.txt')]).toEqual(['ALPHA 2\n', 'BRAVO\n', 'charlie 2\n', 'side\n'])
    const users = s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : []))
    expect(users).toHaveLength(2)

    const plan = s.rewindPreview(users[0])
    expect(plan.prompt).toBe('make it loud')
    expect(plan.files.map((x) => [path.basename(x.path), x.action])).toEqual([
      ['a.txt', 'restore'],
      ['b.txt', 'restore'],
      ['c.txt', 'delete'],
    ])
    expect(plan.irreversible).toEqual([{ tool: 'Bash', summary: 'echo side > side.txt', index: users[1] }])
    expect(plan.messagesRemoved).toBe(s.messages().length)

    // nothing changes on preview
    expect(read('a.txt')).toBe('ALPHA 2\n')

    const r = s.rewind(users[0], { code: true, conversation: true })
    expect(r.failed).toEqual([])
    expect(r.restored).toHaveLength(3)
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['alpha\n', 'bravo\n', undefined])
    // the shell side effect is not undone
    expect(read('side.txt')).toBe('side\n')
    expect(s.messages()).toEqual([])
  })

  it('rewinding to the second turn keeps the first turn’s edits; code only keeps the chat and tells the model', async () => {
    const store = new MemorySessionStore()
    const s = await run(store)
    const users = s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : []))
    const before = s.messages().length
    const r = s.rewind(users[1], { code: true, conversation: false })
    expect(r.restored.map((p) => path.basename(p)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['ALPHA\n', 'bravo\n', 'charlie\n'])
    expect(s.messages()).toHaveLength(before)
    // nothing left to undo for that message
    expect(s.rewindPreview(users[1]).files).toEqual([])
    // the next turn carries a note about the restored files, hidden from the visible text
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/a\.txt, b\.txt, c\.txt/)
    for await (const _ of s.send('carry on')) void _
    const last = s.messages().filter((m) => m.role === 'user').at(-1)!
    expect(JSON.stringify(last.content)).toContain('rewound the code')
    expect(userText(last)).toBe('carry on')
    expect(store.get(s.id)!.meta.rewindNote).toBeUndefined()
  })

  it('conversation only keeps the files and keeps them undoable from the earlier message', async () => {
    const s = await run()
    const users = s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : []))
    const r = s.rewind(users[1], { code: false, conversation: true })
    expect(r.prompt).toBe('louder, and touch b')
    expect(r.restored).toEqual([])
    expect(s.messages()).toHaveLength(users[1])
    expect(read('a.txt')).toBe('ALPHA 2\n')
    // the dropped turn's edits fold into the first message's checkpoint
    const plan = s.rewindPreview(users[0])
    expect(plan.files.map((x) => path.basename(x.path))).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(plan.irreversible.map((a) => a.summary)).toEqual(['echo side > side.txt'])
    s.rewind(users[0], { code: true, conversation: true })
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['alpha\n', 'bravo\n', undefined])
  })

  it('flags files changed outside the agent and recreates deleted ones', async () => {
    const s = await run()
    fs.writeFileSync(f('a.txt'), 'hand edit\n')
    fs.rmSync(f('b.txt'))
    const plan = s.rewindPreview(0)
    expect(plan.files.find((x) => x.path.endsWith('a.txt'))).toMatchObject({ action: 'restore', changedOutside: true })
    expect(plan.files.find((x) => x.path.endsWith('b.txt'))).toMatchObject({ action: 'recreate', changedOutside: true })
    expect(plan.files.find((x) => x.path.endsWith('c.txt'))).toEqual({ path: f('c.txt'), action: 'delete' })
    // INV-2a: the hand edit is kept by default; the deleted file is recreated (nothing on disk is lost)
    const r = s.rewind(0, { code: true, conversation: false })
    expect(r.kept).toEqual([f('a.txt')])
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['hand edit\n', 'bravo\n', undefined])
    // still rewindable, now on request it is overwritten too
    expect(s.rewindPreview(0).files.map((x) => path.basename(x.path))).toEqual(['a.txt'])
    expect(s.rewind(0, { code: true, conversation: false, overwriteChanged: true }).kept).toEqual([])
    expect(read('a.txt')).toBe('alpha\n')
  })

  it('rejects bad targets and busy sessions', async () => {
    const s = await run()
    expect(() => s.rewindPreview(1)).toThrow(/not a user message/)
    expect(() => s.rewindPreview(999)).toThrow(/not a user message/)
    expect(() => s.rewind(0, { code: false, conversation: false })).toThrow(/nothing to rewind/)
    const slow = createSession({ model: new ScriptedMockModel([{ text: 'a b c d e f' }], { chunkDelayMs: 5 }), cwd: dir, skillDirs: [] })
    const it = slow.send('hi')
    await it.next()
    expect(() => slow.rewind(0, { code: true, conversation: true })).toThrow(/running turn/)
    for await (const _ of it) void _
  })

  it('persists in SQLite with deduplicated blobs that are pruned on rewind and delete', async () => {
    const file = path.join(dir, 'sessions.db')
    const store = new SqliteSessionStore(file)
    const s = await run(store)
    const blobs = () => Number((store.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as any).n)
    expect(blobs()).toBeGreaterThan(0)
    store.close()

    // a new process: plan and apply from the database alone
    const again = new SqliteSessionStore(file)
    expect((again.db.prepare('PRAGMA user_version').get() as any).user_version).toBe(3)
    const plan = planRewind({ store: again, checkpoints: again.checkpoints!, sessionId: s.id, index: 0 })
    expect(plan.files).toHaveLength(3)
    applyRewind({ store: again, checkpoints: again.checkpoints!, sessionId: s.id, index: 0, code: true, conversation: true })
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['alpha\n', 'bravo\n', undefined])
    expect(again.get(s.id)!.messages).toEqual([])
    // INV-2a: only the restore point (negative index) keeps blobs, so the rewind can be undone
    expect(again.checkpoints!.list(s.id).map((c) => c.index)).toEqual([-1])
    expect(blobs2(again)).toBeGreaterThan(0)
    again.delete(s.id)
    expect(blobs2(again)).toBe(0)

    const s2 = await run(again)
    expect(Number((again.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as any).n)).toBeGreaterThan(0)
    again.delete(s2.id)
    expect(Number((again.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as any).n)).toBe(0)
    again.close()
  })

  it('upgrades a v1 database in place', () => {
    const file = path.join(dir, 'old.db')
    const v1 = new SqliteSessionStore(file)
    v1.create({ id: 'x', cwd: dir, model: 'm', createdAt: new Date().toISOString() })
    v1.append('x', { role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' })
    v1.db.exec('DROP TABLE checkpoint_blobs; DROP TABLE checkpoints; DROP TABLE blobs; PRAGMA user_version = 1;')
    v1.close()
    const v2 = new SqliteSessionStore(file)
    v2.truncate('x', 2)
    expect(v2.get('x')!.messages.map((m) => m.content)).toEqual(['one', 'two'])
    v2.append('x', { role: 'user', content: 'four' })
    expect(v2.get('x')!.messages.map((m) => m.content)).toEqual(['one', 'two', 'four'])
    v2.checkpoints!.save('x', { index: 2, createdAt: 'now', files: {}, actions: [{ tool: 'Bash', summary: 'ls' }] })
    expect(v2.checkpoints!.list('x')).toHaveLength(1)
    v2.close()
  })

  it('skips snapshots of very large files and reports them as unavailable', async () => {
    const big = new MemoryCheckpointStore()
    const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', checkpoints: big })
    // a.txt goes over the 5 MB snapshot limit before the agent edits it
    fs.writeFileSync(f('a.txt'), 'alpha\n' + 'x'.repeat(5 * 1024 * 1024))
    for await (const _ of s.send('make it loud')) void _
    const plan = s.rewindPreview(0)
    expect(plan.files.find((x) => x.path.endsWith('a.txt'))).toEqual({ path: f('a.txt'), action: 'unavailable' })
    const r = s.rewind(0, { code: true, conversation: false })
    expect(r.failed).toEqual([{ path: f('a.txt'), error: 'too large to snapshot' }])
    expect(read('c.txt')).toBeUndefined()
  })

  it('tightens sessions.db, -wal and -shm to 0o600 and prunes orphaned blobs when overwriting a checkpoint', () => {
    const file = path.join(dir, 'tight.db')
    const store = new SqliteSessionStore(file)
    store.create({ id: 's1', cwd: dir, model: 'm', createdAt: new Date().toISOString() })
    store.append('s1', { role: 'user', content: 'hi' })
    if (process.platform !== 'win32') {
      for (const ext of ['', '-wal', '-shm']) {
        const p = file + ext
        if (fs.existsSync(p)) expect(fs.statSync(p).mode & 0o777, ext || 'db').toBe(0o600)
      }
      // Pre-existing permissive -wal / -shm are tightened on reopen too
      for (const ext of ['-wal', '-shm']) if (fs.existsSync(file + ext)) fs.chmodSync(file + ext, 0o644)
      store.close()
      const reopened = new SqliteSessionStore(file)
      reopened.append('s1', { role: 'assistant', content: 'yo' })
      for (const ext of ['', '-wal', '-shm']) {
        const p = file + ext
        if (fs.existsSync(p)) expect(fs.statSync(p).mode & 0o777, `reopened ${ext || 'db'}`).toBe(0o600)
      }
      const cps = reopened.checkpoints!
      const hKeep = cps.putBlob(Buffer.from('keep-me'))
      const hDrop = cps.putBlob(Buffer.from('drop-me'))
      const hUnstaged = cps.putBlob(Buffer.from('staged-not-yet-referenced'))
      cps.save('s1', { index: 0, createdAt: 't1', files: { '/a': { before: hKeep, after: hDrop } }, actions: [] })
      expect(cps.getBlob(hDrop)).toBeDefined()
      // Overwriting (s1, 0) without hDrop prunes hDrop immediately, while keeping hKeep and untouched hUnstaged
      cps.save('s1', { index: 0, createdAt: 't2', files: { '/a': { before: hKeep, after: hKeep } }, actions: [] })
      expect(cps.getBlob(hDrop)).toBeUndefined()
      expect(cps.getBlob(hKeep)?.toString()).toBe('keep-me')
      expect(cps.getBlob(hUnstaged)?.toString()).toBe('staged-not-yet-referenced')
      reopened.close()
    } else {
      store.close()
    }
  })

  it('logs beforeEdit failures safely without leaving mismatched afterEdit state on checkpoints', async () => {
    const mem = new MemoryCheckpointStore()
    let failSave = false
    const flakyStore = {
      putBlob: (d: Buffer) => mem.putBlob(d),
      getBlob: (h: string) => mem.getBlob(h),
      list: (sid: string) => mem.list(sid),
      save: (sid: string, cp: any) => {
        if (failSave) throw new Error('disk full sk-ant-api03-1234567890abcdefghijklmnop')
        mem.save(sid, cp)
      },
      dropFrom: (sid: string, i: number) => mem.dropFrom(sid, i),
      remove: (sid: string, i: number) => mem.remove(sid, i),
    }
    const errors: any[] = []
    const rec = new CheckpointRecorder(flakyStore, 's1', undefined, (info) => errors.push(info))
    // Step 1 succeeds: a.txt goes from 'alpha\n' -> 'step1\n'
    rec.beforeEdit(0, [f('a.txt')], 'call_1', 'Edit')
    fs.writeFileSync(f('a.txt'), 'step1\n')
    rec.afterEdit(0, [f('a.txt')], 'call_1')
    const afterStep1 = mem.list('s1')[0]!
    expect(afterStep1.steps).toHaveLength(1)
    const step1AfterHash = afterStep1.files[f('a.txt')]!.after

    // Step 2 beforeEdit fails on save: afterEdit must NOT clobber cp.files['a.txt'].after with mismatched state
    failSave = true
    rec.beforeEdit(0, [f('a.txt')], 'call_2', 'Edit')
    failSave = false
    fs.writeFileSync(f('a.txt'), 'step2\n')
    rec.afterEdit(0, [f('a.txt')], 'call_2')

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ phase: 'beforeEdit', index: 0, step: 'call_2' })
    const afterStep2 = mem.list('s1')[0]!
    expect(afterStep2.steps).toHaveLength(1)
    expect(afterStep2.files[f('a.txt')]!.after).toBe(step1AfterHash)

    // Session loop logs redacted checkpoint errors to <home>/.ode/logs/checkpoint-errors.jsonl (0o600)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cp-home-'))
    failSave = true
    const s = createSession({
      model: new ScriptedMockModel([{ toolCalls: [{ name: 'Write', input: { file_path: 'd.txt', content: 'ok\n' } }] }, { text: 'done' }]),
      cwd: dir,
      home,
      skillDirs: [],
      mode: 'auto',
      checkpoints: flakyStore,
    })
    for await (const _ of s.send('write d')) void _
    expect(read('d.txt')).toBe('ok\n')
    const logPath = path.join(home, '.ode', 'logs', 'checkpoint-errors.jsonl')
    expect(fs.existsSync(logPath)).toBe(true)
    const logText = fs.readFileSync(logPath, 'utf8')
    expect(logText).toContain('[REDACTED]')
    expect(logText).not.toContain('sk-ant-api03-')
    if (process.platform !== 'win32') expect(fs.statSync(logPath).mode & 0o777).toBe(0o600)
  })

})
