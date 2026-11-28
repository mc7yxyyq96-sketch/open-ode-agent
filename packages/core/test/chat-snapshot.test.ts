import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyStepRewind, createSession, listRestorePoints, MemorySessionStore, planStepRewind, rewindableSteps, ScriptedMockModel, SqliteSessionStore, undoRewind, type MockScript, type SessionStore } from '../src'

// INV-2c 「时光倒流」 slice 3: rewinds keep the cut-off conversation in the restore point; undo ⇄ redo over code and chat
let dir: string
const f = (n: string) => path.join(dir, n)
const read = (n: string) => (fs.existsSync(f(n)) ? fs.readFileSync(f(n), 'utf8') : undefined)
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-'))
  fs.writeFileSync(f('a.txt'), 'one\n')
  fs.writeFileSync(f('b.txt'), 'bee\n')
})
const edit = (file: string, from: string, to: string) => ({ name: 'Edit', input: { file_path: file, old_string: from, new_string: to } })
/** message 0: edit a; then one reply with two calls (edit b, write c); message 1: edit a again */
const script: MockScript = {
  turns: [
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }, { name: 'Read', input: { file_path: 'b.txt' } }] }, { toolCalls: [edit('a.txt', 'one', 'two')] }, { toolCalls: [edit('b.txt', 'bee', 'BEE'), { name: 'Write', input: { file_path: 'c.txt', content: 'sea\n' } }] }, { text: 'done' }],
    [{ toolCalls: [edit('a.txt', 'two', 'three')] }, { text: 'more' }],
  ],
}
async function run(store: SessionStore = new MemorySessionStore()) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('make changes')) void _
  for await (const _ of s.send('and a again')) void _
  return { s, store, cps: store.checkpoints!, steps: rewindableSteps(store.checkpoints!, s.id) }
}
const state = () => [read('a.txt'), read('b.txt'), read('c.txt')]
/** every tool call left in the chat has its result */
const dangling = (msgs: any[]) => {
  const calls = msgs.flatMap((m) => (m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((p: any) => p.type === 'tool-call').map((p: any) => p.toolCallId) : []))
  const results = new Set(msgs.flatMap((m) => (m.role === 'tool' ? m.content.map((p: any) => p.toolCallId) : [])))
  return calls.filter((id) => !results.has(id))
}

