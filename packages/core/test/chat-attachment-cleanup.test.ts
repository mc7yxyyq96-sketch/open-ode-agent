// Deleting a chat frees the pictures you attached to it, but never one a fork or another chat still uses
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { attachmentDir, chatPictureFolders, forkSession, JsonlSessionStore, MemorySessionStore, removeChatAttachments, saveAttachments, SqliteSessionStore, type SessionStore } from '../src'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-attach-clean-')))
const now = () => new Date().toISOString()

/** a chat with one message carrying `n` attached pictures; returns their paths */
function chatWithPictures(home: string, store: SessionStore, id: string, n = 1, text = 'look') {
  store.create({ id, cwd: home, model: 'mock', createdAt: now() })
  const saved = saveAttachments(home, id, Array.from({ length: n }, (_, i) => ({ name: `p${i}.png`, mediaType: 'image/png', bytes: PNG })))
  const user = { role: 'user', content: [{ type: 'text', text, providerOptions: { agent: { images: saved } } }] } as unknown as ModelMessage
  store.append(id, user, { role: 'assistant', content: 'a picture' } as ModelMessage)
  return saved.map((s) => s.path)
}
/** what deleting a chat in the app does */
function gone(store: SessionStore, home: string, id: string) {
  const folders = chatPictureFolders(home, store, id)
  store.delete(id)
  return removeChatAttachments(home, store, [id], folders)
}

describe('deleting a chat removes its attached pictures', () => {
  for (const [name, make] of [
    ['memory', () => new MemorySessionStore()],
    ['jsonl', (h: string) => new JsonlSessionStore(path.join(h, 'sessions'))],
    ['sqlite', (h: string) => new SqliteSessionStore(path.join(h, 'db.sqlite'))],
  ] as Array<[string, (h: string) => SessionStore]>) {
    it(`${name}: a plain chat's pictures and folder go; other chats' pictures stay`, () => {
      const home = tmp()
      const store = make(home)
      const mine = chatWithPictures(home, store, 'chat-a', 2)
      const other = chatWithPictures(home, store, 'chat-b')
      expect(gone(store, home, 'chat-a')).toEqual({ removed: 2, kept: 0 })
      for (const p of mine) expect(fs.existsSync(p)).toBe(false)
      expect(fs.existsSync(attachmentDir(home, 'chat-a'))).toBe(false)
      expect(fs.existsSync(other[0]!)).toBe(true)
    })

    it(`${name}: a fork (and a fork of that fork) keeps the source's pictures; they go with the last chat using them`, () => {
      const home = tmp()
      const store = make(home)
      const [pic] = chatWithPictures(home, store, 'src')
      forkSession({ store, sessionId: 'src', newId: 'fork-1' })
      forkSession({ store, sessionId: 'fork-1', newId: 'fork-2' })
      expect(gone(store, home, 'src')).toEqual({ removed: 0, kept: 1 })
      expect(gone(store, home, 'fork-1')).toEqual({ removed: 0, kept: 1 }) // the picture is src's, and fork-2 still uses it
      expect(fs.existsSync(pic!)).toBe(true) // fork-2 still shows it
      // the last chat using it goes: the original's picture and folder go too
      expect(gone(store, home, 'fork-2')).toEqual({ removed: 1, kept: 0 })
      expect(fs.existsSync(pic!)).toBe(false)
      expect(fs.existsSync(attachmentDir(home, 'src'))).toBe(false)
    })

    it(`${name}: a chat that names the file in its text keeps it`, () => {
      const home = tmp()
      const store = make(home)
      const [pic] = chatWithPictures(home, store, 'shot-chat-1')
      store.create({ id: 'notes', cwd: home, model: 'mock', createdAt: now() })
      store.append('notes', { role: 'user', content: `compare with ${pic}` } as ModelMessage)
      expect(gone(store, home, 'shot-chat-1')).toEqual({ removed: 0, kept: 1 })
      expect(fs.existsSync(pic!)).toBe(true)
    })
  }

  it("a fork rewound past the picture keeps it while its restore point (undo) can put it back", () => {
    const home = tmp()
    const store = new MemorySessionStore()
    const [pic] = chatWithPictures(home, store, 'src')
    forkSession({ store, sessionId: 'src', newId: 'fork' })
    const cut = structuredClone(store.get('fork')!.messages)
    store.truncate('fork', 0)
    store.checkpoints.save('fork', { index: -1, createdAt: now(), files: {}, restore: { kind: 'rewind', toIndex: 0, prompt: 'look', conversation: true, chat: { at: 0, expect: 0, messages: cut, meta: {} } } } as any)
    expect(gone(store, home, 'src')).toEqual({ removed: 0, kept: 1 })
    expect(fs.existsSync(pic!)).toBe(true)
    store.checkpoints.remove('fork', -1) // the restore point is gone (too old / undone and redone away)
    expect(removeChatAttachments(home, store, ['src'])).toEqual({ removed: 1, kept: 0 })
  })

  it("a deleted chat's text naming another chat's folder never frees a folder a remaining chat owns", () => {
    const home = tmp()
    const store = new MemorySessionStore()
    const [keep] = chatWithPictures(home, store, 'keeper')
    store.create({ id: 'talk', cwd: home, model: 'mock', createdAt: now() })
    store.append('talk', { role: 'user', content: keep! } as ModelMessage)
    expect(chatPictureFolders(home, store, 'talk')).toEqual([attachmentDir(home, 'keeper')])
    expect(gone(store, home, 'talk')).toEqual({ removed: 0, kept: 1 })
    expect(fs.existsSync(keep!)).toBe(true)
    expect(chatPictureFolders(home, store, 'nope')).toEqual([])
  })

  it('leaves files it did not write, sub-folders and a folder another chat id maps to', () => {
    const home = tmp()
    const store = new MemorySessionStore()
    const [pic] = chatWithPictures(home, store, 'a/b')
    const dir = attachmentDir(home, 'a/b')
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine')
    fs.mkdirSync(path.join(dir, 'sub'))
    store.create({ id: 'a_b', cwd: home, model: 'mock', createdAt: now() }) // same folder name
    expect(gone(store, home, 'a/b')).toEqual({ removed: 0, kept: 3 })
    store.delete('a_b')
    expect(removeChatAttachments(home, store, ['a/b'])).toEqual({ removed: 1, kept: 2 })
    expect(fs.existsSync(pic!)).toBe(false)
    expect(fs.readdirSync(dir).sort()).toEqual(['notes.txt', 'sub'])
  })

  it('a chat without pictures is a no-op; a broken store keeps everything', () => {
    const home = tmp()
    const store = new MemorySessionStore()
    expect(removeChatAttachments(home, store, ['never'])).toEqual({ removed: 0, kept: 0 })
    const [pic] = chatWithPictures(home, store, 'x')
    store.delete('x')
    const broken = { ...store, list: () => store.list(), get: () => store.get('x'), search: () => { throw new Error('db locked') } } as unknown as SessionStore
    expect(removeChatAttachments(home, broken, ['x'])).toEqual({ removed: 0, kept: 1 })
    expect(fs.existsSync(pic!)).toBe(true)
  })
})
