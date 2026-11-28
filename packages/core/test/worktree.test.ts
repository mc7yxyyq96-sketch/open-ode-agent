import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt, createWorktree, GitError, getWorktree, listWorktrees, mainRoot, mergeWorktree, parseWorktreeList, removeWorktree, worktreeOf, worktreeSlug } from '../src'

process.env.GIT_AUTHOR_NAME = 't'
process.env.GIT_AUTHOR_EMAIL = 't@t'
process.env.GIT_COMMITTER_NAME = 't'
process.env.GIT_COMMITTER_EMAIL = 't@t'
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString()
const write = (d: string, f: string, t: string) => {
  fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
  fs.writeFileSync(path.join(d, f), t)
}
function repo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-')))
  git(d, 'init', '-q', '-b', 'main')
  git(d, 'config', 'commit.gpgsign', 'false')
  write(d, 'a.txt', 'one\ntwo\nthree\n')
  write(d, 'b.txt', 'bee\n')
  git(d, 'add', '-A')
  git(d, 'commit', '-qm', 'init')
  return d
}
const commitIn = (d: string, f: string, t: string, m: string) => (write(d, f, t), git(d, 'add', '-A'), git(d, 'commit', '-qm', m))
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: GitError) => ({ code: e.code, message: e.message, files: e.files }))

describe('worktree helpers', () => {
  it('slugs names to ascii branch-safe ids', () => {
    expect(worktreeSlug('Fix login bug!')).toBe('fix-login-bug')
    expect(worktreeSlug('  Ünïcode   café ')).toBe('unicode-cafe')
    expect(worktreeSlug('修复登录')).toBe('task')
    expect(worktreeSlug(undefined)).toBe('task')
    expect(worktreeSlug('a'.repeat(80)).length).toBe(40)
    expect(worktreeSlug('--x--')).toBe('x')
  })
  it('tells the model it is on a worktree branch and must not merge or push', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-home-'))
    const p = buildSystemPrompt({ cwd: '/r/.ode/worktrees/x', mode: 'default', tools: [], skills: [], home, worktree: { branch: 'agent/x', root: '/r', base: 'main' } }).text
    expect(p).toContain("worktree: branch agent/x (from main); the user's main checkout is /r")
    expect(p).toMatch(/do not merge, push, or switch branches/)
    expect(buildSystemPrompt({ cwd: '/r', mode: 'default', tools: [], skills: [], home }).text).not.toContain('worktree')
  })
  it('parses porcelain worktree lists', () => {
    const out = 'worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /r/.ode/worktrees/x\nHEAD def\nbranch refs/heads/agent/x\nlocked\n\nworktree /gone\nHEAD 123\ndetached\nprunable gitdir file points to non-existent location\n'
    expect(parseWorktreeList(out)).toEqual([
      { path: '/r', head: 'abc', branch: 'main', detached: false, bare: false, prunable: false, locked: false },
      { path: '/r/.ode/worktrees/x', head: 'def', branch: 'agent/x', detached: false, bare: false, prunable: false, locked: true },
      { path: '/gone', head: '123', branch: undefined, detached: true, bare: false, prunable: true, locked: false },
    ])
  })
})

