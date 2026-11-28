import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPastChatsTool,
  createSession,
  findPastChat,
  forkSession,
  keptOutPastChats,
  pastChatCounts,
  pastChatPrivacy,
  setKeepOutOfPastChats,
  MemorySessionStore,
  openSessionStore,
  PAST_CHATS_TOOL,
  PastChatError,
  pastChatReadText,
  pastChatRecap,
  pastChatSearchText,
  readPastChat,
  ScriptedMockModel,
  searchPastChats,
  type SessionMeta,
  type SessionStore,
} from '../src'

const SECRET = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6'
let home: string
let proj: string
let other: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-home-'))
  proj = path.join(home, 'proj')
  other = path.join(home, 'other')
  fs.mkdirSync(proj)
  fs.mkdirSync(other)
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

let n = 0
function seed(store: SessionStore, meta: Partial<SessionMeta>, msgs: Array<[string, any]>): string {
  const id = meta.id ?? `ses_${(++n).toString().padStart(4, '0')}abcd`
  store.create({ id, cwd: proj, model: 'mock', createdAt: new Date(Date.UTC(2026, 9, 1 + n)).toISOString(), ...meta } as SessionMeta)
  store.append(id, ...msgs.map(([role, content]) => ({ role, content }) as any))
  return id
}

function fill(store: SessionStore) {
  const a = seed(store, { title: 'Fix the flaky upload test' }, [
    ['user', 'the upload test is flaky on CI, retries with jitter please'],
    ['assistant', [{ type: 'text', text: 'I added retries with jitter.' }, { type: 'tool-call', toolCallId: 't1', toolName: 'Edit', input: { file_path: 'src/upload.ts' } }]],
    ['tool', [{ type: 'tool-result', toolCallId: 't1', toolName: 'Edit', output: { type: 'text', value: 'TOOL OUTPUT HIDDEN' } }]],
    ['user', `<system-reminder>secret hidden note</system-reminder>my key is ${SECRET} keep the upload fix`],
  ])
  const b = seed(store, { cwd: other, title: 'Release notes' }, [['user', 'write release notes about upload retries']])
  const sub = seed(store, { parentId: a, title: 'helper' }, [['user', 'upload helper transcript']])
  const off = seed(store, { memory: false, title: 'private' }, [['user', 'upload private chat']])
  return { a, b, sub, off }
}

