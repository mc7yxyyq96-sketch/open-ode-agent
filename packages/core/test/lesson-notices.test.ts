// BL-242: "lesson retired automatically" and "lessons changed while it worked" rows are saved with the chat (meta.lessonNotices)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createSession,
  defineTool,
  EXPERIENCE_HARM_MIN_FAILS,
  forkSession,
  JsonlSessionStore,
  LESSON_NOTICES_MAX,
  lessonNoticesUpTo,
  MemorySessionStore,
  promoteExperience,
  PROPOSE_EXPERIENCE_TOOL,
  recordSuccessfulRun,
  retireExperience,
  rewindTargets,
  ScriptedMockModel,
  SqliteSessionStore,
  withLessonNotice,
  type AgentEvent,
  type LessonNoticeEntry,
  type SessionStore,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ln-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ln-proj-'))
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
const active = (title: string) => {
  const id = recordSuccessfulRun(home, { sessionId: 's0', cwd: proj, proposals: [{ kind: 'rule', title, text: `${title}: do it every single time.` }], now: new Date(Date.now() - 60_000) })[0]!.item.id
  promoteExperience(home, id, { force: true, now: new Date(Date.now() - 50_000) })
  return id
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
const refreshed = (index: number, ...items: Array<{ id: string; change: 'retired' | 'edited' }>): LessonNoticeEntry => ({ index, at: 'x', type: 'refreshed', items: items.map((i) => ({ ...i, title: i.id })) })

describe('BL-242: retired / changed-lesson rows saved with the chat', () => {
  it('helpers: newest 50 kept, refreshed rows at the same point join, filter up to a message', () => {
    let list: LessonNoticeEntry[] | undefined
    for (let i = 0; i < LESSON_NOTICES_MAX + 3; i++) list = withLessonNotice(list, refreshed(i, { id: `e${i}`, change: 'edited' }))
    expect(list).toHaveLength(LESSON_NOTICES_MAX)
    expect(list![0]!.index).toBe(3)
    // a second refresh at the same point joins the last row instead of adding one
    list = withLessonNotice(list, refreshed(LESSON_NOTICES_MAX + 2, { id: 'x', change: 'retired' }))
    expect(list).toHaveLength(LESSON_NOTICES_MAX)
    expect((list!.at(-1) as Extract<LessonNoticeEntry, { type: 'refreshed' }>).items.map((i) => i.id)).toEqual([`e${LESSON_NOTICES_MAX + 2}`, 'x'])
    // a retired row at the same point stays its own row
    list = withLessonNotice(list, { index: LESSON_NOTICES_MAX + 2, at: 'x', type: 'retired', items: [] })
    expect(list!.at(-1)!.type).toBe('retired')
    expect(list).toHaveLength(LESSON_NOTICES_MAX)
    expect(lessonNoticesUpTo(list, 6).map((l) => l.index)).toEqual([4, 5, 6])
    expect(lessonNoticesUpTo(undefined, 5)).toEqual([])
  })

  for (const kind of ['memory', 'jsonl', 'sqlite'] as const) {
    it(`${kind}: a lesson changed mid-turn is saved where it happened; rewind and fork keep only earlier rows`, async () => {
      const mk = () =>
        kind === 'memory' ? null : kind === 'jsonl' ? new JsonlSessionStore(path.join(home, 'sessions')) : new SqliteSessionStore(path.join(home, 'sessions.db'))
      const store: SessionStore = mk() ?? new MemorySessionStore()
      const id = active('Rebuild twice')
      const model = new ScriptedMockModel({ turns: [[{ text: 'hello' }], [{ toolCalls: [{ name: 'Probe', input: {} }] }, { text: 'finished' }]] })
      const s = createSession({ model, cwd: proj, home, skillDirs: [], memory: true, store, extraTools: [probe(() => retireExperience(home, id, new Date(), 'too slow'))] })
      await drain(s.send('hi'))
      const ev = await drain(s.send('go'))
      expect(ev.some((e) => e.type === 'experience.refreshed')).toBe(true)
      const saved = store.get(s.id)!
      const ln = saved.meta.lessonNotices!
      expect(ln).toHaveLength(1)
      expect(ln[0]).toMatchObject({ type: 'refreshed', items: [{ id, title: 'Rebuild twice', change: 'retired' }] })
      // saved after the tool result, before the final answer
      expect(ln[0]!.index).toBeGreaterThan(rewindTargets(saved.messages)[1]!)
      expect(ln[0]!.index).toBeLessThan(saved.messages.length)
      expect(Date.parse(ln[0]!.at)).not.toBeNaN()
      if (kind !== 'memory') expect(mk()!.get(s.id)!.meta.lessonNotices).toEqual(ln)
      const users = rewindTargets(saved.messages)
      // fork at the second message: nothing comes along; fork at the end keeps it
      expect(store.get(forkSession({ store, sessionId: s.id, index: users[1]! }).meta.id)!.meta.lessonNotices).toBeUndefined()
      expect(store.get(forkSession({ store, sessionId: s.id, index: saved.messages.length }).meta.id)!.meta.lessonNotices).toEqual(ln)
      s.rewind(users[1]!, { code: false, conversation: true })
      expect(store.get(s.id)!.meta.lessonNotices).toEqual([])
    })
  }

  it('an automatic retirement is saved at the end of the turn that caused it', async () => {
    const id = active('Always rerun the full build')
    const propose = { name: PROPOSE_EXPERIENCE_TOOL, input: { kind: 'rule', title: 'Other', text: 'Some other lesson text here.' } }
    let store = new MemorySessionStore()
    let sid = ''
    for (let k = 0; k < EXPERIENCE_HARM_MIN_FAILS; k++) {
      store = new MemorySessionStore()
      const s = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [propose] }, { toolCalls: [propose] }, { text: 'late' }]] }), cwd: proj, home, skillDirs: [], memory: true, maxSteps: 1, store })
      await drain(s.send('go'))
      sid = s.id
      if (k < EXPERIENCE_HARM_MIN_FAILS - 1) expect(store.get(sid)!.meta.lessonNotices).toBeUndefined()
    }
    const saved = store.get(sid)!
    expect(saved.meta.lessonNotices).toEqual([
      { index: saved.messages.length, at: expect.any(String), type: 'retired', items: [expect.objectContaining({ id, kind: 'rule', title: 'Always rerun the full build', failed: 3, ok: 0, reason: expect.any(String) })] },
    ])
  })

  it('a quiet chat saves nothing', async () => {
    const store = new MemorySessionStore()
    const s = createSession({ model: new ScriptedMockModel({ turns: [[{ text: 'hi' }]] }), cwd: proj, home, skillDirs: [], memory: true, store })
    await drain(s.send('hello'))
    expect(store.get(s.id)!.meta.lessonNotices).toBeUndefined()
  })
})
