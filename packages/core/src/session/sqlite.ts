import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { ModelMessage } from 'ai'
import { blobHash, type Checkpoint, type CheckpointStore } from './checkpoints'
import { buildSnippet, ftsExpression, isFtsTerm, likePattern, parseSearchQuery, type MessageMatch, type ParsedQuery } from './search'
import { finishHits, messageText, sessionHit, type LessonWrite, type RankedHit, type SessionMeta, type SessionSearchHit, type SessionStore, type StoredLesson } from './store'
import { wakePatch } from './auto-archive'
import { dataCipher, DataKeyUnavailableError, isSealed, type FieldCipher } from '../enterprise/at-rest'

const SCHEMA_VERSION = 3
/** message rows scanned per search before results are cut (the newest/best are kept) */
const SEARCH_SCAN = 20_000
/** FTS `text` column stays searchable without holding multi-MB Write bodies twice */
const FTS_TEXT_MAX = 16_000

function ftsText(m: ModelMessage): string {
  const t = messageText(m)
  return t.length > FTS_TEXT_MAX ? t.slice(0, FTS_TEXT_MAX) : t
}

function tightenDbFileModes(file: string): boolean {
  let hasWal = false
  for (const ext of ['', '-wal', '-shm']) {
    const p = file + ext
    try {
      if (fs.existsSync(p)) {
        fs.chmodSync(p, 0o600)
        if (ext === '-wal') hasWal = true
      }
    } catch {}
  }
  return hasWal
}

/**
 * SQLite session store (node:sqlite, so no native module to rebuild for Electron).
 * One row per session, one row per message; WAL so the CLI and the desktop app can share the file.
 * write-through in-memory cache so a long chat's turn does not re-JSON.parse every store.get.
 */
export class SqliteSessionStore implements SessionStore {
  readonly db: DatabaseSync
  private q: Record<string, StatementSync>
  readonly checkpoints: CheckpointStore
  /** live session message cache (id → meta + messages); dropped on delete or external DB writes */
  private cache = new Map<string, { meta: SessionMeta; messages: ModelMessage[] }>()
  private walTightened = false
  private lastDataVersion = -1

  /** encryption at rest: content, titles, extra fields, checkpoints and snapshot blobs are sealed (ids, folders, model names, times are not) */
  readonly cipher: FieldCipher | undefined

