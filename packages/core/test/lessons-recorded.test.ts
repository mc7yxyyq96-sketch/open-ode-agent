// BL-238: the "lesson recorded" chip is saved with the chat (meta.lessonsRecorded) so reopening shows it again
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  forkSession,
  JsonlSessionStore,
  LESSONS_RECORDED_MAX,
  lessonsRecordedUpTo,
  MemorySessionStore,
  PROPOSE_EXPERIENCE_TOOL,
  rewindTargets,
  ScriptedMockModel,
  SqliteSessionStore,
  withLessonsRecorded,
  type SessionStore,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lr-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lr-proj-'))
})
const propose = (title: string) => ({ name: PROPOSE_EXPERIENCE_TOOL, input: { kind: 'rule', title, text: `${title} — always.`, note: 'it worked' } })
const drain = async (it: AsyncIterable<unknown>) => {
  for await (const _ of it) void _
}

async function chat(store: SessionStore) {
  const model = new ScriptedMockModel({
    turns: [
      [{ toolCalls: [propose('Unit tests need --run')] }, { text: 'Fixed.' }],
      [{ text: 'Nothing to learn here.' }],
      [{ toolCalls: [propose('Prefer small commits')] }, { text: 'Committed.' }],
    ],
  })
  const s = createSession({ model, cwd: proj, home, skillDirs: [], mode: 'default', memory: true, store })
  await drain(s.send('fix the test'))
  await drain(s.send('what next?'))
  await drain(s.send('commit it'))
  return s
}

describe('BL-238: lesson chips saved with the chat', () => {
  it('helpers: keep the newest 50, filter up to a message', () => {
    let list: ReturnType<typeof withLessonsRecorded> | undefined
    for (let i = 0; i < LESSONS_RECORDED_MAX + 5; i++) list = withLessonsRecorded(list, { index: i, at: 'x', items: [] })
    expect(list).toHaveLength(LESSONS_RECORDED_MAX)
    expect(list![0]!.index).toBe(5)
    expect(lessonsRecordedUpTo(list, 7).map((l) => l.index)).toEqual([5, 6, 7])
    expect(lessonsRecordedUpTo(undefined, 3)).toEqual([])
  })

  for (const kind of ['memory', 'jsonl', 'sqlite'] as const) {
    it(`${kind}: each teaching turn is saved where it ended; rewind and fork keep only earlier turns`, async () => {
      const mk = () =>
        kind === 'memory' ? null : kind === 'jsonl' ? new JsonlSessionStore(path.join(home, 'sessions')) : new SqliteSessionStore(path.join(home, 'sessions.db'))
      const store: SessionStore = mk() ?? new MemorySessionStore()
      const s = await chat(store)
      const saved = store.get(s.id)!
      const lr = saved.meta.lessonsRecorded!
      expect(lr).toHaveLength(2)
      const users = rewindTargets(saved.messages)
      expect(users).toHaveLength(3)
      // turn 1 ended right before the second user message; turn 3 at the end of the chat
      expect(lr[0]).toMatchObject({ index: users[1], items: [expect.objectContaining({ title: 'Unit tests need --run', kind: 'rule', status: 'candidate', runs: 1, created: true })] })
      expect(lr[1]!.index).toBe(saved.messages.length)
      expect(lr[1]!.items[0]!.title).toBe('Prefer small commits')
      expect(Date.parse(lr[0]!.at)).not.toBeNaN()
      // reopened from disk: still there
      if (kind !== 'memory') expect(mk()!.get(s.id)!.meta.lessonsRecorded).toEqual(lr)
      // fork before the third message: only the first chip comes along; the source keeps both
      const f = forkSession({ store, sessionId: s.id, index: users[2]! })
      expect(store.get(f.meta.id)!.meta.lessonsRecorded).toEqual([lr[0]])
      const plain = forkSession({ store, sessionId: s.id, index: users[0]! })
      expect(store.get(plain.meta.id)!.meta.lessonsRecorded).toBeUndefined()
      expect(store.get(s.id)!.meta.lessonsRecorded).toHaveLength(2)
      // rewind to the third message drops the last chip; to the first drops all
      s.rewind(users[2]!, { code: false, conversation: true })
      expect(store.get(s.id)!.meta.lessonsRecorded).toEqual([lr[0]])
      s.rewind(users[0]!, { code: false, conversation: true })
      expect(store.get(s.id)!.meta.lessonsRecorded).toEqual([])
    })
  }

  it('a turn that teaches nothing saves nothing', async () => {
    const store = new MemorySessionStore()
    const s = createSession({ model: new ScriptedMockModel({ turns: [[{ text: 'hi' }]] }), cwd: proj, home, skillDirs: [], memory: true, store })
    await drain(s.send('hello'))
    expect(store.get(s.id)!.meta.lessonsRecorded).toBeUndefined()
  })
})
