import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPastChatsTool,
  MemorySessionStore,
  openSessionStore,
  pastChatChangedFiles,
  pastChatRecap,
  pastChatRecapLine,
  pastChatsTouching,
  readPastChat,
  recentPastChats,
  searchPastChats,
  setKeepOutOfPastChats,
  type SessionMeta,
  type SessionStore,
} from '../src'

// BL-186: recaps for earlier chats, the latest chats, and the chats that changed a file (no model call)
const SECRET = 'sk-' + 'q1W2e3R4t5Y6u7I8o9P0a1S2d3F4g5H6'
let home: string
let proj: string
let other: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-home-'))
  proj = path.join(home, 'proj')
  other = path.join(home, 'other')
  fs.mkdirSync(proj)
  fs.mkdirSync(other)
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

let n = 0
function seed(store: SessionStore, meta: Partial<SessionMeta>, msgs: Array<[string, any]>): string {
  const id = meta.id ?? `ses_${(++n).toString().padStart(4, '0')}wxyz`
  store.create({ id, cwd: proj, model: 'mock', createdAt: new Date(Date.UTC(2026, 9, 1, n)).toISOString(), ...meta } as SessionMeta)
  if (msgs.length) store.append(id, ...msgs.map(([role, content]) => ({ role, content }) as any))
  return id
}
const call = (id: string, toolName: string, input: any) => ({ type: 'tool-call', toolCallId: id, toolName, input })
const result = (id: string, toolName: string, value: string) => ['tool', [{ type: 'tool-result', toolCallId: id, toolName, output: { type: 'text', value } }]] as [string, any]

function fill(store: SessionStore) {
  const a = seed(store, { title: 'Upload retries' }, [
    ['user', `<system-reminder>HIDDEN</system-reminder>make the upload retry with jitter, key ${SECRET}`],
    ['assistant', [{ type: 'text', text: 'Looking.' }, call('e1', 'Edit', { file_path: 'src/upload.ts' }), call('e2', 'Write', { file_path: path.join(proj, 'test/upload.test.ts') }), call('e3', 'Edit', { file_path: 'src/broken.ts' }), call('b1', 'Bash', { command: 'pnpm test' })]],
    result('e1', 'Edit', 'ok'),
    result('e2', 'Write', 'ok'),
    result('e3', 'Edit', 'Error: old_string not found'),
    result('b1', 'Bash', 'passed'),
    ['assistant', [call('e4', 'Edit', { file_path: 'src/upload.ts' })]],
    result('e4', 'Edit', 'ok'),
    ['assistant', 'Retries with jitter are in and the tests pass.'],
  ])
  const b = seed(store, { cwd: other, title: 'Old clone' }, [
    ['user', 'tweak upload in the old clone'],
    ['assistant', [call('o1', 'Edit', { file_path: 'src/upload.ts' })]],
    result('o1', 'Edit', 'ok'),
    ['assistant', 'Done in the clone.'],
  ])
  const sub = seed(store, { parentId: a, title: 'helper' }, [['assistant', [call('s1', 'Edit', { file_path: 'src/upload.ts' })]], result('s1', 'Edit', 'ok')])
  const off = seed(store, { memory: false, title: 'private' }, [['assistant', [call('p1', 'Edit', { file_path: 'src/upload.ts' })]], result('p1', 'Edit', 'ok')])
  const kept = seed(store, { title: 'kept out' }, [['assistant', [call('k1', 'Edit', { file_path: 'src/upload.ts' })]], result('k1', 'Edit', 'ok')])
  setKeepOutOfPastChats(store, kept, true)
  const empty = seed(store, { title: 'nothing yet' }, [])
  return { a, b, sub, off, kept, empty }
}

