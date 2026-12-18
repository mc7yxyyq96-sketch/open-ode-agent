import { DataKeyUnavailableError, isSealed, SqliteSessionStore, type SessionStore } from '@ode/core'
import type { SplitRetry } from './protocol-split'

/** The digest binds a receipt to the original Split request, even after a rewind. */
export type StoredRetry = SplitRetry & { source: string }
interface RetryStore {
  list(sessionId: string, toolCallId?: string): StoredRetry[]
  find(sessionId: string, requestId: string): StoredRetry | undefined
  parent(childSessionId: string): StoredRetry | undefined
  children(sessionId: string): string[]
  unlink(childSessionId: string): void
  busy(sessionId: string): boolean
  insert(row: StoredRetry, limit?: number): boolean
  update(row: StoredRetry): void
}

const recent = 50
const active = (r: StoredRetry) => r.status !== 'done' && r.status !== 'failed' && r.status !== 'interrupted'
const memory = new WeakMap<SessionStore, RetryStore>()

// The CLI and desktop can share a WAL. Never interrupt a retry owned by another live server.
const owners = new Map<string, WeakRef<SqliteSessionStore>>()
function alive(pid: number, id: string) {
  if (pid === process.pid) return owners.get(id)?.deref()?.db.isOpen === true
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export function retryStore(store: SessionStore): RetryStore {
  if (!(store instanceof SqliteSessionStore)) return memoryStore(store)
  const { db, cipher } = store
  db.exec(`
    CREATE TABLE IF NOT EXISTS split_retries (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      tool_call_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      child_session_id TEXT,
      created_at INTEGER NOT NULL,
      owner_pid INTEGER NOT NULL,
      active INTEGER NOT NULL,
      body TEXT NOT NULL,
      UNIQUE(session_id, request_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS split_retry_active ON split_retries(session_id, tool_call_id, task_id) WHERE active=1;
    CREATE INDEX IF NOT EXISTS split_retry_recent ON split_retries(session_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS split_retry_child ON split_retries(child_session_id);
  `)
  const pack = (r: StoredRetry) => {
    const json = JSON.stringify(r)
    return cipher ? cipher.seal(json) : json
  }
  const unpack = (r: { body: string }): StoredRetry => {
    if (!cipher && isSealed(r.body)) throw new DataKeyUnavailableError('The key for encrypted Split retries is unavailable')
    return JSON.parse(cipher ? cipher.open(r.body) : r.body)
  }

  const running = db.prepare('SELECT id, owner_pid, body FROM split_retries WHERE session_id=? AND active=1')
  const interrupt = db.prepare('UPDATE split_retries SET active=0, body=? WHERE id=? AND active=1 AND owner_pid=?')
  function recover(sessionId: string) {
    for (const row of running.all(sessionId) as { id: string; owner_pid: number; body: string }[]) {
      if (alive(row.owner_pid, row.id)) continue
      const saved = unpack(row)
      saved.status = saved.task.status = 'interrupted'
      saved.updatedAt = Date.now()
      if (saved.task.path) saved.task.cleaned = false
      if (saved.task.tests === 'passed') saved.task.tests = 'not-reported'
      saved.task.error ??= 'Retry interrupted when the server stopped.'
      interrupt.run(pack(saved), row.id, row.owner_pid)
      owners.delete(row.id)
    }
  }
  const history = (filter: string) => db.prepare(`
    SELECT body FROM split_retries WHERE session_id=? ${filter}
      AND (active=1 OR rowid IN (SELECT rowid FROM split_retries WHERE session_id=? ${filter}
        ORDER BY created_at DESC, rowid DESC LIMIT ${recent}))
    ORDER BY created_at DESC, rowid DESC`)
  const all = history('')
  const one = history('AND tool_call_id=?')
  const find = db.prepare('SELECT body FROM split_retries WHERE session_id=? AND request_id=?')
  const children = db.prepare('SELECT child_session_id FROM split_retries WHERE session_id=? AND child_session_id IS NOT NULL')
  const unlink = db.prepare('UPDATE split_retries SET child_session_id=NULL, body=? WHERE child_session_id=? AND active=0')
  const byChild = db.prepare('SELECT session_id, request_id FROM split_retries WHERE child_session_id=?')
  const insert = db.prepare(`INSERT INTO split_retries
    (id,session_id,tool_call_id,task_id,request_id,child_session_id,created_at,owner_pid,active,body)
    SELECT ?,?,?,?,?,?,?,?,?,?
    WHERE (SELECT count(*) FROM split_retries WHERE session_id=? AND active=1) < ?
    ON CONFLICT DO NOTHING`)
  const update = db.prepare(`UPDATE split_retries SET child_session_id=?, active=?, body=?
    WHERE id=? AND session_id=? AND tool_call_id=? AND task_id=? AND request_id=? AND active=1`)
  function lookup(sessionId: string, requestId: string) {
    recover(sessionId)
    const row = find.get(sessionId, requestId) as { body: string } | undefined
    return row && unpack(row)
  }
  return {
    list(sid, tool) {
      recover(sid)
      const rows = tool === undefined ? all.all(sid, sid) : one.all(sid, tool, sid, tool)
      return (rows as { body: string }[]).map(unpack)
    },
    find: lookup,
    children(sid) {
      return (children.all(sid) as { child_session_id: string }[]).map(s => s.child_session_id)
    },
    busy(sid) {
      recover(sid)
      const parent = this.parent(sid)
      return !!running.get(sid) || !!(parent && active(parent))
    },
    unlink(child) {
      const row = this.parent(child)
      if (row && !active(row)) unlink.run(pack({ ...row, childSessionId: undefined }), child)
    },
    parent(child) {
      const row = byChild.get(child) as { session_id: string; request_id: string } | undefined
      return row && lookup(row.session_id, row.request_id)
    },
    insert(r, limit = Number.MAX_SAFE_INTEGER) {
      recover(r.sessionId)
      const written = insert.run(r.id, r.sessionId, r.toolCallId, r.taskId, r.requestId, r.childSessionId ?? null, r.createdAt, process.pid, +active(r), pack(r), r.sessionId, limit)
      if (!written.changes) return false
      if (active(r)) owners.set(r.id, new WeakRef(store))
      return true
    },
    update(r) {
      if (owners.get(r.id)?.deref() !== store) return
      const saved = update.run(r.childSessionId ?? null, +active(r), pack(r), r.id, r.sessionId, r.toolCallId, r.taskId, r.requestId)
      if (saved.changes && !active(r)) owners.delete(r.id)
    },
  }
}

/** Embedders using an in-memory SessionStore should never write to the user's home. */
function memoryStore(store: SessionStore): RetryStore {
  const existing = memory.get(store)
  if (existing) return existing
  const rows = new Map<string, StoredRetry>()
  const values = () => {
    for (const [id, r] of rows) if (!store.get(r.sessionId)) rows.delete(id)
    return [...rows.values()]
  }
  function conflicts(old: StoredRetry, row: StoredRetry) {
    if (old.id === row.id) return true
    if (old.sessionId !== row.sessionId) return false
    return old.requestId === row.requestId ||
      (active(old) && active(row) && old.toolCallId === row.toolCallId && old.taskId === row.taskId)
  }
  const result: RetryStore = {
    list(sid, tool) {
      return structuredClone(values().filter(r => r.sessionId === sid && (tool === undefined || r.toolCallId === tool))
        .reverse().sort((a, b) => b.createdAt - a.createdAt).filter((r, i) => i < recent || active(r)))
    },
    find(sid, request) { return structuredClone(values().find(r => r.sessionId === sid && r.requestId === request)) },
    parent(child) { return structuredClone(values().find(r => r.childSessionId === child)) },
    children(sid) { return values().flatMap(r => r.sessionId === sid && r.childSessionId ? [r.childSessionId] : []) },
    busy(sid) { return values().some(r => (r.sessionId === sid || r.childSessionId === sid) && active(r)) },
    unlink(child) {
      for (const r of values()) if (r.childSessionId === child && !active(r)) delete r.childSessionId
    },
    insert(r, limit = Number.MAX_SAFE_INTEGER) {
      const saved = values()
      if (!store.get(r.sessionId) || saved.some(old => conflicts(old, r))) return false
      if (saved.filter(old => old.sessionId === r.sessionId && active(old)).length >= limit) return false
      rows.set(r.id, structuredClone(r))
      return true
    },
    update(r) {
      const old = rows.get(r.id)
      if (old && active(old) && old.sessionId === r.sessionId && old.toolCallId === r.toolCallId && old.taskId === r.taskId && old.requestId === r.requestId)
        rows.set(r.id, structuredClone(r))
    },
  }
  memory.set(store, result)
  return result
}
