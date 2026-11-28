import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyRewind,
  createSession,
  forkSession,
  forkTargets,
  MemorySessionStore,
  rewindTargets,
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-fork-'))
  fs.writeFileSync(f('a.txt'), 'alpha\n')
})

const script: MockScript = {
  turns: [
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] },
      { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'alpha', new_string: 'ALPHA' } }] },
      { text: 'Turn one done.' },
    ],
    [{ text: 'Turn two done.' }],
    [{ text: 'Fork turn done.' }],
  ],
}

async function run(store: SessionStore) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('make it loud')) void _
  for await (const _ of s.send('now summarize')) void _
  store.updateMeta(s.id, { title: 'Loud a', thinking: 'high', mode: 'auto' })
  return s
}

describe('forkSession', () => {
  for (const kind of ['memory', 'sqlite'] as const) {
    it(`${kind}: forks before a user message, keeps the source intact and copies earlier checkpoints`, async () => {
      const store = kind === 'memory' ? new MemorySessionStore() : new SqliteSessionStore(path.join(dir, 'sessions.db'))
      const s = await run(store)
      const before = structuredClone(store.get(s.id)!)
      const [, second] = rewindTargets(before.messages)
      const r = forkSession({ store, sessionId: s.id, index: second! })
      expect(r.prompt).toBe('now summarize')
      expect(r.copied).toBe(second)
      expect(r.checkpoints).toBe(1)
      const fork = store.get(r.meta.id)!
      expect(fork.messages).toEqual(before.messages.slice(0, second))
      expect(fork.meta).toMatchObject({ cwd: dir, model: before.meta.model, mode: 'auto', thinking: 'high', title: 'Loud a (fork)' })
      expect(fork.meta.forkedFrom).toMatchObject({ id: s.id, index: second, title: 'Loud a', prompt: 'now summarize' })
      expect(store.get(s.id)!.messages).toEqual(before.messages)
      expect(store.get(s.id)!.meta.forkedFrom).toBeUndefined()
      // the fork can still undo the edit it inherited
      expect(read('a.txt')).toBe('ALPHA\n')
      applyRewind({ store, checkpoints: store.checkpoints!, sessionId: r.meta.id, index: 0, code: true, conversation: true })
      expect(read('a.txt')).toBe('alpha\n')
      expect(store.get(r.meta.id)!.messages).toHaveLength(0)
      // …and that did not touch the source's history or checkpoints
      expect(store.get(s.id)!.messages).toHaveLength(before.messages.length)
      expect(store.checkpoints!.list(s.id)).toHaveLength(1)
    })
  }

  it('copies the whole conversation and the two branches continue independently (persisted)', async () => {
    const file = path.join(dir, 'sessions.db')
    const store = new SqliteSessionStore(file)
    const s = await run(store)
    const n = s.messages().length
    const r = forkSession({ store, sessionId: s.id })
    expect(r.prompt).toBe('')
    expect(r.copied).toBe(n)
    const again = new SqliteSessionStore(file)
    const child = createSession({ model: new ScriptedMockModel({ turns: [script.turns[2]!] }), cwd: dir, skillDirs: [], mode: 'auto', store: again, sessionId: r.meta.id })
    for await (const _ of child.send('only in the fork')) void _
    expect(again.get(r.meta.id)!.messages.length).toBeGreaterThan(n)
    expect(userText(again.get(r.meta.id)!.messages[n])).toBe('only in the fork')
    expect(again.get(s.id)!.messages).toHaveLength(n)
    expect(again.get(r.meta.id)!.meta.forkedFrom?.id).toBe(s.id)
    expect(again.get(r.meta.id)!.meta.forkedFrom).not.toHaveProperty('prompt')
    // forking a fork doesn't stack suffixes
    expect(forkSession({ store: again, sessionId: r.meta.id }).meta.title).toBe('Loud a (fork)')
  })

  it('keeps only compactions inside the copied range and rejects bad targets', async () => {
    const store = new MemorySessionStore()
    const s = await run(store)
    const [, second] = rewindTargets(s.messages())
    const rec = (index: number) => ({ index, summary: `s${index}`, message: 'm', reason: 'manual' as const, beforeTokens: 1, afterTokens: 1, at: '' })
    store.updateMeta(s.id, { compactions: [rec(1), rec(second! + 1)], rewindNote: 'note' })
    const r = forkSession({ store, sessionId: s.id, index: second! })
    expect(store.get(r.meta.id)!.meta.compactions?.map((c) => c.index)).toEqual([1])
    expect(store.get(r.meta.id)!.meta.rewindNote).toBeUndefined()
    expect(store.get(forkSession({ store, sessionId: s.id }).meta.id)!.meta.rewindNote).toBe('note')
    expect(() => forkSession({ store, sessionId: s.id, index: 1 })).toThrow(/not a user message/)
    expect(() => forkSession({ store, sessionId: s.id, index: 999 })).toThrow(/bad fork index/)
    expect(() => forkSession({ store, sessionId: 'nope' })).toThrow(/Unknown session/)
    expect(forkTargets(s.messages())).toEqual([...rewindTargets(s.messages()), s.messages().length])
    // a fork before the first message is an empty session in the same folder
    const empty = forkSession({ store, sessionId: s.id, index: 0 })
    expect(empty.copied).toBe(0)
    expect(empty.prompt).toBe('make it loud')
  })
})
