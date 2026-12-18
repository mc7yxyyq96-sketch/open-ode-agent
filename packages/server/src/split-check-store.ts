import { DataKeyUnavailableError, isSealed, SqliteSessionStore, type SessionStore } from '@ode/core'
import type { SplitCheck } from './protocol-split'

/** Proofs never reach this ledger. The stored receipt can explain a decision after
 * restart, but only the live verifier which minted a proof can authorize a merge. */
export interface CheckRecord { check: SplitCheck; source: string }
type Child = { sessionId: string; toolCallId: string; taskId: string; source: string }
const live = new Map<string, WeakRef<SqliteSessionStore>>()
const memories = new WeakMap<SessionStore, { rows: Map<string, CheckRecord>; children: Map<string, Child> }>()
function alive(id: string, pid: number) {
  if (pid === process.pid) return !!live.get(id)?.deref()?.db.isOpen
  try { process.kill(pid, 0); return true }
  catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH' }
}

export function checkStore(store: SessionStore) {
  const sql = store instanceof SqliteSessionStore ? store : undefined
  const db = sql?.db
  const mem = memories.get(store) ?? { rows: new Map<string, CheckRecord>(), children: new Map<string, Child>() }
  if (!sql) memories.set(store, mem)
  db?.exec(`
    CREATE TABLE IF NOT EXISTS split_checks (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      owner_pid INTEGER NOT NULL,
      active INTEGER NOT NULL,
      body TEXT NOT NULL,
      UNIQUE(session_id, request_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_check ON split_checks(session_id) WHERE active=1;
    CREATE TABLE IF NOT EXISTS split_check_children (
      child_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS split_check_parent ON split_check_children(session_id);
  `)
  function pack(row: unknown) {
    const body = JSON.stringify(row)
    return sql?.cipher ? sql.cipher.seal(body) : body
  }
  function unpack<T>(row: unknown): T {
    const { body } = row as { body: string }
    if (!sql?.cipher && isSealed(body)) throw new DataKeyUnavailableError('Cannot read protected verification records')
    return JSON.parse(sql?.cipher ? sql.cipher.open(body) : body)
  }
  const sqlRunning = db?.prepare('SELECT id, owner_pid, body FROM split_checks WHERE session_id=? AND active=1')
  const sqlList = db?.prepare('SELECT body FROM split_checks WHERE session_id=? ORDER BY rowid DESC LIMIT 20')
  const sqlFind = db?.prepare('SELECT body FROM split_checks WHERE session_id=? AND request_id=?')
  const sqlInsert = db?.prepare('INSERT INTO split_checks(id,session_id,request_id,owner_pid,active,body) VALUES(?,?,?,?,1,?) ON CONFLICT DO NOTHING')
  const sqlUpdate = db?.prepare('UPDATE split_checks SET body=?,active=? WHERE id=? AND session_id=?')
  const sqlChild = db?.prepare('SELECT body FROM split_check_children WHERE child_id=?')
  const sqlChildren = db?.prepare('SELECT child_id FROM split_check_children WHERE session_id=?')
  const sqlLink = db?.prepare('INSERT INTO split_check_children(child_id,session_id,body) VALUES(?,?,?) ON CONFLICT DO NOTHING')
  function busy(sid: string) {
    if (!db) return [...mem.rows.values()].some(r => r.check.sessionId === sid && r.check.active)
    const held = sqlRunning!.get(sid) as { id: string; owner_pid: number; body: string } | undefined
    if (!held) return false
    if (alive(held.id, held.owner_pid)) return true
    const row = unpack<CheckRecord>(held)
    Object.assign(row.check, { active: false, status: 'stale', updatedAt: Date.now(), approvalId: undefined, childSessionId: undefined, visualRunning: undefined })
    db.prepare('UPDATE split_checks SET active=0, body=? WHERE id=? AND active=1 AND owner_pid=?').run(pack(row), held.id, held.owner_pid)
    live.delete(held.id)
    return !!sqlRunning!.get(sid)
  }
  return {
    busy,
    list(sid: string): CheckRecord[] {
      busy(sid)
      if (sqlList) return sqlList.all(sid).map(r => unpack<CheckRecord>(r))
      return structuredClone([...mem.rows.values()].filter(r => r.check.sessionId === sid).reverse().slice(0, 20))
    },
    find(sid: string, request: string) {
      if (!db) return structuredClone([...mem.rows.values()].find(r => r.check.sessionId === sid && r.check.requestId === request))
      const row = sqlFind!.get(sid, request)
      return row ? unpack<CheckRecord>(row) : undefined
    },
    insert(row: CheckRecord) {
      const c = row.check
      if (busy(c.sessionId)) return false
      if (sql) {
        if (!sqlInsert!.run(c.id, c.sessionId, c.requestId, process.pid, pack(row)).changes) return false
        live.set(c.id, new WeakRef(sql))
      } else mem.rows.set(c.id, structuredClone(row))
      return true
    },
    save(row: CheckRecord) {
      const c = row.check
      if (sql) {
        sqlUpdate!.run(pack(row), +c.active, c.id, c.sessionId)
        if (c.active) live.set(c.id, new WeakRef(sql))
        else live.delete(c.id)
      } else if (store.get(c.sessionId)) mem.rows.set(c.id, structuredClone(row))
    },
    link(id: string, parent: Child) {
      if (sqlLink) sqlLink.run(id, parent.sessionId, pack(parent))
      else mem.children.set(id, parent)
    },
    parent(id: string) {
      if (!sqlChild) return store.get(id) ? mem.children.get(id) : undefined
      const row = sqlChild.get(id)
      return row ? unpack<Child>(row) : undefined
    },
    children(sid: string) {
      if (sqlChildren) return (sqlChildren.all(sid) as { child_id: string }[]).map(row => row.child_id)
      return [...mem.children].filter(([, parent]) => parent.sessionId === sid).map(([id]) => id)
    },
    deleted(sid: string) {
      mem.children.delete(sid)
      for (const [id, row] of mem.rows) if (row.check.sessionId === sid) mem.rows.delete(id)
      for (const [id, p] of mem.children) if (p.sessionId === sid) mem.children.delete(id)
    },
  }
}
