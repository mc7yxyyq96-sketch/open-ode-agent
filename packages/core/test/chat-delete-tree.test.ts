// Deleting a chat takes all its sub-agent transcripts along, sub-agents of sub-agents too
// (they used to stay in the sessions database for good once agents.maxDepth was above 1, or after a CLI delete)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deleteChatAndPictures, deleteChatTree, MemorySessionStore, SqliteSessionStore, subAgentTranscripts, type SessionStore } from '../src'

const at = (n: number) => new Date(Date.UTC(2026, 10, 12, 10, n)).toISOString()
function chat(store: SessionStore, id: string, parentId?: string, text = `notes of ${id}`) {
  store.create({ id, cwd: '/p', model: 'm', createdAt: at(store.list().length), ...(parentId ? { parentId } : {}) })
  store.append(id, { role: 'user', content: text })
}
/** a chat whose sub-agent started a sub-agent that started another, a second sub-agent, and an unrelated chat with its own */
function tree(store: SessionStore) {
  chat(store, 'main')
  chat(store, 'kid', 'main')
  chat(store, 'grandkid', 'kid', 'secret plan zebra')
  chat(store, 'great', 'grandkid')
  chat(store, 'kid2', 'main')
  chat(store, 'other')
  chat(store, 'other-kid', 'other')
}

describe('deleting a chat and its sub-agents', () => {
  it('finds every depth, nearest first, and never the chat itself', () => {
    const store = new MemorySessionStore()
    tree(store)
    expect(subAgentTranscripts(store, 'main')).toEqual(['kid', 'kid2', 'grandkid', 'great'])
    expect(subAgentTranscripts(store, 'other')).toEqual(['other-kid'])
    expect(subAgentTranscripts(store, 'nope')).toEqual([])
  })

  it('deletes the chat and the whole tree under it, nothing else (memory store)', () => {
    const store = new MemorySessionStore()
    tree(store)
    expect(deleteChatTree(store, 'main')).toEqual(['main', 'kid', 'kid2', 'grandkid', 'great'])
    expect(store.list().map((m) => m.id).sort()).toEqual(['other', 'other-kid'])
  })

  it('in the sessions database the deep transcripts are gone and their words no longer found', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-tree-'))
    const store = new SqliteSessionStore(path.join(dir, 'sessions.db'))
    try {
      tree(store)
      expect(store.search('zebra').map((h) => h.id)).toEqual(['grandkid'])
      expect(deleteChatTree(store, 'main')).toHaveLength(5)
      expect(store.get('grandkid')).toBeUndefined()
      expect(store.get('great')).toBeUndefined()
      expect(store.search('zebra')).toEqual([])
      expect(store.get('other-kid')?.messages).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  it('no such chat: nothing is deleted, not even transcripts that name it as parent', () => {
    const store = new MemorySessionStore()
    chat(store, 'stray', 'gone-before')
    expect(deleteChatTree(store, 'gone-before')).toEqual([])
    expect(store.get('stray')).toBeDefined()
  })

  it('a loop of parents does not hang and only the chat’s tree goes', () => {
    const store = new MemorySessionStore()
    chat(store, 'a', 'b')
    chat(store, 'b', 'a')
    chat(store, 'c')
    expect(deleteChatTree(store, 'a').sort()).toEqual(['a', 'b'])
    expect(store.list().map((m) => m.id)).toEqual(['c'])
  })

  it('deleting a sub-agent transcript directly takes only what is under it', () => {
    const store = new MemorySessionStore()
    tree(store)
    expect(deleteChatTree(store, 'grandkid')).toEqual(['grandkid', 'great'])
    expect(store.get('kid')).toBeDefined()
  })

  it('the CLI delete (deleteChatAndPictures) also takes the tree and says which ids went', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-tree-home-'))
    const store = new MemorySessionStore()
    tree(store)
    expect(deleteChatAndPictures(home, store, 'main')).toEqual(['main', 'kid', 'kid2', 'grandkid', 'great'])
    expect(deleteChatAndPictures(home, store, 'main')).toEqual([])
    expect(store.list()).toHaveLength(2)
  })
})
