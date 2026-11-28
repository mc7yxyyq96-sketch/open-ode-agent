import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyRewind, createSession, loadSettings, MemorySessionStore, pruneRestorePointRefs, REWIND_REF_PREFIX, ScriptedMockModel, syncRestorePointRefs, undoRewind, writeRestorePointRef, type MockScript } from '../src'

// INV-2g: optional git refs for restore points — plumbing only, never HEAD / branches / index / working tree
let dir: string
const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } }).trim()
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rwref-')))
})
const edit = (f: string, from: string, to: string) => [{ toolCalls: [{ name: 'Read', input: { file_path: f } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: f, old_string: from, new_string: to } }] }]
async function agentEdits() {
  const store = new MemorySessionStore()
  const turns = [[...edit('a.txt', 'one', 'two'), { toolCalls: [{ name: 'Write', input: { file_path: 'sub/new.txt', content: 'new\n' } }] }, { text: 'done' }]]
  const s = createSession({ model: new ScriptedMockModel({ turns } as MockScript), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('change')) void _
  const index = s.messages().findIndex((m) => m.role === 'user')
  return { store, cps: store.checkpoints, id: s.id, index }
}
const state = () => ({ head: git('rev-parse', 'HEAD'), branches: git('branch', '-a', '--format=%(refname)'), status: git('status', '--porcelain'), cached: git('diff', '--cached'), index: fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64'), stash: git('stash', 'list') })

describe('INV-2g restore points as git refs', () => {
  it('keeps the point as refs/agent/rewind/<chat>/<n> without touching HEAD, branches, the index or the working tree', async () => {
    git('init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'k\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'staged\n')
    git('add', 'keep.txt')
    fs.writeFileSync(path.join(dir, 'mine.txt'), 'untracked\n')
    const { store, cps, id, index } = await agentEdits()
    const r = applyRewind({ store, checkpoints: cps, sessionId: id, index, code: true, conversation: false })
    const before = state()
    const w = writeRestorePointRef({ cwd: dir, cps, sessionId: id, pointId: r.restorePoint! })
    expect(w?.ref).toBe(`${REWIND_REF_PREFIX}/${id}/1`)
    expect(w?.files).toBe(2)
    expect(state()).toEqual(before)
    // the files as they were just before the rewind (the agent's versions), on top of HEAD
    expect(git('show', `${w!.ref}:a.txt`)).toBe('two')
    expect(git('show', `${w!.ref}:sub/new.txt`)).toBe('new')
    expect(git('show', `${w!.ref}:keep.txt`)).toBe('k') // HEAD's, not your staged change
    expect(git('rev-parse', `${w!.ref}^`)).toBe(before.head)
    expect(git('for-each-ref', '--format=%(refname)').split('\n').filter((x) => !x.startsWith('refs/heads/'))).toEqual([w!.ref])
    // undo leaves a redo point; sync adds its ref; once the points are gone, prune drops only our refs
    const u = undoRewind({ store, checkpoints: cps, sessionId: id })
    const g = syncRestorePointRefs({ on: true, cwd: dir, cps, sessionId: id, pointId: u.redo! })
    expect(g.ref).toBe(`${REWIND_REF_PREFIX}/${id}/2`)
    expect(g.pruned).toBe(1) // the undone point is gone
    for (const p of cps.list(id).filter((c) => c.index < 0)) cps.remove(id, p.index)
    expect(pruneRestorePointRefs({ cwd: dir, cps, sessionId: id })).toBe(1)
    expect(git('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main')
    expect(git('rev-parse', 'HEAD')).toBe(before.head)
  })

  it('off by default, user settings only; nothing in a folder that is not a git repo', async () => {
    const { store, cps, id, index } = await agentEdits()
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
    const r = applyRewind({ store, checkpoints: cps, sessionId: id, index, code: true, conversation: false })
    expect(writeRestorePointRef({ cwd: dir, cps, sessionId: id, pointId: r.restorePoint! })).toBeUndefined()
    expect(syncRestorePointRefs({ on: undefined, cwd: dir, cps, sessionId: id, pointId: r.restorePoint! })).toEqual({ pruned: 0 })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rwref-home-'))
    expect(loadSettings(dir, home).rewind).toBeUndefined()
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ rewind: { gitRefs: true } }))
    expect(loadSettings(dir, home).rewind).toBeUndefined() // a project can't turn it on
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ rewind: { gitRefs: true } }))
    expect(loadSettings(dir, home).rewind).toEqual({ gitRefs: true })
  })
})
