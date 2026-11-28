// BL-244: "memories changed while it worked" and "memory / lessons switched" rows are saved with the chat (meta.lessonNotices)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  addMemory,
  createSession,
  defineTool,
  deleteMemory,
  forkSession,
  JsonlSessionStore,
  LESSON_NOTICE_TEXT_MAX,
  MemorySessionStore,
  rewindTargets,
  ScriptedMockModel,
  SqliteSessionStore,
  withLessonNotice,
  type AgentEvent,
  type LessonNoticeEntry,
  type Session,
  type SessionStore,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lrn-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lrn-proj-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
})
const drain = async (it: AsyncIterable<AgentEvent>) => {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}
const probe = (fn: () => void) =>
  defineTool({
    name: 'Probe',
    kind: 'read',
    description: 'look around',
    inputSchema: z.object({}),
    subject: () => ({ tool: 'Probe', kind: 'read', paths: [] }),
    execute: async () => (fn(), { output: 'done' }),
  })
const twoTurns = () => new ScriptedMockModel({ turns: [[{ text: 'hello' }], [{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
const stores = {
  memory: () => null,
  jsonl: () => new JsonlSessionStore(path.join(home, 'sessions')),
  sqlite: () => new SqliteSessionStore(path.join(home, 'sessions.db')),
} as const

describe('BL-244: helpers', () => {
  const mem = (index: number, id: string, change: 'added' | 'forgotten', text = id): LessonNoticeEntry => ({ index, at: 'x', type: 'memory', items: [{ id, text, scope: 'user', change }] })
  const sw = (index: number, memory: boolean, changed: Array<'memory' | 'experience'>): LessonNoticeEntry => ({ index, at: 'x', type: 'switched', memory, experience: memory, changed, memories: 2, lessons: 1 })
  it('memory rows at the same point join; at another point (or after another kind) they stay separate', () => {
    let l = withLessonNotice(undefined, mem(3, 'm1', 'added'))
    l = withLessonNotice(l, mem(3, 'm1', 'forgotten'))
    expect(l).toHaveLength(1)
    expect((l[0] as any).items.map((i: any) => i.change)).toEqual(['added', 'forgotten'])
    l = withLessonNotice(l, mem(5, 'm2', 'added'))
    l = withLessonNotice(l, { index: 5, at: 'x', type: 'refreshed', items: [{ id: 'e', title: 'e', change: 'edited' }] })
    l = withLessonNotice(l, mem(5, 'm3', 'added'))
    expect(l.map((x) => x.type)).toEqual(['memory', 'memory', 'refreshed', 'memory'])
  })
  it('switch rows at the same point join (latest state wins, both parts listed)', () => {
    let l = withLessonNotice(undefined, sw(4, false, ['experience']))
    l = withLessonNotice(l, sw(4, true, ['memory']))
    expect(l).toEqual([{ index: 4, at: 'x', type: 'switched', memory: true, experience: true, changed: ['memory', 'experience'], memories: 2, lessons: 1 }])
    expect(withLessonNotice(l, sw(6, false, ['memory']))).toHaveLength(2)
  })
  it('a long memory text is cut to a reminder', () => {
    const l = withLessonNotice(undefined, mem(1, 'm', 'added', 'x'.repeat(5000)))
    const text = (l[0] as any).items[0].text as string
    expect(text.length).toBe(LESSON_NOTICE_TEXT_MAX)
    expect(text.endsWith('…')).toBe(true)
  })
})

describe('BL-244: saved by a working chat', () => {
  for (const kind of ['memory', 'jsonl', 'sqlite'] as const) {
    it(`${kind}: a memory changed mid-turn is saved where it happened; rewind and fork keep only earlier rows`, async () => {
      const store: SessionStore = stores[kind]() ?? new MemorySessionStore()
      const gone = addMemory(home, { text: 'Tabs for indentation' }).memory.id
      let added = ''
      const s = createSession({
        model: twoTurns(),
        cwd: proj,
        home,
        skillDirs: [],
        memory: true,
        store,
        extraTools: [
          probe(() => {
            added = addMemory(home, { text: 'Answer in Chinese from now on' }).memory.id
            deleteMemory(home, gone)
          }),
        ],
      })
      await drain(s.send('hi'))
      const ev = await drain(s.send('go'))
      expect(ev.some((e) => e.type === 'memory.refreshed')).toBe(true)
      const saved = store.get(s.id)!
      const ln = saved.meta.lessonNotices!
      expect(ln).toHaveLength(1)
      expect(ln[0]).toMatchObject({ type: 'memory' })
      expect((ln[0] as Extract<LessonNoticeEntry, { type: 'memory' }>).items).toEqual(
        expect.arrayContaining([
          { id: added, text: 'Answer in Chinese from now on', scope: 'user', change: 'added' },
          { id: gone, text: 'Tabs for indentation', scope: 'user', change: 'forgotten' },
        ]),
      )
      const users = rewindTargets(saved.messages)
      expect(ln[0]!.index).toBeGreaterThan(users[1]!)
      expect(ln[0]!.index).toBeLessThan(saved.messages.length)
      if (kind !== 'memory') expect(stores[kind]()!.get(s.id)!.meta.lessonNotices).toEqual(ln)
      expect(store.get(forkSession({ store, sessionId: s.id, index: users[1]! }).meta.id)!.meta.lessonNotices).toBeUndefined()
      expect(store.get(forkSession({ store, sessionId: s.id, index: saved.messages.length }).meta.id)!.meta.lessonNotices).toEqual(ln)
      s.rewind(users[1]!, { code: false, conversation: true })
      expect(store.get(s.id)!.meta.lessonNotices).toEqual([])
    })
  }

  it('memory switched off mid-turn is saved with the state the agent then had', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const store = new SqliteSessionStore(path.join(home, 'sessions.db'))
    let s!: Session
    s = createSession({ model: twoTurns(), cwd: proj, home, skillDirs: [], memory: true, store, extraTools: [probe(() => s.setLearning({ memory: false }))] })
    await drain(s.send('hi'))
    const ev = await drain(s.send('go'))
    const live = ev.find((e) => e.type === 'learning.switched')!
    const saved = new SqliteSessionStore(path.join(home, 'sessions.db')).get(s.id)!
    expect(saved.meta.lessonNotices).toEqual([
      { index: expect.any(Number), at: expect.any(String), type: 'switched', memory: false, experience: false, changed: ['memory', 'experience'], memories: 0, lessons: 0 },
    ])
    const { type: _t, ...fields } = live as Extract<AgentEvent, { type: 'learning.switched' }>
    expect(saved.meta.lessonNotices![0]).toMatchObject(fields)
    expect(saved.meta.lessonNotices![0]!.index).toBeLessThan(saved.messages.length)
  })

  it('a quiet chat with memory on saves nothing', async () => {
    addMemory(home, { text: 'Use pnpm, not npm' })
    const store = new MemorySessionStore()
    const s = createSession({ model: twoTurns(), cwd: proj, home, skillDirs: [], memory: true, store, extraTools: [probe(() => {})] })
    await drain(s.send('hi'))
    await drain(s.send('go'))
    expect(store.get(s.id)!.meta.lessonNotices).toBeUndefined()
  })
})
