// Deleting a chat drops the git refs its rewind restore points were kept as (INV-2g `rewind.gitRefs`): they used to
// stay in the project's repository for good (in `git log --all`, keeping the old file contents from gc) with nothing
// left in the app that could reach or remove them
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyRewind, createSession, deleteChatAndPictures, deleteChatTree, dropChatRewindRefs, MemorySessionStore, REWIND_REF_PREFIX, ScriptedMockModel, writeRestorePointRef, type MockScript, type SessionStore } from '../src'

let dir: string
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' }
const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim()
const refs = () => git('for-each-ref', '--format=%(refname)').split('\n').filter(Boolean)
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-delrefs-')))
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
})
const plain = (store: SessionStore, id: string, extra: object = {}) => {
  store.create({ id, cwd: dir, model: 'm', createdAt: new Date().toISOString(), ...extra })
  git('update-ref', `${REWIND_REF_PREFIX}/${id}/1`, 'HEAD')
}

describe('deleting a chat drops its rewind restore-point git refs', () => {
  it('a real restore point ref goes with its chat; another chat, branches, HEAD and other refs stay', async () => {
    const store = new MemorySessionStore()
    const turns = [[{ toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }, { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] }, { text: 'done' }]]
    const s = createSession({ model: new ScriptedMockModel({ turns } as MockScript), cwd: dir, skillDirs: [], mode: 'auto', store })
    for await (const _ of s.send('change')) void _
    const index = s.messages().findIndex((m) => m.role === 'user')
    const r = applyRewind({ store, checkpoints: store.checkpoints, sessionId: s.id, index, code: true, conversation: false })
    const w = writeRestorePointRef({ cwd: dir, cps: store.checkpoints, sessionId: s.id, pointId: r.restorePoint! })
    expect(w?.ref).toBe(`${REWIND_REF_PREFIX}/${s.id}/1`)
    plain(store, `${s.id}-other`) // shares the id as a prefix: not this chat's
    git('update-ref', 'refs/agent/keep', 'HEAD')
    git('branch', 'feature')
    const head = git('rev-parse', 'HEAD')
    expect(deleteChatTree(store, s.id)).toEqual([s.id])
    expect(refs().sort()).toEqual(['refs/agent/keep', `${REWIND_REF_PREFIX}/${s.id}-other/1`, 'refs/heads/feature', 'refs/heads/main'].sort())
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('status', '--porcelain')).toBe('')
  })

  it('every ref of the chat, with rewind.gitRefs off now too, through the CLI delete', () => {
    const store = new MemorySessionStore()
    plain(store, 'chat-1')
    git('update-ref', `${REWIND_REF_PREFIX}/chat-1/2`, 'HEAD')
    store.create({ id: 'kid', cwd: dir, model: 'm', createdAt: new Date().toISOString(), parentId: 'chat-1' })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-delrefs-home-'))
    expect(deleteChatAndPictures(home, store, 'chat-1')).toEqual(['chat-1', 'kid'])
    expect(refs()).toEqual(['refs/heads/main'])
  })

  it('a task-worktree chat whose folder is gone: found through the main checkout', () => {
    const store = new MemorySessionStore()
    plain(store, 'wt-chat')
    store.updateMeta('wt-chat', { cwd: path.join(dir, '.ode', 'worktrees', 'gone'), worktree: { id: 'gone', branch: 'agent/gone', root: dir, base: 'main' } })
    expect(deleteChatTree(store, 'wt-chat')).toEqual(['wt-chat'])
    expect(refs()).toEqual(['refs/heads/main'])
  })

  it('a chat outside git, in a missing folder, or with no refs is deleted as before', () => {
    const store = new MemorySessionStore()
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-delrefs-plain-'))
    store.create({ id: 'x', cwd: outside, model: 'm', createdAt: new Date().toISOString() })
    store.create({ id: 'y', cwd: path.join(outside, 'nope'), model: 'm', createdAt: new Date().toISOString() })
    store.create({ id: 'z', cwd: dir, model: 'm', createdAt: new Date().toISOString() })
    expect(deleteChatTree(store, 'x')).toEqual(['x'])
    expect(deleteChatTree(store, 'y')).toEqual(['y'])
    expect(deleteChatTree(store, 'z')).toEqual(['z'])
    expect(deleteChatTree(store, 'missing')).toEqual([])
    expect(dropChatRewindRefs([outside, undefined], 'x')).toBe(0)
    expect(refs()).toEqual(['refs/heads/main'])
  })
})