  constructor(
    readonly file: string,
    o: { cipher?: FieldCipher | null } = {},
  ) {
    this.cipher = o.cipher === null ? undefined : (o.cipher ?? dataCipher())
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;')
      this.migrate()
      // Short-lived, encrypted like the messages. Kept out of chat search, forks
      // and public metadata. Deleting a chat also removes its pending workflow.
      this.db.exec('CREATE TABLE IF NOT EXISTS work_resume (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, state TEXT NOT NULL)')
      // Use the source message as the parent so rewind and deletion revoke
      // saved lessons as part of the same SQLite operation.
      this.db.exec(`CREATE TABLE IF NOT EXISTS work_lessons (
        session_id TEXT NOT NULL, seq INTEGER NOT NULL, pin TEXT NOT NULL, revision TEXT NOT NULL,
        state TEXT NOT NULL, PRIMARY KEY(session_id, pin),
        FOREIGN KEY(session_id, seq) REFERENCES messages(session_id, seq) ON DELETE CASCADE)`)
      if (file !== ':memory:') this.walTightened = tightenDbFileModes(file)
      const p = (sql: string) => this.db.prepare(sql)
      this.q = {
        insertSession: p(
          'INSERT INTO sessions (id, cwd, model, title, mode, created_at, updated_at, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ),
        getSession: p('SELECT * FROM sessions WHERE id = ?'),
        messages: p('SELECT content FROM messages WHERE session_id = ? ORDER BY seq'),
        maxSeq: p('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE session_id = ?'),
        insertMessage: p('INSERT INTO messages (session_id, seq, role, content, text, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
        touch: p('UPDATE sessions SET updated_at = ? WHERE id = ?'),
        list: p(
          'SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count FROM sessions s ORDER BY s.updated_at DESC, s.created_at DESC',
        ),
        update: p('UPDATE sessions SET cwd = ?, model = ?, title = ?, mode = ?, extra = ? WHERE id = ?'),
        delete: p('DELETE FROM sessions WHERE id = ?'),
        truncate: p('DELETE FROM messages WHERE session_id = ? AND seq > ?'),
        seqAt: p('SELECT seq FROM messages WHERE session_id = ? ORDER BY seq LIMIT 1 OFFSET ?'),
        byIds: p(
          'SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?))',
        ),
        msgIndex: p('SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND seq < ?'),
        msgText: p('SELECT role, text FROM messages WHERE session_id = ? AND seq = ?'),
        dataVersion: p('PRAGMA data_version'),
      }
      this.checkpoints = new SqliteCheckpointStore(this.db, (fn) => this.tx(fn), this.cipher)
      this.syncExternalWrites()
    } catch (e) {
      // an unreadable file must not stay open (Windows could not move it aside while it is)
      try {
        this.db.close()
      } catch {}
      throw e
    }
  }

  private migrate() {
    const v = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (v >= SCHEMA_VERSION) return this.checkSearchIndex()
    if (v < 2) this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        cwd TEXT NOT NULL,
        model TEXT NOT NULL,
        title TEXT,
        mode TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        extra TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS messages (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(updated_at DESC);
      -- v2: checkpoints (file snapshots per user message) over content-addressed blobs
      CREATE TABLE IF NOT EXISTS blobs (
        hash TEXT PRIMARY KEY,
        size INTEGER NOT NULL,
        data BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        msg_index INTEGER NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_id, msg_index)
      );
      CREATE TABLE IF NOT EXISTS checkpoint_blobs (
        session_id TEXT NOT NULL,
        msg_index INTEGER NOT NULL,
        hash TEXT NOT NULL,
        PRIMARY KEY (session_id, msg_index, hash),
        FOREIGN KEY (session_id, msg_index) REFERENCES checkpoints(session_id, msg_index) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS checkpoint_blobs_hash ON checkpoint_blobs(hash);
    `)
    // v3: full-text index over message text (FTS5 trigram: substring matches, works for CJK and code)
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='rowid', tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      INSERT INTO messages_fts(messages_fts) VALUES ('rebuild');
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
  }

  /** The index follows message rowids; if they ever drift (e.g. an external VACUUM), rebuild it. */
  private checkSearchIndex() {
    const n = (sql: string) => Number((this.db.prepare(sql).get() as { n: number }).n)
    if (n('SELECT COUNT(*) AS n FROM messages') !== n('SELECT COUNT(*) AS n FROM messages_fts_docsize')) this.reindex()
  }

  /** Rebuild the full-text index from the messages table. */
  reindex() {
    this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')")
  }

  /** Invalidate in-memory session cache when another process (e.g. CLI vs Desktop) commits to the WAL. */
  private syncExternalWrites() {
    if (this.file === ':memory:') return
    const dv = Number((this.q.dataVersion.get() as { data_version?: number } | undefined)?.data_version ?? 0)
    if (this.lastDataVersion !== -1 && dv !== this.lastDataVersion) this.cache.clear()
    this.lastDataVersion = dv
  }

  private tx<T>(fn: () => T): T {
    this.syncExternalWrites()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      if (!this.walTightened && this.file !== ':memory:') this.walTightened = tightenDbFileModes(this.file)
      this.syncExternalWrites()
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private seal(v: string): string
  private seal(v: string | null): string | null
  private seal(v: string | null): string | null {
    return v == null || !this.cipher ? v : this.cipher.seal(v)
  }

  private open(v: string): string
  private open(v: string | null | undefined): string | null | undefined
  private open(v: string | null | undefined): string | null | undefined {
    if (v == null || !isSealed(v)) return v
    if (!this.cipher) throw new DataKeyUnavailableError('sessions.db holds encrypted chats and no data key is loaded')
    return this.cipher.open(v)
  }

  private toMeta(row: any): SessionMeta {
    const extra = JSON.parse(this.open(row.extra ?? '{}'))
    return {
      ...extra,
      id: row.id,
      cwd: row.cwd,
      model: row.model,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.title != null ? { title: this.open(row.title) } : {}),
      ...(row.mode != null ? { mode: row.mode } : {}),
      ...(row.message_count != null ? { messageCount: Number(row.message_count) } : {}),
    }
  }

  private extra(meta: SessionMeta) {
    const { id: _i, cwd: _c, model: _m, createdAt: _cr, updatedAt: _u, title: _t, mode: _mo, messageCount: _n, ...rest } = meta
    return this.seal(JSON.stringify(rest))
  }

  /** a message row: content sealed; the search column stays empty when encrypted (search decrypts instead) */
  private insertMessage(id: string, seq: number, m: ModelMessage, at: string) {
    this.q.insertMessage.run(id, seq, m.role, this.seal(JSON.stringify(m)), this.cipher ? '' : ftsText(m), at)
  }

  create(meta: SessionMeta) {
    this.syncExternalWrites()
    const now = meta.updatedAt ?? meta.createdAt ?? new Date().toISOString()
    this.q.insertSession.run(meta.id, meta.cwd, meta.model, this.seal(meta.title ?? null), meta.mode ?? null, meta.createdAt, now, this.extra(meta))
    if (!this.walTightened && this.file !== ':memory:') this.walTightened = tightenDbFileModes(this.file)
    this.syncExternalWrites()
    this.cache.set(meta.id, { meta: { ...meta, updatedAt: now }, messages: [] })
  }

  has(id: string) {
    return !!this.q.getSession.get(id)
  }

  get(id: string): { meta: SessionMeta; messages: ModelMessage[] } | undefined {
    this.syncExternalWrites()
    const hit = this.cache.get(id)
    if (hit) return hit
    const row = this.q.getSession.get(id)
    if (!row) return undefined
    const messages = (this.q.messages.all(id) as Array<{ content: string }>).map((r) => JSON.parse(this.open(r.content)) as ModelMessage)
    const s = { meta: this.toMeta(row), messages }
    this.cache.set(id, s)
    return s
  }

  append(id: string, ...messages: ModelMessage[]) {
    this.appendAt(id, new Date().toISOString(), messages)
  }

  private appendAt(id: string, at: string, messages: ModelMessage[]) {
    if (!messages.length) return
    let extra = ''
    this.tx(() => {
      const row = this.q.getSession.get(id) as { extra?: string } | undefined
      if (!row) throw new Error(`Unknown session ${id}`)
      extra = this.open(row.extra ?? '')
      let seq = Number((this.q.maxSeq.get(id) as { n: number }).n)
      for (const m of messages) this.insertMessage(id, ++seq, m, at)
      this.q.touch.run(at, id)
    })
    const c = this.cache.get(id)
    if (c) {
      c.messages.push(...messages)
      c.meta = { ...c.meta, updatedAt: at, messageCount: (c.meta.messageCount ?? c.messages.length - messages.length) + messages.length }
    }
    // new activity brings an auto-archived chat back (a cheap text check first: most chats are not archived)
    if (extra.includes('"archivedBy":"auto"')) {
      const wake = wakePatch(JSON.parse(extra), at)
      if (wake) this.updateMeta(id, wake)
    }
  }

  /** many meta patches in one transaction (an auto-archive sweep of thousands of chats) */
  updateMetaMany(patches: ReadonlyArray<[string, Partial<SessionMeta>]>) {
    if (!patches.length) return
    this.tx(() => {
      for (const [id, patch] of patches) {
        const row = this.q.getSession.get(id)
        if (!row) continue
        const m = { ...this.toMeta(row), ...patch }
        this.q.update.run(m.cwd, m.model, this.seal(m.title ?? null), m.mode ?? null, this.extra(m), id)
      }
    })
    for (const [id, patch] of patches) {
      const c = this.cache.get(id)
      if (c) c.meta = { ...c.meta, ...patch }
    }
  }

  list(): SessionMeta[] {
    this.syncExternalWrites()
    return this.q.list.all().map((r) => this.toMeta(r))
  }

  saveWork(id: string, entry?: { info: import('./store').WorkCheckpoint; state: string }) {
    this.syncExternalWrites()
    this.tx(() => {
      const row = this.q.getSession.get(id)
      if (!row) throw new Error('Missing work session')
      const meta = { ...this.toMeta(row), workCheckpoint: entry?.info }
      if (entry) this.db.prepare('INSERT OR REPLACE INTO work_resume(session_id, state) VALUES (?, ?)').run(id, this.seal(entry.state))
      else this.db.prepare('DELETE FROM work_resume WHERE session_id = ?').run(id)
      this.q.update.run(meta.cwd, meta.model, this.seal(meta.title ?? null), meta.mode ?? null, this.extra(meta), id)
    })
    const c = this.cache.get(id)
    if (c) c.meta = { ...c.meta, workCheckpoint: entry?.info }
  }

  lessonSessions() {
    return this.db.prepare('SELECT DISTINCT session_id FROM work_lessons').all().map(row => String(row.session_id))
  }

  loadLessons(id: string): StoredLesson[] {
    const rows = this.db.prepare('SELECT seq, pin, revision, state FROM work_lessons WHERE session_id = ?').all(id)
    return rows.map(row => ({
      pin: String(row.pin), revision: String(row.revision), state: this.open(String(row.state)),
      index: Number(this.q.msgIndex.get(id, row.seq)?.n),
    }))
  }

  writeLesson(id: string, entry: StoredLesson, expected: string) {
    return this.writeLessons(() => [{ id, entry, expected }])
  }

  writeLessons(prepare: () => LessonWrite[] | undefined) {
    return this.tx(() => {
      const changes = prepare()
      if (!changes?.length) return false
      const previous = this.db.prepare('SELECT revision FROM work_lessons WHERE session_id = ? AND pin = ?')
      const write = this.db.prepare('INSERT OR REPLACE INTO work_lessons(session_id, seq, pin, revision, state) VALUES (?, ?, ?, ?, ?)')
      const ready = []
      for (const { id, entry, expected } of changes) {
        const seq = this.q.seqAt.get(id, entry.index)?.seq
        if (seq === undefined || this.q.msgText.get(id, seq)?.role !== 'tool') return false
        if ((previous.get(id, entry.pin)?.revision ?? '') !== expected) return false
        ready.push({ id, seq, entry })
      }
      for (const { id, seq, entry } of ready) write.run(id, seq, entry.pin, entry.revision, this.seal(entry.state))
      return true
    })
  }

  loadWork(id: string) {
    const row = this.db.prepare('SELECT state FROM work_resume WHERE session_id = ?').get(id) as { state: string } | undefined
    return row && this.open(row.state)
  }

  updateMeta(id: string, patch: Partial<SessionMeta>) {
    this.syncExternalWrites()
    const row = this.q.getSession.get(id)
    if (!row) throw new Error(`Unknown session ${id}`)
    const m = { ...this.toMeta(row), ...patch }
    this.q.update.run(m.cwd, m.model, this.seal(m.title ?? null), m.mode ?? null, this.extra(m), id)
    this.syncExternalWrites()
    const c = this.cache.get(id)
    if (c) c.meta = { ...c.meta, ...patch }
  }

  delete(id: string) {
    this.syncExternalWrites()
    const gone = Number(this.q.delete.run(id).changes) > 0
    if (gone) {
      this.cache.delete(id)
      ;(this.checkpoints as SqliteCheckpointStore).prune()
    }
    this.syncExternalWrites()
    return gone
  }

  truncate(id: string, count: number) {
    this.syncExternalWrites()
    if (!this.q.getSession.get(id)) throw new Error(`Unknown session ${id}`)
    // messages keep their seq numbers; drop everything after the count-th one
    const row = count > 0 ? (this.q.seqAt.get(id, count - 1) as { seq: number } | undefined) : { seq: 0 }
    if (!row) return
    if (this.loadWork(id) && (this.get(id)?.messages.length ?? 0) > count) this.saveWork(id)
    this.q.truncate.run(id, row.seq)
    this.syncExternalWrites()
    const c = this.cache.get(id)
    if (c) {
      c.messages.length = Math.max(0, count)
      c.meta = { ...c.meta, messageCount: c.messages.length }
    }
  }

  /** message rows (session, seq, rank) matching the parsed query, best first (FTS) or in order */
  private matchRows(p: ParsedQuery, sessionId?: string, cap = SEARCH_SCAN): Array<{ sid: string; seq: number; rank: number }> {
    if (this.cipher) return this.scanRows(p, sessionId, cap)
    const expr = ftsExpression(p.terms)
    const like = [...p.terms.filter((t) => !expr || !isFtsTerm(t)).map((t) => ({ t, not: false })), ...p.exclude.map((t) => ({ t, not: true }))]
    const where = like.map((l) => `m.text ${l.not ? 'NOT ' : ''}LIKE ? ESCAPE '\\'`)
    const args: Array<string | number> = like.map((l) => likePattern(l.t))
    if (sessionId) (where.push('m.session_id = ?'), args.push(sessionId))
    const sql = expr
      ? `SELECT m.session_id AS sid, m.seq AS seq, bm25(messages_fts) AS rank FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
         WHERE messages_fts MATCH ?${where.map((w) => ` AND ${w}`).join('')} ORDER BY ${sessionId ? 'm.seq' : 'rank'} LIMIT ?`
      : `SELECT m.session_id AS sid, m.seq AS seq, 0 AS rank FROM messages m WHERE ${where.join(' AND ') || '1'} ORDER BY m.session_id, m.seq LIMIT ?`
    return this.db.prepare(sql).all(...(expr ? [expr] : []), ...args, cap) as any
  }

  /** encrypted store: no index on disk, so decrypt and scan (newest chats first) */
  private scanRows(p: ParsedQuery, sessionId: string | undefined, cap: number): Array<{ sid: string; seq: number; rank: number }> {
    const terms = p.terms.map((t) => t.toLowerCase())
    const not = p.exclude.map((t) => t.toLowerCase())
    const rows = (
      sessionId
        ? this.db.prepare('SELECT session_id AS sid, seq, content FROM messages WHERE session_id = ? ORDER BY seq').all(sessionId)
        : this.db.prepare('SELECT m.session_id AS sid, m.seq AS seq, m.content AS content FROM messages m JOIN sessions s ON s.id = m.session_id ORDER BY s.updated_at DESC, m.seq').all()
    ) as Array<{ sid: string; seq: number; content: string }>
    const out: Array<{ sid: string; seq: number; rank: number }> = []
    for (const r of rows) {
      const text = this.rowText(r.content).toLowerCase()
      if (terms.every((t) => text.includes(t)) && !not.some((t) => text.includes(t))) out.push({ sid: r.sid, seq: Number(r.seq), rank: 0 })
      if (out.length >= cap) break
    }
    return out
  }

  private rowText(content: string): string {
    try {
      return ftsText(JSON.parse(this.open(content)) as ModelMessage)
    } catch {
      return ''
    }
  }

  private msgTextAt(sid: string, seq: number): { role: string; text: string } | undefined {
    if (!this.cipher) return this.q.msgText.get(sid, seq) as { role: string; text: string } | undefined
    const r = this.db.prepare('SELECT role, content FROM messages WHERE session_id = ? AND seq = ?').get(sid, seq) as { role: string; content: string } | undefined
    return r && { role: r.role, text: this.rowText(r.content) }
  }

  private toMatch(sid: string, seq: number, terms: string[]): MessageMatch | undefined {
    const r = this.msgTextAt(sid, seq)
    const sn = r && buildSnippet(r.text, terms)
    if (!r || !sn) return undefined
    return { index: Number((this.q.msgIndex.get(sid, seq) as { n: number }).n), role: r.role, snippet: sn.text, ranges: sn.ranges }
  }

  search(query: string, limit = 50): SessionSearchHit[] {
    const p = parseSearchQuery(query)
    if (!p.terms.length) return this.list().slice(0, limit)
    // best message per session (rows come best-ranked first) and how many messages matched
    const best = new Map<string, { seq: number; rank: number; count: number }>()
    for (const r of this.matchRows(p)) {
      const b = best.get(r.sid)
      if (b) b.count++
      else best.set(r.sid, { seq: Number(r.seq), rank: Number(r.rank), count: 1 })
    }
    // sessions whose title or folder holds every term
    const all = (col: string) => p.terms.map(() => `${col} LIKE ? ESCAPE '\\'`).join(' AND ')
    const titled = all("COALESCE(title, '')")
    const cwded = all('cwd')
    const pats = p.terms.map(likePattern)
    const meta = this.cipher
      ? this.list()
          .filter((m) => [m.title ?? '', m.cwd].some((v) => p.terms.every((t) => v.toLowerCase().includes(t.toLowerCase()))))
          .map((m) => ({ id: m.id }))
      : (this.db.prepare(`SELECT id FROM sessions WHERE (${titled}) OR (${cwded})`).all(...pats, ...pats) as Array<{ id: string }>)
    const ids = [...new Set([...best.keys(), ...meta.map((r) => r.id)])]
    if (!ids.length) return []
    const rows = this.q.byIds.all(JSON.stringify(ids)).map((r) => this.toMeta(r))
    const ranked: RankedHit[] = []
    for (const m of rows) {
      const b = best.get(m.id)
      const match = b && this.toMatch(m.id, b.seq, p.terms)
      const r = sessionHit(m, p.terms, match ? [match] : [], b?.count ?? 0, p.exclude)
      if (r) ranked.push({ ...r, rank: b?.rank ?? 0 })
    }
    return finishHits(ranked, limit)
  }

  searchSession(id: string, query: string, limit = 200): MessageMatch[] {
    const p = parseSearchQuery(query)
    if (!p.terms.length) return []
    const out: MessageMatch[] = []
    for (const r of this.matchRows(p, id, limit)) {
      const m = this.toMatch(id, Number(r.seq), p.terms)
      if (m) out.push(m)
    }
    return out
  }

  /**
   * Import phase 1/2 JSONL sessions (`<dir>/<id>.jsonl`, first line `{meta}`, then `{message}` lines).
   * Idempotent: sessions already in the database are skipped. Files are left in place.
   */
  importJsonl(dir: string): { imported: string[]; skipped: number; failed: Array<{ file: string; error: string }> } {
    const res = { imported: [] as string[], skipped: 0, failed: [] as Array<{ file: string; error: string }> }
    let files: string[]
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
    } catch {
      return res
    }
    for (const f of files) {
      const file = path.join(dir, f)
      try {
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())
        if (!lines.length) throw new Error('empty file')
        const meta = JSON.parse(lines[0]).meta as SessionMeta
        if (!meta?.id || !meta.cwd || !meta.model) throw new Error('missing meta record')
        if (this.has(meta.id)) {
          res.skipped++
          continue
        }
        const messages = lines.slice(1).map((l) => JSON.parse(l).message as ModelMessage).filter(Boolean)
        const mtime = fs.statSync(file).mtime.toISOString()
        this.tx(() => {
          this.q.insertSession.run(meta.id, meta.cwd, meta.model, this.seal(meta.title ?? null), meta.mode ?? null, meta.createdAt ?? mtime, mtime, this.extra(meta))
          messages.forEach((m, i) => this.insertMessage(meta.id, i + 1, m, mtime))
        })
        res.imported.push(meta.id)
      } catch (e: any) {
        res.failed.push({ file, error: e?.message ?? String(e) })
      }
    }
    if (res.imported.length) this.backfillTitles()
    return res
  }

  /** Untitled sessions (e.g. imported from JSONL) get their first user message as title, so lists and search read well. */
  backfillTitles(): number {
    if (this.cipher) return this.backfillTitlesSealed()
    const r = this.db
      .prepare(
        `UPDATE sessions SET title = substr(trim(replace(replace(
           (SELECT m.text FROM messages m WHERE m.session_id = sessions.id AND m.role = 'user' AND m.text <> '' ORDER BY m.seq LIMIT 1),
           char(10), ' '), char(13), ' ')), 1, 80)
         WHERE title IS NULL
           AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id = sessions.id AND m.role = 'user' AND m.text <> '')`,
      )
      .run()
    return Number(r.changes)
  }

  private backfillTitlesSealed(): number {
    const untitled = this.db.prepare('SELECT id FROM sessions WHERE title IS NULL').all() as Array<{ id: string }>
    let n = 0
    for (const { id } of untitled) {
      const rows = this.db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY seq").all(id) as Array<{ content: string }>
      const text = rows.map((r) => this.rowText(r.content)).find((t) => t.trim())
      if (!text) continue
      this.db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(this.seal(text.replace(/[\r\n]/g, ' ').trim().slice(0, 80)), id)
      n++
    }
    return n
  }

  close() {
    this.db.close()
  }
}

/** Checkpoints in the sessions database; blobs are shared (deduplicated) and pruned when unreferenced. */
class SqliteCheckpointStore implements CheckpointStore {
  private q: Record<string, StatementSync>
  constructor(
    db: DatabaseSync,
    private tx: <T>(fn: () => T) => T,
    private cipher?: FieldCipher,
  ) {
    const p = (sql: string) => db.prepare(sql)
    this.q = {
      putBlob: p('INSERT OR IGNORE INTO blobs (hash, size, data) VALUES (?, ?, ?)'),
      getBlob: p('SELECT data FROM blobs WHERE hash = ?'),
      list: p('SELECT data FROM checkpoints WHERE session_id = ? ORDER BY msg_index'),
      refsOf: p('SELECT hash FROM checkpoint_blobs WHERE session_id = ? AND msg_index = ?'),
      save: p('INSERT OR REPLACE INTO checkpoints (session_id, msg_index, data, created_at) VALUES (?, ?, ?, ?)'),
      clearRefs: p('DELETE FROM checkpoint_blobs WHERE session_id = ? AND msg_index = ?'),
      ref: p('INSERT OR IGNORE INTO checkpoint_blobs (session_id, msg_index, hash) VALUES (?, ?, ?)'),
      pruneHash: p('DELETE FROM blobs WHERE hash = ? AND NOT EXISTS (SELECT 1 FROM checkpoint_blobs WHERE hash = ?)'),
      dropFrom: p('DELETE FROM checkpoints WHERE session_id = ? AND msg_index >= ? AND (msg_index >= 0 OR ? < 0)'),
      remove: p('DELETE FROM checkpoints WHERE session_id = ? AND msg_index = ?'),
      prune: p('DELETE FROM blobs WHERE hash NOT IN (SELECT hash FROM checkpoint_blobs)'),
      // snapshot storage (distinct blobs per chat; all blobs) and the chats that have records
      chatBytes: p('SELECT r.session_id AS id, SUM(b.size) AS n FROM (SELECT DISTINCT session_id, hash FROM checkpoint_blobs) r JOIN blobs b ON b.hash = r.hash GROUP BY r.session_id'),
      allBytes: p('SELECT COALESCE(SUM(size), 0) AS n, COUNT(*) AS c FROM blobs'),
      cpSessions: p('SELECT DISTINCT session_id AS id FROM checkpoints'),
    }
  }
  putBlob(data: Buffer) {
    const h = blobHash(data)
    this.q.putBlob.run(h, data.length, this.cipher ? this.cipher.sealBuffer(data) : data)
    return h
  }
  getBlob(hash: string) {
    const r = this.q.getBlob.get(hash) as { data: Uint8Array } | undefined
    return r ? (this.cipher ? this.cipher.openBuffer(Buffer.from(r.data)) : Buffer.from(r.data)) : undefined
  }
  list(sessionId: string): Checkpoint[] {
    return (this.q.list.all(sessionId) as Array<{ data: string }>).map((r) => JSON.parse(this.cipher ? this.cipher.open(r.data) : r.data))
  }
  save(sessionId: string, cp: Checkpoint) {
    this.tx(() => {
      const oldHashes = (this.q.refsOf.all(sessionId, cp.index) as Array<{ hash: string }>).map((r) => r.hash)
      this.q.save.run(sessionId, cp.index, this.cipher ? this.cipher.seal(JSON.stringify(cp)) : JSON.stringify(cp), cp.createdAt)
      this.q.clearRefs.run(sessionId, cp.index)
      const newHashes = new Set<string>()
      // the step records point at the in-between states too
      // and a restore point's saved step records too
      for (const c of [cp, ...(cp.restore?.records ?? [])])
        for (const f of [...Object.values(c.files), ...(c.steps ?? []).flatMap((st) => Object.values(st.files))])
          for (const h of [f.before, f.after])
            if (h) {
              newHashes.add(h)
              this.q.ref.run(sessionId, cp.index, h)
            }
      for (const h of oldHashes) if (!newHashes.has(h)) this.q.pruneHash.run(h, h)
    })
  }
  dropFrom(sessionId: string, index: number) {
    const n = Number(this.q.dropFrom.run(sessionId, index, index).changes)
    if (n) this.prune()
    return n
  }
  remove(sessionId: string, index: number) {
    if (Number(this.q.remove.run(sessionId, index).changes)) this.prune()
  }
  /** exact snapshot storage */
  snapshotUsage() {
    const all = this.q.allBytes.get() as { n: number; c: number }
    const chats: Record<string, number> = {}
    for (const r of this.q.chatBytes.all() as Array<{ id: string; n: number }>) chats[r.id] = Number(r.n)
    return { totalBytes: Number(all.n), blobs: Number(all.c), chats }
  }
  checkpointSessions() {
    return (this.q.cpSessions.all() as Array<{ id: string }>).map((r) => r.id)
  }
  /** delete blobs no checkpoint points at */
  prune() {
    return Number(this.q.prune.run().changes)
  }
}

export const defaultSessionsDb = (home = os.homedir()) => path.join(home, '.ode', 'sessions.db')
export const legacySessionsDir = (home = os.homedir()) => path.join(home, '.ode', 'sessions')

/** Open ~/.ode/sessions.db, importing any JSONL sessions from ~/.ode/sessions that are not in it yet. */
export function openSessionStore(o: { home?: string; file?: string; legacyDir?: string } = {}): { store: SqliteSessionStore; migration: ReturnType<SqliteSessionStore['importJsonl']>; setAside?: SessionsDbSetAside } {
  const file = o.file ?? defaultSessionsDb(o.home)
  const open = () => {
    const store = new SqliteSessionStore(file)
    try {
      const migration = store.importJsonl(o.legacyDir ?? legacySessionsDir(o.home))
      store.backfillTitles()
      return { store, migration }
    } catch (e) {
      store.close()
      throw e
    }
  }
  // not a SQLite file at all: set it aside before SQLite opens it (closing would drop its -wal)
  if (file !== ':memory:' && !sqliteHeader(file)) {
    const setAside = setAsideUnreadableDb(file, new Error('file is not a database'))
    return { ...open(), setAside }
  }
  try {
    return open()
  } catch (e) {
    if (file === ':memory:' || !unreadableDb(e)) throw e
    // the chat history file can't be read at all: keep it (renamed, never deleted) and start with an empty one,
    // so the app opens instead of failing every start
    const setAside = setAsideUnreadableDb(file, e)
    return { ...open(), setAside }
  }
}

/** sessions.db was not a usable SQLite file and was renamed to `movedTo` (with its -wal / -shm) */
export type SessionsDbSetAside = { movedTo: string; reason: string }
/** GET /api/config: sessions.db could not be read at start, was kept under a new name and an empty one opened */
export type SessionsDbStartNote = { sessionsSetAside?: SessionsDbSetAside }

/** SQLite's "this file is not a database / is damaged" (overwritten, cut off by a disk error, a sync tool's half copy) */
export function unreadableDb(e: unknown): boolean {
  const m = e instanceof Error ? `${e.message} ${(e as { code?: unknown }).code ?? ''}` : String(e)
  return /file is not a database|database disk image is malformed|SQLITE_NOTADB|SQLITE_CORRUPT/i.test(m)
}

/** true when the file is missing, empty (SQLite makes a new one) or starts like a SQLite database */
function sqliteHeader(file: string): boolean {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch {
    return true // missing or not openable: SQLite reports it as before
  }
  try {
    const b = Buffer.alloc(16)
    const n = fs.readSync(fd, b, 0, 16, 0)
    return n === 0 || (n === 16 && b.equals(SQLITE_MAGIC))
  } finally {
    fs.closeSync(fd)
  }
}
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1')

function setAsideUnreadableDb(file: string, e: unknown, now = new Date()): SessionsDbSetAside {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  let movedTo = `${file}.unreadable-${stamp}`
  for (let n = 2; fs.existsSync(movedTo); n++) movedTo = `${file}.unreadable-${stamp}-${n}`
  fs.renameSync(file, movedTo)
  for (const ext of ['-wal', '-shm']) if (fs.existsSync(file + ext)) fs.renameSync(file + ext, movedTo + ext)
  return { movedTo, reason: e instanceof Error ? e.message : String(e) }
}
