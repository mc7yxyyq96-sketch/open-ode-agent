import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSession, diffLines, MemorySessionStore, reviewDiff, reviewList, ScriptedMockModel, splitLines, unifiedDiff, type MockScript } from '../src'

process.env.GIT_AUTHOR_NAME = 't'
process.env.GIT_AUTHOR_EMAIL = 't@t'
process.env.GIT_COMMITTER_NAME = 't'
process.env.GIT_COMMITTER_EMAIL = 't@t'
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString()

describe('line diff', () => {
  it('finds a minimal edit script and round-trips both sides', () => {
    const a = splitLines('a\nb\nc\nd\ne\n')
    const b = splitLines('a\nB\nc\nd\nx\ne\n')
    const ops = diffLines(a, b)
    expect(ops.filter((o) => o.kind !== '+').map((o) => o.text)).toEqual(a)
    expect(ops.filter((o) => o.kind !== '-').map((o) => o.text)).toEqual(b)
    expect(ops.filter((o) => o.kind !== ' ').length).toBe(3)
  })
  it('handles empty sides and identical text', () => {
    expect(diffLines([], ['x']).map((o) => o.kind)).toEqual(['+'])
    expect(diffLines(['x'], []).map((o) => o.kind)).toEqual(['-'])
    expect(unifiedDiff('same\n', 'same\n')).toEqual({ diff: '', adds: 0, dels: 0 })
  })
  it('writes git-style hunks with the requested context', () => {
    const old = Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join('\n') + '\n'
    const next = old.replace('l5\n', 'L5\n').replace('l25\n', 'L25\n')
    const u = unifiedDiff(old, next, { context: 2 })
    expect(u).toMatchObject({ adds: 2, dels: 2 })
    expect(u.diff.split('\n').filter((l) => l.startsWith('@@'))).toEqual(['@@ -3,5 +3,5 @@', '@@ -23,5 +23,5 @@'])
    const full = unifiedDiff(old, next, { context: Number.MAX_SAFE_INTEGER })
    expect(full.diff.split('\n').filter((l) => l.startsWith('@@'))).toEqual(['@@ -1,30 +1,30 @@'])
    expect(unifiedDiff('', 'a\nb\n').diff).toBe('@@ -0,0 +1,2 @@\n+a\n+b\n')
  })
  it('stays fast on a 6,000-line file with scattered edits', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `const v${i} = ${i}`)
    const b = a.map((l, i) => (i % 500 === 7 ? l + ' // changed' : l))
    const t = performance.now()
    const ops = diffLines(a, b)
    expect(performance.now() - t).toBeLessThan(1500)
    expect(ops.filter((o) => o.kind === '+').length).toBe(12)
  })
})

let dir: string
const f = (n: string) => path.join(dir, n)
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-review-')))
  fs.mkdirSync(f('src'))
  fs.writeFileSync(f('src/a.ts'), 'export const a = 1\nexport const b = 2\n')
  fs.writeFileSync(f('old.txt'), 'bye\n')
})

const script: MockScript = {
  turns: [
    [
      { toolCalls: [{ name: 'Read', input: { file_path: 'src/a.ts' } }] },
      { toolCalls: [{ name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'a = 1', new_string: 'a = 10' } }, { name: 'Write', input: { file_path: 'src/new.ts', content: 'x\ny\n' } }] },
      { text: 'one' },
    ],
    [{ toolCalls: [{ name: 'Read', input: { file_path: 'src/a.ts' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'b = 2', new_string: 'b = 20' } }, { name: 'Bash', input: { command: 'rm old.txt' } }] }, { text: 'two' }],
  ],
}

async function session() {
  const store = new MemorySessionStore()
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('first')) void _
  for await (const _ of s.send('second')) void _
  return { store, id: s.id, base: { store, checkpoints: store.checkpoints, sessionId: s.id, cwd: dir } }
}

