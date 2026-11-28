import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkPaths,
  cleanMessage,
  draftCommitMessage,
  gitCommit,
  gitDiff,
  gitRoot,
  gitStage,
  gitStatus,
  gitUnstage,
  parseNumstat,
  parsePorcelainV2,
  ScriptedMockModel,
} from '../src'

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: ENV, stdio: 'pipe' }).toString()
// gitCommit inherits process.env: give the temp repos an identity
process.env.GIT_AUTHOR_NAME = 't'
process.env.GIT_AUTHOR_EMAIL = 't@t'
process.env.GIT_COMMITTER_NAME = 't'
process.env.GIT_COMMITTER_EMAIL = 't@t'

function repo(files: Record<string, string> = {}, commit = true) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-svc-')))
  git(d, 'init', '-q', '-b', 'main')
  git(d, 'config', 'commit.gpgsign', 'false')
  for (const [f, t] of Object.entries(files)) write(d, f, t)
  if (commit && Object.keys(files).length) (git(d, 'add', '-A'), git(d, 'commit', '-qm', 'init'))
  return d
}
const write = (d: string, f: string, t: string) => {
  fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
  fs.writeFileSync(path.join(d, f), t)
}

describe('porcelain parsing', () => {
  it('reads branch headers, ordinary, renamed, unmerged and untracked entries', () => {
    const out = [
      '# branch.oid 1234567890abcdef',
      '# branch.head feature/x',
      '# branch.upstream origin/feature/x',
      '# branch.ab +3 -1',
      '# stash 2',
      '1 M. N... 100644 100644 100644 aaa bbb src/a b.ts',
      '1 .M N... 100644 100644 100644 aaa bbb src/c.ts',
      '1 MM N... 100644 100644 100644 aaa bbb both.ts',
      '2 R. N... 100644 100644 100644 aaa bbb R100 new name.ts',
      'old name.ts',
      'u UU N... 100644 100644 100644 100644 h1 h2 h3 conflict.ts',
      '? notes/todo.md',
      '',
    ].join('\0')
    const p = parsePorcelainV2(out)
    expect(p).toMatchObject({ branch: 'feature/x', oid: '1234567890abcdef', upstream: 'origin/feature/x', ahead: 3, behind: 1, stashes: 2 })
    expect(p.staged.map((f) => [f.path, f.kind, f.from])).toEqual([
      ['src/a b.ts', 'modified', undefined],
      ['both.ts', 'modified', undefined],
      ['new name.ts', 'renamed', 'old name.ts'],
    ])
    expect(p.unstaged.map((f) => f.path)).toEqual(['src/c.ts', 'both.ts'])
    expect(p.conflicted.map((f) => f.path)).toEqual(['conflict.ts'])
    expect(p.untracked).toEqual([{ path: 'notes/todo.md', kind: 'untracked' }])
    expect(parsePorcelainV2('# branch.oid (initial)\0# branch.head (detached)\0')).toMatchObject({ branch: undefined, oid: undefined })
  })
  it('reads numstat with binary files and renames', () => {
    const m = parseNumstat(['3\t1\ta.ts', '-\t-\timg.png', '2\t0\t', 'old.ts', 'new.ts', ''].join('\0'))
    expect(m.get('a.ts')).toEqual({ adds: 3, dels: 1 })
    expect(m.get('img.png')).toEqual({ binary: true })
    expect(m.get('new.ts')).toEqual({ adds: 2, dels: 0 })
  })
})

