// the "Don't remember this message" switch (send option dontRemember) and the per-message tag (meta.notRemembered)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  DONT_REMEMBER_NOTE,
  forkSession,
  JsonlSessionStore,
  MemorySessionStore,
  NOT_REMEMBERED_MAX,
  notRememberedBefore,
  rewindTargets,
  ScriptedMockModel,
  SqliteSessionStore,
  withNotRemembered,
  type AgentEvent,
  type SessionStore,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-nr-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-nr-proj-'))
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
const RULE = 'Always use 2 spaces for indentation in this project'
const model = () => new ScriptedMockModel({ turns: [[{ text: 'ok' }], [{ text: 'ok' }], [{ text: 'ok' }]] })
// the newest user message of a model call (the note belongs to that message only)
const promptText = (m: ScriptedMockModel, call: number) => JSON.stringify((m.calls[call]?.prompt ?? []).filter((x: { role: string }) => x.role === 'user').pop() ?? null)

describe('helpers', () => {
  it('one tag per message (the latest wins), in order, capped', () => {
    let l = withNotRemembered(undefined, { index: 6, by: 'words' })
    l = withNotRemembered(l, { index: 2, by: 'words' })
    l = withNotRemembered(l, { index: 6, by: 'switch' })
    expect(l).toEqual([
      { index: 2, by: 'words' },
      { index: 6, by: 'switch' },
    ])
    let big = l
    for (let i = 10; i < 10 + NOT_REMEMBERED_MAX + 5; i++) big = withNotRemembered(big, { index: i, by: 'switch' })
    expect(big).toHaveLength(NOT_REMEMBERED_MAX)
    expect(big[big.length - 1]!.index).toBe(10 + NOT_REMEMBERED_MAX + 4)
    expect(notRememberedBefore(l, 6)).toEqual([{ index: 2, by: 'words' }])
    expect(notRememberedBefore(undefined, 6)).toEqual([])
  })
})

describe('sending with the switch on', () => {
  for (const kind of ['memory', 'jsonl', 'sqlite'] as const) {
    it(`${kind}: nothing is suggested, the agent is told, the message is tagged; rewind and fork keep only earlier tags`, async () => {
      const make = (): SessionStore => (kind === 'jsonl' ? new JsonlSessionStore(path.join(home, 'sessions')) : kind === 'sqlite' ? new SqliteSessionStore(path.join(home, 'sessions.db')) : new MemorySessionStore())
      const store = make()
      const m = model()
      const s = createSession({ model: m, cwd: proj, home, skillDirs: [], memory: true, store })
      const first = await drain(s.send(RULE, { remember: false, dontRemember: true }))
      expect(first.some((e) => e.type === 'memory.suggested')).toBe(false)
      expect(promptText(m, 0)).toContain('Don')
      expect(promptText(m, 0)).toContain(JSON.stringify(DONT_REMEMBER_NOTE).slice(1, 40))
      const second = await drain(s.send(RULE))
      expect(second.some((e) => e.type === 'memory.suggested')).toBe(true)
      expect(promptText(m, 1)).not.toContain(JSON.stringify(DONT_REMEMBER_NOTE).slice(1, 40))
      await drain(s.send("Use tabs here, but don't remember this"))
      const saved = store.get(s.id)!
      const users = rewindTargets(saved.messages)
      expect(saved.meta.notRemembered).toEqual([
        { index: users[0]!, by: 'switch' },
        { index: users[2]!, by: 'words' },
      ])
      if (kind !== 'memory') expect(make().get(s.id)!.meta.notRemembered).toEqual(saved.meta.notRemembered)
      expect(store.get(forkSession({ store, sessionId: s.id, index: users[2]! }).meta.id)!.meta.notRemembered).toEqual([{ index: users[0]!, by: 'switch' }])
      s.rewind(users[1]!, { code: false, conversation: true })
      expect(store.get(s.id)!.meta.notRemembered).toEqual([{ index: users[0]!, by: 'switch' }])
    })
  }

  it('plain remember: false (internal sends) is not tagged and adds no note', async () => {
    const store = new MemorySessionStore()
    const m = model()
    const s = createSession({ model: m, cwd: proj, home, skillDirs: [], memory: true, store })
    const ev = await drain(s.send(RULE, { remember: false }))
    expect(ev.some((e) => e.type === 'memory.suggested')).toBe(false)
    expect(promptText(m, 0)).not.toContain(JSON.stringify(DONT_REMEMBER_NOTE).slice(1, 40))
    expect(store.get(s.id)!.meta.notRemembered).toBeUndefined()
  })
})

it('carries the private choice through merged steering into the prompt and the reopened conversation', async () => {
  const model = new ScriptedMockModel([{ text: 'Working' }, { text: 'Updated' }])
  const store = new MemorySessionStore()
  const s = createSession({ cwd: proj, home, skillDirs: [], model, store })
  const events: AgentEvent[] = []
  for await (const e of s.send('Review the list')) {
    events.push(e)
    if (e.type === 'step.start' && model.calls.length === 0) {
      s.steer('check part one', 'public')
      s.steer('include private note', 'private', undefined, false)
    }
  }
  const applied = events.find(e => e.type === 'steer.applied')
  expect(applied).toMatchObject({ ids: ['public', 'private'], notRemembered: 'switch' })
  expect(store.get(s.id)!.meta.notRemembered).toEqual([{ index: applied!.index, by: 'switch' }])
  expect(JSON.stringify(model.calls.at(-1)!.prompt)).toContain('don\'t save anything from it as a memory')
})