describe('review scopes from checkpoints', () => {
  it('turn: the latest turn by default, any earlier turn by index, with turn list', async () => {
    const { base } = await session()
    const last = await reviewList({ ...base, scope: 'turn' })
    expect(last.files).toEqual([{ path: 'src/a.ts', kind: 'modified', adds: 1, dels: 1 }])
    expect(last.prompt).toBe('second')
    expect(last.turns.map((t) => [t.prompt, t.files])).toEqual([
      ['second', 1],
      ['first', 2],
    ])
    const first = await reviewList({ ...base, scope: 'turn', index: last.turns[1]!.index })
    expect(first.files.map((x) => [x.path, x.kind, x.adds, x.dels])).toEqual([
      ['src/a.ts', 'modified', 1, 1],
      ['src/new.ts', 'added', 2, 0],
    ])
    // the older turn shows what it left behind, not later edits
    const d = await reviewDiff({ ...base, scope: 'turn', index: first.index, path: 'src/a.ts' })
    expect(d.diff).toContain('-export const a = 1')
    expect(d.diff).toContain(' export const b = 2')
    await expect(reviewList({ ...base, scope: 'turn', index: 99 })).rejects.toThrow(/no changes recorded/)
  })
  it('session: first snapshot vs now, whole file as context; refuses files outside the scope', async () => {
    const { base } = await session()
    const s = await reviewList({ ...base, scope: 'session' })
    expect(s).toMatchObject({ adds: 4, dels: 2 })
    const d = await reviewDiff({ ...base, scope: 'session', path: 'src/a.ts' })
    expect(d.diff.split('\n').filter((l) => /^[-+]/.test(l))).toEqual(['-export const a = 1', '-export const b = 2', '+export const a = 10', '+export const b = 20'])
    await expect(reviewDiff({ ...base, scope: 'session', path: 'old.txt' })).rejects.toThrow(/was not changed/)
    await expect(reviewDiff({ ...base, scope: 'session', path: '../../etc/passwd' })).rejects.toThrow(/was not changed/)
    // a file put back the way it was drops out
    fs.writeFileSync(f('src/a.ts'), 'export const a = 1\nexport const b = 2\n')
    expect((await reviewList({ ...base, scope: 'session' })).files.map((x) => x.path)).toEqual(['src/new.ts'])
  })
  it('flags binary files and rejects a bad scope', async () => {
    const { base } = await session()
    fs.writeFileSync(f('src/new.ts'), Buffer.from([0, 1, 2]))
    expect((await reviewList({ ...base, scope: 'session' })).files.find((x) => x.path === 'src/new.ts')).toMatchObject({ binary: true })
    expect((await reviewDiff({ ...base, scope: 'session', path: 'src/new.ts' })).binary).toBe(true)
    await expect(reviewList({ ...base, scope: 'nope' as any })).rejects.toThrow(/bad scope/)
  })
})

describe('review: working tree scope', () => {
  it('outside git says notRepo', async () => {
    const { base } = await session()
    expect(await reviewList({ ...base, scope: 'tree' })).toMatchObject({ notRepo: true, files: [] })
  })
  it('lists modified, deleted and untracked files vs HEAD with full-context diffs', async () => {
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'init')
    const { base } = await session()
    fs.writeFileSync(f('staged.txt'), 's\n')
    git(dir, 'add', 'staged.txt')
    const t = await reviewList({ ...base, scope: 'tree' })
    expect(t.files.map((x) => [x.path, x.kind, x.adds, x.dels])).toEqual([
      ['old.txt', 'deleted', 0, 1],
      ['src/a.ts', 'modified', 2, 2],
      ['src/new.ts', 'added', 2, 0],
      ['staged.txt', 'added', 1, 0],
    ])
    expect((await reviewDiff({ ...base, scope: 'tree', path: 'src/new.ts' })).diff).toContain('+x')
    expect((await reviewDiff({ ...base, scope: 'tree', path: 'staged.txt' })).diff).toContain('+s')
    expect((await reviewDiff({ ...base, scope: 'tree', path: 'old.txt' })).diff).toContain('-bye')
    await expect(reviewDiff({ ...base, scope: 'tree', path: '../x' })).rejects.toThrow(/outside the repo/)
  })
})