describe('git service on a temp repo', () => {
  it('reports staged / unstaged / untracked with line counts, from a subfolder too', async () => {
    const d = repo({ 'src/a.ts': 'one\ntwo\n', 'gone.txt': 'x\n', 'keep.txt': 'k\n' })
    write(d, 'src/a.ts', 'one\nTWO\nthree\n')
    git(d, 'add', 'src/a.ts')
    write(d, 'keep.txt', 'k\nk2\n')
    fs.rmSync(path.join(d, 'gone.txt'))
    write(d, 'new/n.md', 'a\nb\nc')
    const s = await gitStatus(path.join(d, 'src'))
    expect(s.root).toBe(d)
    expect(s).toMatchObject({ branch: 'main', detached: false, ahead: 0, behind: 0, stashes: 0 })
    expect(s.head).toMatch(/^[0-9a-f]{7}$/)
    expect(s.lastCommit?.subject).toBe('init')
    expect(s.staged).toEqual([{ path: 'src/a.ts', kind: 'modified', adds: 2, dels: 1 }])
    expect(s.unstaged).toEqual(
      expect.arrayContaining([
        { path: 'gone.txt', kind: 'deleted', adds: 0, dels: 1 },
        { path: 'keep.txt', kind: 'modified', adds: 1, dels: 0 },
      ]),
    )
    expect(s.untracked).toEqual([{ path: 'new/n.md', kind: 'untracked', adds: 3 }])
    expect(await gitRoot(os.tmpdir())).toBeUndefined()
    await expect(gitStatus(os.tmpdir())).rejects.toMatchObject({ code: 'not-a-repo' })
  })

  it('stages and unstages (deletions and new files included), before and after the first commit', async () => {
    const d = repo({ 'a.txt': 'a\n' }, false)
    let s = await gitStage(d, ['a.txt'])
    expect(s.staged.map((f) => [f.path, f.kind])).toEqual([['a.txt', 'added']])
    s = await gitUnstage(d, ['a.txt'])
    expect(s.staged).toEqual([])
    expect(s.untracked.map((f) => f.path)).toEqual(['a.txt'])
    expect(s.head).toBeUndefined()
    await gitStage(d, ['a.txt'])
    await gitCommit(d, { message: 'first' })
    fs.rmSync(path.join(d, 'a.txt'))
    write(d, 'b.txt', 'b\n')
    s = await gitStage(d, ['a.txt', 'b.txt'])
    expect(s.staged.map((f) => [f.path, f.kind]).sort()).toEqual([
      ['a.txt', 'deleted'],
      ['b.txt', 'added'],
    ])
    s = await gitUnstage(d, ['a.txt'])
    expect(s.staged.map((f) => f.path)).toEqual(['b.txt'])
    expect(s.unstaged.map((f) => [f.path, f.kind])).toEqual([['a.txt', 'deleted']])
    expect(fs.existsSync(path.join(d, 'a.txt'))).toBe(false)
  })

  it('rejects paths outside the repo and option look-alikes stay paths', async () => {
    const d = repo({ 'a.txt': 'a\n' })
    expect(() => checkPaths(d, ['../x'])).toThrow(/outside the repo/)
    expect(() => checkPaths(d, ['/etc/passwd'])).toThrow(/relative/)
    expect(() => checkPaths(d, [])).toThrow()
    expect(() => checkPaths(d, [42])).toThrow()
    expect(checkPaths(d, ['./src/../a.txt'])).toEqual(['a.txt'])
    write(d, '--force', 'not an option\n')
    const s = await gitStage(d, ['--force'])
    expect(s.staged.map((f) => f.path)).toEqual(['--force'])
  })

  it('diffs one file: unstaged, staged and untracked', async () => {
    const d = repo({ 'a.txt': 'one\ntwo\n' })
    write(d, 'a.txt', 'one\n2\n')
    let r = await gitDiff(d, 'a.txt')
    expect(r).toMatchObject({ path: 'a.txt', staged: false, binary: false, truncated: false })
    expect(r.diff).toContain('-two\n+2')
    expect((await gitDiff(d, 'a.txt', true)).diff).toBe('')
    git(d, 'add', 'a.txt')
    expect((await gitDiff(d, 'a.txt', true)).diff).toContain('+2')
    write(d, 'n.txt', 'hello\n')
    r = await gitDiff(d, 'n.txt')
    expect(r.diff).toContain('+hello')
    fs.writeFileSync(path.join(d, 'bin.dat'), Buffer.from([0, 1, 2, 0, 3]))
    expect((await gitDiff(d, 'bin.dat')).binary).toBe(true)
    expect((await gitStatus(d)).untracked.find((f) => f.path === 'bin.dat')).toMatchObject({ binary: true })
  })

  it('commits only what is staged, or everything with all; refuses empty messages and empty commits', async () => {
    const d = repo({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    write(d, 'a.txt', 'A\n')
    write(d, 'b.txt', 'B\n')
    await expect(gitCommit(d, { message: 'x' })).rejects.toMatchObject({ code: 'nothing-staged' })
    await gitStage(d, ['a.txt'])
    await expect(gitCommit(d, { message: '  \n ' })).rejects.toMatchObject({ code: 'empty-message' })
    const r = await gitCommit(d, { message: 'Update a\n\nBody line   \n' })
    expect(r).toMatchObject({ subject: 'Update a', files: 1 })
    expect(git(d, 'log', '-1', '--format=%B').trim()).toBe('Update a\n\nBody line')
    expect(r.status.unstaged.map((f) => f.path)).toEqual(['b.txt'])
    expect(r.status.lastCommit?.sha).toBe(r.sha)
    const all = await gitCommit(d, { message: 'Update b', all: true })
    expect(all.files).toBe(1)
    expect(all.status.unstaged).toEqual([])
    expect(git(d, 'rev-list', '--count', 'HEAD').trim()).toBe('3')
  })

  it('reports ahead/behind against an upstream and a merge in progress with conflicts', async () => {
    const origin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-origin-')))
    git(origin, 'init', '-q', '--bare', '-b', 'main')
    const d = repo({ 'a.txt': 'base\n' })
    git(d, 'remote', 'add', 'origin', origin)
    git(d, 'push', '-q', '-u', 'origin', 'main')
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-other-')))
    git(other, 'clone', '-q', origin, '.')
    write(other, 'a.txt', 'theirs\n')
    git(other, 'commit', '-qam', 'theirs')
    git(other, 'push', '-q')
    git(d, 'fetch', '-q')
    write(d, 'a.txt', 'mine\n')
    git(d, 'commit', '-qam', 'mine')
    let s = await gitStatus(d)
    expect(s).toMatchObject({ upstream: 'origin/main', ahead: 1, behind: 1 })
    try {
      git(d, 'merge', '-q', 'origin/main')
    } catch {}
    s = await gitStatus(d)
    expect(s.operation).toBe('merge')
    expect(s.conflicted.map((f) => f.path)).toEqual(['a.txt'])
    await expect(gitCommit(d, { message: 'merge' })).rejects.toMatchObject({ code: 'conflicts' })
  })

  it('drafts a commit message from the staged diff (mock model), falling back to all changes', async () => {
    const d = repo({ 'src/cart.ts': 'export const total = 1\n' })
    git(d, 'commit', '-q', '--allow-empty', '-m', 'Add cart')
    write(d, 'src/cart.ts', 'export const total = 2\n')
    write(d, 'src/new.ts', 'x\n')
    const model = new ScriptedMockModel(undefined)
    const all = await draftCommitMessage(d, model)
    expect(all.scope).toBe('all')
    expect(all.message.split('\n')[0]).toBe('Update cart.ts and new.ts')
    const prompt = JSON.stringify(model.calls.at(-1)!.prompt)
    expect(prompt).toContain('Recent commits')
    expect(prompt).toContain('Add cart')
    expect(prompt).toContain('+export const total = 2')
    expect(prompt).toContain('+x')
    await gitStage(d, ['src/cart.ts'])
    const staged = await draftCommitMessage(d, new ScriptedMockModel({ turns: [], commitMessage: '```\nFix cart total   \n```' }))
    expect(staged).toMatchObject({ scope: 'staged', message: 'Fix cart total' })
    expect(staged.usage?.outputTokens).toBeGreaterThan(0)
    const clean = repo({ 'a.txt': 'a\n' })
    await expect(draftCommitMessage(clean, model)).rejects.toMatchObject({ code: 'nothing-staged' })
  })

  it('cleans model output', () => {
    expect(cleanMessage('Commit message: Add x\r\n\r\n\r\n\r\nbody  ')).toBe('Add x\n\nbody')
    expect(cleanMessage('```text\nAdd y\n```')).toBe('Add y')
  })
})
