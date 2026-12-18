import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DataKeyUnavailableError, FieldCipher, MemorySessionStore, SqliteSessionStore, type SessionStore } from '@ode/core'
import { afterEach, describe, expect, it } from 'vitest'
import { retryStore, type StoredRetry } from '../src/split-retry-store'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

function seed(store: SessionStore, id = 'parent') {
  store.create({ id, cwd: '/project', model: 'mock/local', createdAt: new Date().toISOString() })
}
function retry(createdAt: number, status: 'running' | 'done' = 'running'): StoredRetry {
  return {
    id: randomUUID(), requestId: randomUUID(), sessionId: 'parent', toolCallId: 'split', taskId: 'split:0',
    source: 'original-call-digest', createdAt, updatedAt: createdAt, status,
    task: { id: 'split:0', description: 'private task title', branch: 'agent/split-rerun-1', status, tests: 'not-reported' },
  }
}
function sqlite(file = ':memory:', cipher: FieldCipher | null = null) {
  const store = new SqliteSessionStore(file, { cipher })
  cleanup.push(() => { if (store.db.isOpen) store.close() })
  return store
}
function dbFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-retry-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'sessions.db')
}

describe.each(['memory', 'sqlite'])('Split retry receipts in %s', kind => {
  function setup() {
    const store = kind === 'memory' ? new MemorySessionStore() : sqlite()
    seed(store)
    return { store, log: retryStore(store) }
  }

  it('deduplicates requests and active tasks, preserving independent sessions and child lookups', () => {
    const { store, log } = setup()
    seed(store, 'different')
    const first = retry(1)
    expect(log.insert(first)).toBe(true)
    expect(log.insert({ ...retry(2), taskId: 'split:1' }, 1)).toBe(false)
    expect(log.insert(retry(2))).toBe(false)
    expect(log.insert({ ...retry(3, 'done'), sessionId: 'different', requestId: first.requestId })).toBe(true)
    expect(log.insert({ ...retry(4, 'done'), taskId: 'split:1', requestId: first.requestId })).toBe(false)
    log.update({ ...first, sessionId: 'different', status: 'done' })
    expect(log.find('parent', first.requestId)).toEqual(first)
    const second = retry(5)
    log.update({ ...first, childSessionId: 'child', status: 'awaiting' })
    expect(log.parent('child')).toMatchObject({ id: first.id, status: 'awaiting', source: first.source })
    expect(log.parent('unknown')).toBeUndefined()
    expect(log.insert(second)).toBe(false)
    const done = { ...retry(1, 'done'), id: first.id, requestId: first.requestId, childSessionId: 'child', updatedAt: 6 }
    log.update(done)
    log.update(first)
    expect(log.insert(second)).toBe(true)
    expect(retryStore(store).find('parent', first.requestId)).toEqual(done)
    expect(log.insert({ ...retry(7, 'done'), requestId: first.requestId })).toBe(false)
    expect(log.list('parent')).toEqual([second, done])
    log.update({ ...second, status: 'failed' })
    store.delete('parent')
    expect(log.list('parent')).toEqual([])
    expect(log.parent('child')).toBeUndefined()
    expect(log.list('different')).toHaveLength(1)
  })

  it('keeps older active attempts visible and older requests idempotent beyond the history window', () => {
    const { log } = setup()
    const first = retry(0)
    expect(log.insert(first)).toBe(true)
    const old = { ...retry(1, 'done'), toolCallId: 'older' }
    expect(log.insert(old)).toBe(true)
    for (let i = 2; i <= 51; i++) expect(log.insert({ ...retry(i, 'done'), toolCallId: 'newer' })).toBe(true)
    const list = log.list('parent')
    expect(list.map(r => r.createdAt)).toEqual([...Array.from({ length: 50 }, (_, i) => 51 - i), 0])
    expect(log.list('parent', 'older')).toEqual([old])
    expect(log.find('parent', old.requestId)).toEqual(old)
    expect(log.insert(old)).toBe(false)
    list[50].task.branch = 'changed-in-client'
    expect(log.find('parent', first.requestId)).toEqual(first)
    log.update({ ...first, status: 'interrupted' })
  })
})

it('respects a second live SQLite connection, then recovers the interrupted row without rerunning it', () => {
  const file = dbFile()
  const first = sqlite(file)
  seed(first)
  const other = sqlite(file)
  const runner = retryStore(first)
  const observer = retryStore(other)
  const job = { ...retry(1), childSessionId: 'child' }
  job.task.path = '/project/worktree'
  expect(runner.insert(job)).toBe(true)
  expect(observer.insert(retry(2))).toBe(false)
  expect(observer.parent('child')).toEqual(job)
  first.close()
  const recovered = observer.parent('child')
  expect(recovered).toMatchObject({ id: job.id, status: 'interrupted', task: { status: 'interrupted', branch: job.task.branch, cleaned: false, path: job.task.path } })
  expect(recovered?.task.error).toContain('interrupted')
  expect(observer.find('parent', job.requestId)).toEqual(recovered)
  expect(observer.insert({ ...retry(3), requestId: job.requestId })).toBe(false)
  const next = retry(4)
  expect(observer.insert(next)).toBe(true)
  observer.update({ ...next, status: 'done' })
  expect(retryStore(sqlite(file)).list('parent').map(row => row.status)).toEqual(['done', 'interrupted'])
})

it('encrypts branch, diff and report using the same cipher as the session and fails closed without it', () => {
  const file = dbFile()
  const cipher = new FieldCipher(randomBytes(32))
  const store = sqlite(file, cipher)
  seed(store)
  const row = retry(1, 'done')
  row.task.diff = 'a private diff'
  row.task.report = 'a private report'
  expect(retryStore(store).insert(row)).toBe(true)
  const raw = store.db.prepare('SELECT body FROM split_retries').get() as { body: string }
  expect(raw.body).toMatch(/^enc1:/)
  expect(raw.body).not.toContain('private')
  store.close()
  expect(() => retryStore(sqlite(file)).list('parent')).toThrow(DataKeyUnavailableError)
  expect(retryStore(sqlite(file, cipher)).list('parent')).toEqual([row])
})