describe('task worktrees on a temp repo', () => {
  it('creates a worktree on agent/<slug>, excludes it locally and lists only managed ones', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'Fix login bug' })
    expect(w).toMatchObject({ id: 'fix-login-bug', branch: 'agent/fix-login-bug', base: 'main', title: 'Fix login bug', path: path.join(d, '.ode/worktrees/fix-login-bug'), root: d, dirty: 0, ahead: 0, behind: 0, mergedUp: true, missing: false })
    expect(fs.readFileSync(path.join(w.path, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n')
    expect(fs.readFileSync(path.join(d, '.git/info/exclude'), 'utf8')).toContain('/.ode/worktrees/')
    expect(git(d, 'status', '--porcelain')).toBe('') // the sidecar + folder are invisible to git status
    expect(fs.existsSync(path.join(d, '.gitignore'))).toBe(false)
    // same name again → suffixed; exclude line written once
    const w2 = await createWorktree(d, { name: 'fix login bug' })
    expect(w2.id).toBe('fix-login-bug-2')
    expect(fs.readFileSync(path.join(d, '.git/info/exclude'), 'utf8').match(/ode\/worktrees/g)).toHaveLength(1)
    // an unmanaged linked worktree is not listed
    git(d, 'worktree', 'add', '-q', '-b', 'other', path.join(os.tmpdir(), `other-${Date.now()}`))
    const { root, worktrees } = await listWorktrees(w.path)
    expect(root).toBe(d)
    expect(worktrees.map((x) => x.id).sort()).toEqual(['fix-login-bug', 'fix-login-bug-2'])
    expect(await mainRoot(w.path)).toBe(d)
    expect((await worktreeOf(path.join(w.path)))?.id).toBe('fix-login-bug')
    expect(await worktreeOf(d)).toBeUndefined()
    expect(git(d, 'remote').trim()).toBe('')
  })

  it('refuses repos without commits, bad bases and bad ids', async () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-empty-')))
    git(d, 'init', '-q', '-b', 'main')
    expect(await fail(createWorktree(d, { name: 'x' }))).toMatchObject({ code: 'no-commits' })
    const r = repo()
    expect(await fail(createWorktree(r, { name: 'x', base: '--upload-pack=evil' }))).toMatchObject({ code: 'bad-path' })
    expect(await fail(createWorktree(r, { name: 'x', base: 'nope' }))).toMatchObject({ code: 'bad-path' })
    expect(await fail(getWorktree(r, '../x'))).toMatchObject({ code: 'bad-path' })
    expect(await fail(getWorktree(r, 'none'))).toMatchObject({ code: 'not-found' })
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-none-'))
    expect(await fail(listWorktrees(outside))).toMatchObject({ code: 'not-a-repo' })
  })

  it('tracks dirty/ahead/behind and protects dirty or unmerged worktrees from removal', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'feature' })
    write(w.path, 'new.txt', 'x\n')
    let i = await getWorktree(d, 'feature')
    expect(i).toMatchObject({ dirty: 1, ahead: 0 })
    expect(await fail(removeWorktree(d, 'feature'))).toMatchObject({ code: 'dirty' })
    git(w.path, 'add', '-A')
    git(w.path, 'commit', '-qm', 'add new')
    commitIn(d, 'b.txt', 'bee2\n', 'main moves')
    i = await getWorktree(d, 'feature')
    expect(i).toMatchObject({ dirty: 0, ahead: 1, behind: 1, mergedUp: false, commits: ['add new'] })
    expect(await fail(removeWorktree(d, 'feature'))).toMatchObject({ code: 'unmerged', message: /1 commit that is not merged/ })
    // forced removal drops the folder but keeps the branch so no commit is lost
    const r = await removeWorktree(d, 'feature', { force: true })
    expect(r).toMatchObject({ keptBranch: true, branch: 'agent/feature' })
    expect(fs.existsSync(w.path)).toBe(false)
    expect(git(d, 'branch', '--list', 'agent/feature').trim()).toBe('agent/feature')
    expect((await listWorktrees(d)).worktrees).toEqual([])
  })

  it('merges with a merge commit, then removes the worktree and its branch', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'merge me' })
    commitIn(w.path, 'c.txt', 'cee\n', 'add c')
    commitIn(w.path, 'a.txt', 'one\nTWO\nthree\n', 'shout two')
    commitIn(d, 'b.txt', 'bee2\n', 'main moves') // non-overlapping change on main
    const m = await mergeWorktree(d, 'merge-me', { strategy: 'merge' })
    expect(m).toMatchObject({ strategy: 'merge', into: 'main', commits: 2, files: 2, subject: 'Merge agent/merge-me: merge me' })
    expect(git(d, 'log', '--format=%s', '-1')).toContain('Merge agent/merge-me')
    expect(fs.readFileSync(path.join(d, 'a.txt'), 'utf8')).toBe('one\nTWO\nthree\n')
    expect(m.worktree).toMatchObject({ mergedUp: true, merged: { strategy: 'merge', into: 'main' } })
    expect(await fail(mergeWorktree(d, 'merge-me'))).toMatchObject({ code: 'nothing-to-merge' })
    const r = await removeWorktree(d, 'merge-me')
    expect(r.keptBranch).toBe(false)
    expect(git(d, 'branch', '--list', 'agent/*').trim()).toBe('')
    expect(fs.existsSync(path.join(d, '.ode/worktrees/merge-me.json'))).toBe(false)
  })

  it('squashes into one commit listing the branch commits; the squashed branch counts as merged', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'Squash work' })
    commitIn(w.path, 'c.txt', 'cee\n', 'add c')
    commitIn(w.path, 'd.txt', 'dee\n', 'add d')
    const m = await mergeWorktree(d, 'squash-work', { strategy: 'squash' })
    expect(m).toMatchObject({ strategy: 'squash', commits: 2, files: 2, subject: 'Squash work' })
    expect(git(d, 'log', '-1', '--format=%B')).toContain('- add c\n- add d')
    expect(git(d, 'rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(2) // not a merge commit
    expect(m.worktree.mergedUp).toBe(true)
    expect((await removeWorktree(d, 'squash-work')).keptBranch).toBe(false)
  })

  it('rebases the branch onto main and fast-forwards (linear history)', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'linear' })
    commitIn(w.path, 'c.txt', 'cee\n', 'add c')
    commitIn(d, 'b.txt', 'bee2\n', 'main moves')
    const m = await mergeWorktree(d, 'linear', { strategy: 'rebase' })
    expect(m).toMatchObject({ strategy: 'rebase', subject: 'add c' })
    expect(git(d, 'log', '--format=%s').trim().split('\n')).toEqual(['add c', 'main moves', 'init'])
  })

  it('refuses conflicts (listing files) without touching either checkout, and dirty states', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'clash' })
    commitIn(w.path, 'a.txt', 'one\nWT\nthree\n', 'wt edit')
    commitIn(d, 'a.txt', 'one\nMAIN\nthree\n', 'main edit')
    const head = git(d, 'rev-parse', 'HEAD')
    for (const strategy of ['merge', 'squash', 'rebase'] as const)
      expect(await fail(mergeWorktree(d, 'clash', { strategy }))).toMatchObject({ code: 'conflicts', files: ['a.txt'] })
    expect(git(d, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(d, 'status', '--porcelain')).toBe('')
    expect(git(w.path, 'status', '--porcelain')).toBe('')
    // dirty worktree: refused, or committed first with commitPending
    const w2 = await createWorktree(d, { name: 'pending' })
    write(w2.path, 'p.txt', 'p\n')
    expect(await fail(mergeWorktree(d, 'pending'))).toMatchObject({ code: 'dirty' })
    // main checkout with tracked changes: refused
    write(d, 'b.txt', 'local edit\n')
    expect(await fail(mergeWorktree(d, 'pending', { commitPending: true }))).toMatchObject({ code: 'dirty-target' })
    git(d, 'checkout', '-q', '--', 'b.txt')
    const m = await mergeWorktree(d, 'pending', { commitPending: true, strategy: 'squash', message: 'Add p' })
    expect(m).toMatchObject({ subject: 'Add p', commits: 1 })
    expect(fs.readFileSync(path.join(d, 'p.txt'), 'utf8')).toBe('p\n')
    expect(await fail(mergeWorktree(d, 'pending', { strategy: 'bogus' as any }))).toMatchObject({ code: 'bad-path' })
  })

  it('prunes a worktree whose folder was deleted by hand', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'gone' })
    fs.rmSync(w.path, { recursive: true, force: true })
    expect((await getWorktree(d, 'gone')).missing).toBe(true)
    await removeWorktree(d, 'gone')
    expect((await listWorktrees(d)).worktrees).toEqual([])
  })
})