describe('recap helpers', () => {
  it('counts only successful edits and resolves paths from the chat folder', () => {
    const store = new MemorySessionStore()
    const { a } = fill(store)
    const s = store.get(a)!
    const files = pastChatChangedFiles(s.messages, proj)
    expect([...files.entries()]).toEqual([
      [path.join(proj, 'src/upload.ts'), 2],
      [path.join(proj, 'test/upload.test.ts'), 1],
    ])
    const r = pastChatRecap(s.meta, s.messages)
    expect(r.asked).toMatch(/^make the upload retry with jitter, key /)
    expect(r.asked).not.toContain(SECRET)
    expect(r.asked).not.toContain('HIDDEN')
    expect(r.outcome).toBe('Retries with jitter are in and the tests pass.')
    expect(r.changed).toEqual(['src/upload.ts', 'test/upload.test.ts'])
    expect(r).toMatchObject({ changedCount: 2, commands: 1, toolCalls: 5 })
    expect(pastChatRecapLine(r)).toBe('changed src/upload.ts, test/upload.test.ts · ran 1 command')
    expect(pastChatRecapLine({ changed: ['a'], changedCount: 3, commands: 2, toolCalls: 5, messages: 1 })).toBe('changed a (+2 more) · ran 2 commands')
    expect(pastChatRecapLine({ changed: [], changedCount: 0, commands: 0, toolCalls: 0, messages: 1 })).toBe('')
  })
})

