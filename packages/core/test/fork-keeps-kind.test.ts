import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forkSession, MemorySessionStore, SqliteSessionStore, type SessionStore } from '../src'

// A copy of an Assistant chat used to come out as a Coding chat (no `profile`), and a chat's plugin pick was dropped
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-kind-'))
  dirs.push(d)
  return d
}
function seed(store: SessionStore, id: string, extra: Record<string, unknown>) {
  store.create({ id, cwd: '/home/u/.ode/assistant', model: 'mock/mock', createdAt: new Date().toISOString(), title: 'Trip plan', ...extra })
  store.append(id, { role: 'user', content: 'plan a trip' }, { role: 'assistant', content: 'sure' }, { role: 'user', content: 'cheaper please' }, { role: 'assistant', content: 'ok' })
}

describe('a fork keeps what the chat was set up with', () => {
  it('stays after reopening the store (a restart)', () => {
    const file = path.join(tmp(), 'sessions.db')
    const a = new SqliteSessionStore(file)
    seed(a, 'src-r', { plugins: ['notes'] })
    const id = forkSession({ store: a, sessionId: 'src-r', index: 2 }).meta.id
    const b = new SqliteSessionStore(file)
    expect(b.get(id)!.meta).toMatchObject({ plugins: ['notes'], forkedFrom: { id: 'src-r', index: 2 } })
  })

  it('keeps the plugins picked for the chat (an empty pick too) as its own copy', () => {
    const store = new MemorySessionStore()
    seed(store, 'src-p', { plugins: ['lint-helper'] })
    seed(store, 'src-none', { plugins: [] })
    const f = forkSession({ store, sessionId: 'src-p' })
    expect(store.get(f.meta.id)!.meta.plugins).toEqual(['lint-helper'])
    store.get(f.meta.id)!.meta.plugins!.push('other')
    expect(store.get('src-p')!.meta.plugins).toEqual(['lint-helper'])
    expect(store.get(forkSession({ store, sessionId: 'src-none' }).meta.id)!.meta.plugins).toEqual([])
  })

  it('a chat without a plugin pick forks without one', () => {
    const store = new MemorySessionStore()
    seed(store, 'src-c', {})
    const m = store.get(forkSession({ store, sessionId: 'src-c' }).meta.id)!.meta
    expect('plugins' in m).toBe(false)
  })
})