describe.each([
  ['memory store', () => new MemorySessionStore()],
  ['sqlite store', () => openSessionStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-db-')), 's.db'), legacyDir: path.join(os.tmpdir(), 'pc-no-legacy') }).store],
])('past chats (%s)', (_name, make) => {
  it('searches this folder, skips helpers, memory-off chats and the current chat', () => {
    const store = make() as SessionStore
    const { a, b, sub, off } = fill(store)
    const r = searchPastChats(store, 'upload', { cwd: proj })
    expect(r.widened).toBe(false)
    expect(r.hits.map((h) => h.id)).toEqual([a])
    expect(r.hits[0]!.here).toBe(true)
    const all = searchPastChats(store, 'upload', { cwd: proj, scope: 'all' })
    expect(all.hits.map((h) => h.id).sort()).toEqual([a, b].sort())
    expect(all.hits.map((h) => h.id)).not.toContain(sub)
    expect(all.hits.map((h) => h.id)).not.toContain(off)
    // current chat excluded
    expect(searchPastChats(store, 'upload', { cwd: proj, excludeId: a }).hits.map((h) => h.id)).toEqual([b])
  })

  it('widens to every folder when this folder has nothing, and falls back to some-of-the-words', () => {
    const store = make() as SessionStore
    const { a, b } = fill(store)
    const r = searchPastChats(store, 'release notes', { cwd: proj })
    expect(r.widened).toBe(true)
    expect(r.hits.map((h) => h.id)).toEqual([b])
    const p = searchPastChats(store, 'jitter zebra', { cwd: proj })
    expect(p.partial).toBe(true)
    expect(p.hits.map((h) => h.id)).toEqual([a])
    expect(p.hits[0]!.matched).toEqual(['jitter'])
    expect(searchPastChats(store, 'nothinglikethis', { cwd: proj, scope: 'all' }).hits).toEqual([])
  })

  it('does not count a match on the folder path alone', () => {
    const store = make() as SessionStore
    fill(store)
    expect(searchPastChats(store, 'proj', { cwd: proj, scope: 'all' }).hits).toEqual([])
  })

  it('reads a chat without tool output, hidden notes or secrets', () => {
    const store = make() as SessionStore
    const { a } = fill(store)
    const r = readPastChat(store, a.slice(0, 8))
    const text = pastChatReadText(r, proj)
    expect(text).toContain('retries with jitter')
    expect(text).toContain('(used Edit src/upload.ts)')
    expect(text).not.toContain('TOOL OUTPUT HIDDEN')
    expect(text).not.toContain('secret hidden note')
    expect(text).not.toContain(SECRET)
    expect(text).toMatch(/check the files before relying on it/)
    const s = pastChatSearchText(searchPastChats(store, 'jitter', { cwd: proj }), 'jitter')
    expect(s).toContain(a.slice(0, 8))
    expect(s).toMatch(/^1 earlier chat mentions/)
    expect(s).not.toContain(SECRET)
  })

  it('refuses short, unknown, current, helper and memory-off ids', () => {
    const store = make() as SessionStore
    const { a, sub, off } = fill(store)
    const code = (ref: string, ex?: string) => {
      try {
        findPastChat(store, ref, ex)
        return 'ok'
      } catch (e) {
        expect(e).toBeInstanceOf(PastChatError)
        return (e as PastChatError).code
      }
    }
    expect(code('ses')).toBe('not-found')
    expect(code('ses_zzzz')).toBe('not-found')
    expect(code('ses_')).toBe('ambiguous')
    expect(code(a, a)).toBe('not-allowed')
    expect(code(sub)).toBe('not-allowed')
    expect(code(off)).toBe('not-allowed')
    expect(code(a)).toBe('ok')
  })

  it('long chats: a window around the match, else the first request plus the latest', () => {
    const store = make() as SessionStore
    const msgs: Array<[string, any]> = []
    for (let i = 0; i < 60; i++) msgs.push([i % 2 ? 'assistant' : 'user', `line ${i} ${i === 30 ? 'needle here' : ''} ${'x'.repeat(200)}`])
    const id = seed(store, { title: 'long' }, msgs)
    const w = readPastChat(store, id, { around: 'needle', maxChars: 2000 })
    expect(w.lines.some((l) => l.text.includes('needle'))).toBe(true)
    expect(w.skippedBefore).toBeGreaterThan(0)
    expect(w.skippedAfter).toBeGreaterThan(0)
    const t = readPastChat(store, id, { maxChars: 2000 })
    expect(t.lines[0]!.index).toBe(0)
    expect(t.lines.at(-1)!.index).toBe(59)
    expect(t.skippedMiddle).toBeGreaterThan(0)
  })
  it('BL-250: not-remembered user messages are skipped in search, open and recap', () => {
    const store = make() as SessionStore
    // chat A: a normal message about jitter, plus a private one-shot that alone mentions "payroll-secret"
    const a = seed(store, { title: 'Fix the flaky upload test' }, [
      ['user', 'the upload test is flaky on CI, retries with jitter please'],
      ['assistant', 'I added retries with jitter.'],
      ['user', 'also my payroll-secret bonus is 42000, do not save this'],
      ['assistant', 'Understood, I will not save that.'],
    ])
    // chat B: ONLY a not-remembered message holds the unique word "moonbeam-token"
    const b = seed(store, { title: 'Quick aside' }, [
      ['user', 'moonbeam-token is sk-private-xyz for the staging API'],
      ['assistant', 'Got it, not saving.'],
      ['user', 'what is the ordinary-math-question answer?'],
      ['assistant', 'Four.'],
    ])
    store.updateMeta(a, { notRemembered: [{ index: 2, by: 'switch' }] })
    store.updateMeta(b, { notRemembered: [{ index: 0, by: 'words' }] })

    // private word in A must not produce a hit / snippet
    expect(searchPastChats(store, 'payroll-secret', { cwd: proj }).hits.map((h) => h.id)).toEqual([])
    // normal word still finds A; snippet must not be the private message
    const jitter = searchPastChats(store, 'jitter', { cwd: proj })
    expect(jitter.hits.map((h) => h.id)).toEqual([a])
    expect(jitter.hits[0]!.snippet ?? '').not.toMatch(/payroll-secret/)
    // B is not found by its private token; it is found by the later public message
    expect(searchPastChats(store, 'moonbeam-token', { cwd: proj }).hits.map((h) => h.id)).toEqual([])
    expect(searchPastChats(store, 'ordinary-math-question', { cwd: proj }).hits.map((h) => h.id)).toEqual([b])

    const readA = readPastChat(store, a)
    expect(readA.skippedNotRemembered).toBe(1)
    expect(readA.lines.map((l) => l.text).join('\n')).not.toMatch(/payroll-secret/)
    expect(pastChatReadText(readA, proj)).toMatch(/1 not-remembered message left out/)
    expect(pastChatReadText(readA, proj)).not.toMatch(/payroll-secret/)

    const readB = readPastChat(store, b)
    expect(readB.skippedNotRemembered).toBe(1)
    expect(readB.lines.some((l) => l.text.includes('moonbeam-token'))).toBe(false)
    expect(readB.lines.some((l) => l.text.includes('ordinary-math-question'))).toBe(true)
    // recap "asked" skips the private first message and uses the next user ask
    expect(pastChatRecap(store.get(b)!.meta, store.get(b)!.messages).asked).toMatch(/ordinary-math-question/)
    expect(pastChatRecap(store.get(b)!.meta, store.get(b)!.messages).asked).not.toMatch(/moonbeam/)
    // the real chat still keeps the messages
    expect(store.get(a)!.messages[2]).toMatchObject({ role: 'user' })
    expect((store.get(a)!.messages[2] as any).content).toMatch(/payroll-secret/)
  })

  it('BL-184: a chat kept out is never searched or opened, counted apart, and can be let back in', () => {
    const store = make()
    const { a, off } = fill(store)
    const at = new Date('2026-10-31T12:00:00Z')
    const r = setKeepOutOfPastChats(store, a.slice(0, -2), true, at)
    expect(r).toMatchObject({ changed: true, memoryOff: false })
    expect(store.get(a)!.meta.keepOutOfPastChats).toBe(at.toISOString())
    expect(pastChatPrivacy(store.get(a)!.meta)).toBe('kept-out')
    expect(pastChatPrivacy(store.get(off)!.meta)).toBe('memory-off')
    expect(searchPastChats(store, 'upload jitter', { cwd: proj }).hits.map((h) => h.id)).not.toContain(a)
    expect(searchPastChats(store, 'upload', { cwd: proj, scope: 'all' }).hits.map((h) => h.id)).not.toContain(a)
    expect(() => findPastChat(store, a)).toThrow(/kept that chat out/)
    expect(pastChatCounts(store, proj)).toEqual({ searchable: 1, here: 0, private: 2, memoryOff: 1, keptOut: 1 })
    expect(keptOutPastChats(store)).toEqual([{ id: a, title: 'Fix the flaky upload test', cwd: proj, when: expect.any(String), keptOutAt: at.toISOString() }])
    // again: nothing changes, the first time stays
    expect(setKeepOutOfPastChats(store, a, true, new Date('2026-11-01T00:00:00Z')).changed).toBe(false)
    expect(store.get(a)!.meta.keepOutOfPastChats).toBe(at.toISOString())
    // a copy of it stays private too
    const fork = forkSession({ store, sessionId: a }).meta
    expect(store.get(fork.id)!.meta.keepOutOfPastChats).toBe(at.toISOString())
    const offFork = forkSession({ store, sessionId: off }).meta
    expect(store.get(offFork.id)!.meta.memory).toBe(false)
    // the messages are untouched; letting it back in finds it again
    expect(store.get(a)!.messages.length).toBe(4)
    expect(setKeepOutOfPastChats(store, a, false).changed).toBe(true)
    expect(store.get(a)!.meta.keepOutOfPastChats).toBeUndefined()
    expect(searchPastChats(store, 'upload jitter', { cwd: proj }).hits.map((h) => h.id)).toContain(a)
    // memory-off chats may be kept out too (private either way); helper transcripts are refused
    expect(setKeepOutOfPastChats(store, off, true).memoryOff).toBe(true)
    expect(keptOutPastChats(store).map((x) => x.id)).not.toContain(off)
    const { sub } = fill(store)
    expect(() => setKeepOutOfPastChats(store, sub, true)).toThrow(PastChatError)
    expect(() => setKeepOutOfPastChats(store, 'zzzzzzzz', true)).toThrow(/No earlier chat/)
  })
})

describe('PastChats tool in a session', () => {
  it('is offered with memory on, searches and opens chats', async () => {
    const store = new MemorySessionStore()
    const { a } = fill(store)
    const tool = createPastChatsTool({ store, cwd: proj, sessionId: 'ses_current' })
    const r1: any = await (tool as any).execute({ query: 'jitter' }, {} as any)
    expect(r1.output).toContain(a.slice(0, 8))
    const r2: any = await (tool as any).execute({ open: a }, {} as any)
    expect(r2.isError).toBeFalsy()
    expect(r2.output).toContain('retries with jitter')
    const r3: any = await (tool as any).execute({ open: 'zz' }, {} as any)
    expect(r3.isError).toBe(true)

    const on = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], memory: true, store })
    expect(on.tools.get(PAST_CHATS_TOOL)).toBeTruthy()
    const no = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], memory: true, store, pastChats: false })
    expect(no.tools.get(PAST_CHATS_TOOL)).toBeUndefined()
    const off = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], store })
    expect(off.tools.get(PAST_CHATS_TOOL)).toBeUndefined()
    const sub = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd: proj, home, skillDirs: [], memory: true, store, agentPreamble: 'You are a sub-agent.' })
    expect(sub.tools.get(PAST_CHATS_TOOL)).toBeUndefined()
  })
})