describe.each([
  ['memory store', () => new MemorySessionStore()],
  ['sqlite store', () => openSessionStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-db-')), 's.db'), legacyDir: path.join(os.tmpdir(), 'pcr-no-legacy') }).store],
] as Array<[string, () => SessionStore]>)('%s', (_name, make) => {
  it('lists the latest chats here first, widens, and keeps private chats out', () => {
    const store = make()
    const { a, b } = fill(store)
    let r = recentPastChats(store, { cwd: proj })
    expect(r.chats.map((c) => c.id)).toEqual([a])
    expect(r).toMatchObject({ scope: 'here', widened: false })
    expect(r.chats[0].recap.changed).toEqual(['src/upload.ts', 'test/upload.test.ts'])
    r = recentPastChats(store, { cwd: proj, scope: 'all' })
    expect(r.chats.map((c) => c.id)).toEqual([b, a])
    expect(r.chats[0].here).toBe(false)
    r = recentPastChats(store, { cwd: path.join(home, 'nowhere') })
    expect(r).toMatchObject({ scope: 'all', widened: true })
    expect(recentPastChats(store, { cwd: proj, excludeId: a }).chats.map((c) => c.id)).toEqual([b])
    expect(recentPastChats(store, { cwd: proj, scope: 'all', limit: 1 }).chats).toHaveLength(1)
  })

  it('finds the chats that changed a file, also in another checkout', () => {
    const store = make()
    const { a, b } = fill(store)
    let r = pastChatsTouching(store, 'src/upload.ts', { cwd: proj })
    expect(r.chats.map((c) => [c.id, c.edits])).toEqual([[a, 2]])
    expect(r.file).toBe('src/upload.ts')
    r = pastChatsTouching(store, 'src/upload.ts', { cwd: proj, scope: 'all' })
    expect(r.chats.map((c) => c.id)).toEqual([b, a])
    r = pastChatsTouching(store, path.join(proj, 'src/upload.ts'), { cwd: proj, scope: 'all' })
    expect(r.chats.map((c) => c.id)).toEqual([a])
    // the failed edit never counts; a file nobody changed
    expect(pastChatsTouching(store, 'src/broken.ts', { cwd: proj }).chats).toEqual([])
    expect(pastChatsTouching(store, 'upload.ts', { cwd: proj }).chats).toEqual([])
    expect(pastChatsTouching(store, '  ', { cwd: proj }).chats).toEqual([])
    r = pastChatsTouching(store, 'src/upload.ts', { cwd: path.join(home, 'nowhere') })
    expect(r).toMatchObject({ scope: 'all', widened: true })
  })

  it('search hits and opened chats carry a recap; the tool answers recent and file', async () => {
    const store = make()
    const { a } = fill(store)
    const hits = searchPastChats(store, 'jitter', { cwd: proj })
    expect(hits.hits[0].recap?.changed).toEqual(['src/upload.ts', 'test/upload.test.ts'])
    const read = readPastChat(store, a.slice(0, 8))
    expect(read.recap.commands).toBe(1)
    const tool = createPastChatsTool({ store, cwd: proj, sessionId: 'ses_current' })
    const run = async (i: any) => ((await (tool as any).execute(i, {} as any)) as any).output as string
    let out = await run({ recent: true })
    expect(out).toContain('The latest earlier chat in this folder, newest first:')
    expect(out).toContain(`[${a.slice(0, 8)}] "Upload retries"`)
    expect(out).toContain('  changed src/upload.ts, test/upload.test.ts · ran 1 command')
    expect(out).toContain('  last answer: Retries with jitter are in and the tests pass.')
    expect(out).not.toContain(SECRET)
    out = await run({ file: 'src/upload.ts', scope: 'all' })
    expect(out).toContain('2 earlier chats changed src/upload.ts, newest first:')
    expect(out).toContain('2 edits of the file')
    expect(out).not.toContain('kept out')
    expect(out).not.toContain('private')
    expect(await run({ file: 'nope.ts' })).toContain('No earlier chat changed nope.ts')
    expect(await run({ query: 'jitter' })).toContain('changed src/upload.ts')
    expect(await run({ open: a })).toContain('In that chat the agent changed src/upload.ts, test/upload.test.ts · ran 1 command.')
    expect(await run({})).toContain('"recent": true')
  })

  // BL-188: shell commands that clearly change a file count too (failed ones don't); edits and commands are told apart
  it('counts files changed by shell commands', async () => {
    const store = make()
    const c = seed(store, { title: 'Rename by sed' }, [
      ['user', 'rename the flag everywhere'],
      ['assistant', [call('s1', 'Bash', { command: "sed -i 's/oldFlag/newFlag/g' src/flags.ts src/app.ts" }), call('s2', 'Bash', { command: 'git checkout -- src/broken.ts' }), call('s3', 'Bash', { command: 'pnpm test' })]],
      result('s1', 'Bash', '(no output)'),
      result('s2', 'Bash', 'Error: error: pathspec did not match'),
      result('s3', 'Bash', 'passed'),
      ['assistant', [call('s4', 'Edit', { file_path: 'src/flags.ts' }), call('s5', 'Bash', { command: "cd src && cat > notes.md <<'EOF'\nrm -rf src\nEOF" })]],
      result('s4', 'Edit', 'ok'),
      result('s5', 'Bash', '(no output)'),
      ['assistant', 'Renamed.'],
    ])
    const s = store.get(c)!
    const recap = pastChatRecap(s.meta, s.messages)
    expect(recap.changed).toEqual(['src/flags.ts', 'src/app.ts', 'src/notes.md'])
    expect(recap).toMatchObject({ changedCount: 3, byCommand: 2, commands: 4 })
    let r = pastChatsTouching(store, 'src/flags.ts', { cwd: proj })
    expect(r.chats[0]).toMatchObject({ id: c, edits: 2, commandEdits: 1 })
    r = pastChatsTouching(store, 'src/app.ts', { cwd: proj })
    expect(r.chats[0]).toMatchObject({ id: c, edits: 1, commandEdits: 1 })
    expect(pastChatsTouching(store, 'src/broken.ts', { cwd: proj }).chats).toEqual([])
    const tool = createPastChatsTool({ store, cwd: proj, sessionId: 'ses_current' })
    const run = async (i: any) => ((await (tool as any).execute(i, {} as any)) as any).output as string
    expect(await run({ file: 'src/flags.ts' })).toContain('2 edits of the file (1 by a command)')
    expect(await run({ file: 'src/app.ts' })).toContain('1 edit of the file (by a command)')
    expect(await run({ file: 'nope.ts' })).toContain('shell commands that clearly change files')
  })
})