describe('INV-2c chat snapshots and redo', () => {
  it('a message rewind keeps the cut-off messages; undo brings code and chat back exactly, redo cuts again', async () => {
    const { s, store, cps } = await run()
    const before = structuredClone(s.messages())
    const users = before.flatMap((m, i) => (m.role === 'user' ? [i] : []))
    const r = s.rewind(users[1], { code: true, conversation: true })
    expect(s.messages()).toHaveLength(users[1])
    expect(state()).toEqual(['two\n', 'BEE\n', 'sea\n'])
    expect(listRestorePoints(cps, s.id)).toMatchObject([{ id: r.restorePoint, kind: 'rewind', conversation: true, chatMessages: before.length - users[1] }])
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u).toMatchObject({ kind: 'rewind', chat: 'restored', failed: [] })
    expect(s.messages()).toEqual(before)
    expect(state()).toEqual(['three\n', 'BEE\n', 'sea\n'])
    // redo: the same cut again, and it is undoable once more
    const rd = undoRewind({ store, checkpoints: cps, sessionId: s.id, id: u.redo })
    expect(rd).toMatchObject({ kind: 'undo', chat: 'cut' })
    expect(s.messages()).toHaveLength(users[1])
    expect(state()).toEqual(['two\n', 'BEE\n', 'sea\n'])
    undoRewind({ store, checkpoints: cps, sessionId: s.id, id: rd.redo })
    expect(s.messages()).toEqual(before)
    // a conversation-only rewind is undoable too (no files changed)
    const c = s.rewind(users[1], { code: false, conversation: true })
    expect(c.restorePoint).toBeDefined()
    undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(s.messages()).toEqual(before)
  })

  it('the chat does not come back over newer messages: files undo, the point is kept', async () => {
    const { s, store, cps } = await run()
    const users = s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : []))
    s.rewind(users[1], { code: true, conversation: true })
    for await (const _ of s.send('something else')) void _
    const n = s.messages().length
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u.chat).toBe('changed')
    expect(s.messages()).toHaveLength(n)
    expect(read('a.txt')).toBe('three\n')
    expect(listRestorePoints(cps, s.id).find((p) => p.id === u.id)).toMatchObject({ files: [] })
    expect(listRestorePoints(cps, s.id).find((p) => p.id === u.id)!.chatMessages).toBe(4)
  })

  it('step + conversation cuts before the reply that made the call: siblings go too, no dangling tool calls', async () => {
    const { s, store, cps, steps } = await run()
    const before = structuredClone(s.messages())
    const c = steps.find((x) => x.label === 'Write c.txt')!
    const plan = planStepRewind({ store, checkpoints: cps, sessionId: s.id, step: c.toolCallId, conversation: true })
    expect(plan.chat).toMatchObject({ widened: true })
    expect(plan.files.map((x) => path.basename(x.path)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])
    const r = applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: c.toolCallId, conversation: true })
    expect(r.conversation).toBe(true)
    // the first reply's edit stays, the two-call reply and everything after it are gone
    expect(state()).toEqual(['two\n', 'bee\n', undefined])
    expect(s.messages()).toHaveLength(plan.chat!.at)
    expect(s.messages().at(-1)!.role).toBe('tool')
    expect(dangling(s.messages())).toEqual([])
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/rewound the conversation to just before your step/)
    // later records joined message 0; the rest of the message's steps can still be rewound
    expect(rewindableSteps(cps, s.id).map((x) => x.label)).toEqual(['Edit a.txt'])
    // the chat goes on from here
    for await (const _ of s.send('try again')) void _
    expect(dangling(s.messages())).toEqual([])
    // undo needs the chat as it was: after a new message only the files come back
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u).toMatchObject({ kind: 'step', chat: 'changed' })
    expect(state()).toEqual(['three\n', 'BEE\n', 'sea\n'])
    expect(before.length).toBeGreaterThan(plan.chat!.at)
  })

  it('step + conversation undo restores the cut-off messages exactly; the first reply cuts the whole message', async () => {
    const { s, store, cps, steps } = await run()
    const before = structuredClone(s.messages())
    const b = steps.find((x) => x.label === 'Edit b.txt')!
    applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: b.toolCallId, conversation: true })
    expect(undoRewind({ store, checkpoints: cps, sessionId: s.id })).toMatchObject({ kind: 'step', chat: 'restored' })
    expect(s.messages()).toEqual(before)
    expect(state()).toEqual(['three\n', 'BEE\n', 'sea\n'])
    // the read-only first reply stays: the cut is just before the edit's reply
    const a = rewindableSteps(cps, s.id).find((x) => x.index === 0 && x.label === 'Edit a.txt')!
    applyStepRewind({ store, checkpoints: cps, sessionId: s.id, step: a.toolCallId, conversation: true })
    expect(s.messages()).toHaveLength(3)
    expect(state()).toEqual(['one\n', 'bee\n', undefined])
    undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(s.messages()).toEqual(before)
  })

  it('a step in the message\'s first reply: nothing of the answer would be left, so the message itself goes', async () => {
    const store = new MemorySessionStore()
    const s = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Write', input: { file_path: 'c.txt', content: 'sea\n' } }] }, { text: 'ok' }]] }), cwd: dir, skillDirs: [], mode: 'auto', store })
    for await (const _ of s.send('write c')) void _
    const [a] = rewindableSteps(store.checkpoints!, s.id)
    const r = applyStepRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id, step: a!.toolCallId, conversation: true })
    expect(r).toMatchObject({ conversation: true, index: 0, prompt: 'write c' })
    expect(s.messages()).toHaveLength(0)
    expect(read('c.txt')).toBeUndefined()
    expect(undoRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id })).toMatchObject({ kind: 'rewind', chat: 'restored' })
    expect(read('c.txt')).toBe('sea\n')
    expect(s.messages()).toHaveLength(4)
  })

  it('SQLite: the chat snapshot and its blobs survive a new process', async () => {
    const file = path.join(dir, 'sessions.db')
    const { s, steps } = await run(new SqliteSessionStore(file))
    const before = structuredClone(s.messages())
    const db = new SqliteSessionStore(file)
    applyStepRewind({ store: db, checkpoints: db.checkpoints!, sessionId: s.id, step: steps.find((x) => x.label === 'Edit b.txt')!.toolCallId, conversation: true })
    db.close()
    const again = new SqliteSessionStore(file)
    const u = undoRewind({ store: again, checkpoints: again.checkpoints!, sessionId: s.id })
    expect(u).toMatchObject({ failed: [], chat: 'restored' })
    expect(again.get(s.id)!.messages).toEqual(JSON.parse(JSON.stringify(before)))
    expect(state()).toEqual(['three\n', 'BEE\n', 'sea\n'])
    again.close()
  })
})
