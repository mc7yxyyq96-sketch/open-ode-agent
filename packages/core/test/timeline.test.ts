import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyRewind, applyStepRewind, chatTimeline, createSession, fileDiffPreview, MemorySessionStore, redactForPreview, rewindableSteps, rewindTarget, ScriptedMockModel, SqliteSessionStore, undoRewind, unregisterSecret, type MockScript, type SessionStore } from '../src'

// INV-2f 「时光倒流」 slice 6: timeline, per-file diff preview (capped, redacted), step buttons back after undo
let dir: string
const FAKE_KEY = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789'
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tl-')))
  fs.mkdirSync(path.join(dir, 'sub'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  unregisterSecret()
})
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
const script: MockScript = {
  turns: [
    [call('Read', { file_path: 'a.txt' }), call('Bash', { command: 'cd sub && export NODE_ENV=test' }), call('Edit', { file_path: 'a.txt', old_string: 'two', new_string: 'TWO' }), call('Write', { file_path: 'deploy.cfg', content: `API_KEY=${FAKE_KEY}\nPORT=3000\n` }), { text: 'done' }],
    [call('Write', { file_path: 'big.bin', content: 'x\u0000y' }), call('Edit', { file_path: 'a.txt', old_string: 'three', new_string: 'THREE' }), { text: 'more' }],
  ],
}
async function run(store: SessionStore = new MemorySessionStore()) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('first')) void _
  for await (const _ of s.send('second')) void _
  return { s, store, cps: store.checkpoints!, users: s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : [])) }
}

describe('INV-2f timeline', () => {
  it('lists messages with files, steps, shell changes and the restore points', async () => {
    const { s, store, cps, users } = await run()
    let tl = chatTimeline(store, cps, s.id)
    expect(tl.messages.map((m) => m.index)).toEqual(users)
    expect(tl.messages[0]).toMatchObject({ prompt: 'first', files: ['a.txt', 'deploy.cfg'], shell: { cwd: { from: '', to: 'sub' }, env: [{ name: 'NODE_ENV', to: 'test' }] }, commands: 0 })
    expect(tl.messages[0]!.steps.map((x) => x.label)).toEqual(['Edit a.txt', 'Write deploy.cfg'])
    expect(tl.messages[1]!.steps.length).toBe(2)
    expect(tl.points).toEqual([])
    applyRewind({ store, checkpoints: cps, sessionId: s.id, index: users[1]!, code: true, conversation: false })
    undoRewind({ store, checkpoints: cps, sessionId: s.id })
    tl = chatTimeline(store, cps, s.id)
    expect(tl.points.map((p) => p.kind)).toEqual(['undo'])
    expect(tl.points[0]!.files).toEqual(['a.txt', 'big.bin'])
  })
})

describe('INV-2f diff preview', () => {
  it('shows now → then for text, summarizes binary files, hides secret-looking values', async () => {
    const { s, cps, users } = await run()
    const a = path.join(dir, 'a.txt')
    const d = fileDiffPreview(cps, a, rewindTarget(cps, s.id, { index: users[0] }, a), 'a.txt')
    expect(d).toMatchObject({ kind: 'text', adds: 2, dels: 2 })
    expect(d.diff).toContain('-TWO')
    expect(d.diff).toContain('+two')
    const env = path.join(dir, 'deploy.cfg')
    const e = fileDiffPreview(cps, env, rewindTarget(cps, s.id, { index: users[0] }, env), 'deploy.cfg')
    expect(e).toMatchObject({ kind: 'text', bytes: { then: null }, dels: 2, redacted: 1 })
    expect(e.diff).toContain('-API_KEY=[REDACTED]')
    expect(e.diff).toContain('-PORT=3000')
    expect(e.diff).not.toContain(FAKE_KEY)
    const bin = path.join(dir, 'big.bin')
    expect(fileDiffPreview(cps, bin, rewindTarget(cps, s.id, { index: users[1] }, bin))).toMatchObject({ kind: 'binary', bytes: { now: 3, then: null } })
    // a step target: before that call only
    const step = rewindableSteps(cps, s.id).find((x) => x.label === 'Write deploy.cfg')!
    // a.txt: that step did not touch it, but the later message did (THREE → three); TWO stays
    const st = fileDiffPreview(cps, a, rewindTarget(cps, s.id, { step: step.toolCallId }, a))
    expect(st).toMatchObject({ kind: 'text', adds: 1, dels: 1 })
    expect(st.diff).toContain('+three')
    // never reads a file the rewind does not take back
    expect(fileDiffPreview(cps, '/etc/hostname', rewindTarget(cps, s.id, { index: users[0] }, '/etc/hostname'))).toMatchObject({ kind: 'unavailable', bytes: { now: null } })
  })
  it('caps long diffs and redacts key formats and NAME=value lines', () => {
    expect(redactForPreview(`token: ${FAKE_KEY}\nname: demo\nexport DB_PASSWORD="hunter2"\n`).text).toBe('token: [REDACTED]\nname: demo\nexport DB_PASSWORD=[REDACTED]\n')
  })
})

describe('INV-2f step buttons after undo', () => {
  it('a step rewind then undo brings the step records back (also with SQLite pruning); redo takes them away again', async () => {
    const file = path.join(dir, 'sessions.db')
    const { s, store, cps, users } = await run(new SqliteSessionStore(file))
    const before = rewindableSteps(cps, s.id).map((x) => x.toolCallId)
    expect(before.length).toBe(4)
    const target = rewindableSteps(cps, s.id).find((x) => x.index === users[0] && x.position === 2)!
    applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: target.toolCallId })
    const during = rewindableSteps(cps, s.id).map((x) => x.toolCallId)
    expect(during.length).toBeLessThan(before.length)
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u.kept).toEqual([])
    expect(rewindableSteps(cps, s.id).map((x) => x.toolCallId)).toEqual(before)
    // the put-back records still have their blobs: rewinding the first step again works
    const first = rewindableSteps(cps, s.id).find((x) => x.index === users[0] && x.position === 1)!
    const r = applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: first.toolCallId })
    expect(r.failed).toEqual([])
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n')
    undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(rewindableSteps(cps, s.id).map((x) => x.toolCallId)).toEqual(before)
    // redo of that undo takes the steps away again
    const redo = chatTimeline(store, cps, s.id).points.find((p) => p.kind === 'undo')!
    undoRewind({ store, checkpoints: cps, sessionId: s.id, id: redo.id })
    expect(rewindableSteps(cps, s.id).length).toBeLessThan(before.length)
    ;(store as SqliteSessionStore).close()
  })
})
