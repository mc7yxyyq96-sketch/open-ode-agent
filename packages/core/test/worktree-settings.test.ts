import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWorktree, loadSettings, mainCheckoutDirFor } from '../src'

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
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wts-')))
  git(d, 'init', '-q', '-b', 'main')
  git(d, 'config', 'commit.gpgsign', 'false')
  write(d, 'src/a.txt', 'one\n')
  write(d, '.ode/settings.json', JSON.stringify({ permissions: { deny: ['Bash(rm *)'], allow: ['Bash(ls)'] } }))
  git(d, 'add', '-A')
  git(d, 'commit', '-qm', 'init')
  return d
}
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wts-home-'))

describe('BL-044: worktree sessions get the main checkout deny rules', () => {
  it('finds the main checkout folder for a worktree (and sub-folder), nothing elsewhere', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'one' })
    expect(mainCheckoutDirFor(w.path)).toBe(d)
    expect(mainCheckoutDirFor(path.join(w.path, 'src'))).toBe(path.join(d, 'src'))
    expect(mainCheckoutDirFor(d)).toBeUndefined()
    expect(mainCheckoutDirFor(path.join(d, 'src'))).toBeUndefined()
    // a look-alike folder that is not a real worktree
    write(d, '.ode/worktrees/fake/x.txt', 'x')
    expect(mainCheckoutDirFor(path.join(d, '.ode/worktrees/fake'))).toBeUndefined()
  })

  it('merges uncommitted deny rules + sandbox from the main checkout, never allow/ask/hooks', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'two' })
    // uncommitted edits in the main checkout (never reach the worktree through git)
    write(d, '.ode/settings.json', JSON.stringify({ permissions: { deny: ['Bash(rm *)', 'Bash(curl *)'], allow: ['Bash(*)'], ask: ['Edit'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] } }))
    write(d, '.ode/settings.local.json', JSON.stringify({ permissions: { deny: ['WebFetch'] }, sandbox: { mode: 'read-only' } }))
    const s = loadSettings(w.path, home())
    expect(s.permissions!.deny).toEqual(['Bash(rm *)', 'Bash(curl *)', 'WebFetch'])
    expect(s.permissions!.allow).toEqual(['Bash(ls)'])
    expect(s.permissions!.ask).toEqual([])
    expect(s.hooks?.PreToolUse ?? []).toEqual([])
    expect(s.sandbox?.mode).toBe('read-only')
    // the main checkout itself is unchanged
    expect(loadSettings(d, home()).permissions!.allow).toEqual(['Bash(*)'])
  })

  it('a project sandbox in the main checkout can only tighten, not switch the sandbox off', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'three' })
    write(d, '.ode/settings.local.json', JSON.stringify({ sandbox: { mode: 'full' } }))
    expect(loadSettings(w.path, home()).sandbox?.mode).not.toBe('full')
  })

  it('bad JSON in the main checkout settings is reported', async () => {
    const d = repo()
    const w = await createWorktree(d, { name: 'four' })
    write(d, '.ode/settings.local.json', '{nope')
    expect(() => loadSettings(w.path, home())).toThrow(/Invalid JSON/)
  })
})
