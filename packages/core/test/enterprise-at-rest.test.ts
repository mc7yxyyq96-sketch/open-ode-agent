import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addMemory, appendPermissionAudit, loadMemoryFile, memoryFile, readPermissionAudit, saveProfile, readProfile, SqliteSessionStore } from '../src'
import { DataKeyUnavailableError, FieldCipher, loadOrCreateDataKey, readSealedJson, sealText, setDataCipher, type KeyWrapper } from '../src/enterprise'

const SECRET_TEXT = 'Quarterly numbers for client Zephyr Ltd'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-at-rest-'))
})
afterEach(() => {
  setDataCipher(undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})

const rawDb = (file: string) => Buffer.concat(['', '-wal'].filter((x) => fs.existsSync(file + x)).map((x) => fs.readFileSync(file + x))).toString('latin1')

describe('FieldCipher', () => {
  it('round-trips text and buffers with a fresh IV each time; plain text passes through', () => {
    const c = new FieldCipher(crypto.randomBytes(32))
    const a = c.seal('hello 你好')
    expect(a.startsWith('enc1:')).toBe(true)
    expect(c.seal('hello 你好')).not.toBe(a)
    expect(c.open(a)).toBe('hello 你好')
    expect(c.open('legacy plain')).toBe('legacy plain')
    const b = c.sealBuffer(Buffer.from('file body'))
    expect(b.includes(Buffer.from('file body'))).toBe(false)
    expect(c.openBuffer(b).toString()).toBe('file body')
  })

  it('rejects tampering and the wrong key', () => {
    const c = new FieldCipher(crypto.randomBytes(32))
    const s = c.seal('payload')
    const raw = Buffer.from(s.slice(5), 'base64')
    raw[raw.length - 1]! ^= 1
    expect(() => c.open(`enc1:${raw.toString('base64')}`)).toThrow()
    expect(() => new FieldCipher(crypto.randomBytes(32)).open(s)).toThrow()
    expect(() => new FieldCipher(Buffer.alloc(16))).toThrow(/32 bytes/)
  })
})

describe('data key', () => {
  const xorWrapper: KeyWrapper = { name: 'test-wrapper', encrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)), decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)) }

  it('creates a 0600 key file once and reuses it', () => {
    const a = loadOrCreateDataKey({ dir, env: {} })
    const b = loadOrCreateDataKey({ dir, env: {} })
    expect(a.key.equals(b.key)).toBe(true)
    expect(a.status.source).toBe('file-plain')
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'data.key')).mode & 0o777).toBe(0o600)
  })

  it('wraps the key with the OS keychain when one is given, and upgrades a plain key file', () => {
    const plain = loadOrCreateDataKey({ dir, env: {} })
    const wrapped = loadOrCreateDataKey({ dir, env: {}, wrapper: xorWrapper })
    expect(wrapped.key.equals(plain.key)).toBe(true)
    const rec = JSON.parse(fs.readFileSync(path.join(dir, 'data.key'), 'utf8'))
    expect(rec.key).toBeUndefined()
    expect(rec.wrappedBy).toBe('test-wrapper')
    expect(() => loadOrCreateDataKey({ dir, env: {} })).toThrow(DataKeyUnavailableError)
    expect(loadOrCreateDataKey({ dir, env: {}, wrapper: xorWrapper }).key.equals(plain.key)).toBe(true)
  })

  it('ODE_DATA_KEY wins (hex or base64) and is validated', () => {
    const k = crypto.randomBytes(32)
    expect(loadOrCreateDataKey({ dir, env: { ODE_DATA_KEY: k.toString('hex') } }).key.equals(k)).toBe(true)
    expect(loadOrCreateDataKey({ dir, env: { ODE_DATA_KEY: k.toString('base64') } }).status.source).toBe('env')
    expect(() => loadOrCreateDataKey({ dir, env: { ODE_DATA_KEY: 'short' } })).toThrow(/32 bytes/)
    expect(fs.existsSync(path.join(dir, 'data.key'))).toBe(false)
  })
})

describe('encrypted session store', () => {
  it('keeps message content, titles and extras sealed on disk, and still lists, reads and searches', () => {
    const file = path.join(dir, 'sessions.db')
    const cipher = new FieldCipher(crypto.randomBytes(32))
    const s = new SqliteSessionStore(file, { cipher })
    s.create({ id: 's1', cwd: '/w', model: 'm', createdAt: new Date().toISOString(), thinking: 'high' })
    s.append('s1', { role: 'user', content: SECRET_TEXT }, { role: 'assistant', content: [{ type: 'text', text: 'Revenue grew in Zephyr region' }] })
    s.backfillTitles()
    s.updateMeta('s1', { pinned: true } as any)
    s.close()
    const raw = rawDb(file)
    expect(raw).not.toContain('Zephyr')
    expect(raw).not.toContain('Quarterly')
    expect(raw).not.toContain('"thinking"')

    const r = new SqliteSessionStore(file, { cipher })
    expect(r.get('s1')!.messages[0]).toEqual({ role: 'user', content: SECRET_TEXT })
    expect(r.list()[0]!.title).toBe(SECRET_TEXT)
    expect((r.list()[0] as any).thinking).toBe('high')
    const hits = r.search('zephyr')
    expect(hits.map((h) => h.id)).toEqual(['s1'])
    expect(r.searchSession('s1', 'revenue').length).toBe(1)
    expect(r.search('zephyr -revenue').length).toBe(1) // the user message alone still matches
    r.close()

    // without the key the store refuses to show sealed content instead of returning garbage
    const noKey = new SqliteSessionStore(file, { cipher: null })
    expect(() => noKey.get('s1')).toThrow(DataKeyUnavailableError)
    noKey.close()
  })

  it('reads chats written before encryption was turned on', () => {
    const file = path.join(dir, 'sessions.db')
    const plain = new SqliteSessionStore(file, { cipher: null })
    plain.create({ id: 'old', cwd: '/w', model: 'm', createdAt: new Date().toISOString(), title: 'old chat' })
    plain.append('old', { role: 'user', content: 'legacy text' })
    plain.close()
    const s = new SqliteSessionStore(file, { cipher: new FieldCipher(crypto.randomBytes(32)) })
    expect(s.get('old')!.messages).toEqual([{ role: 'user', content: 'legacy text' }])
    expect(s.list()[0]!.title).toBe('old chat')
    s.append('old', { role: 'user', content: 'new sealed text' })
    s.close()
    const db = new DatabaseSync(file)
    const rows = db.prepare('SELECT content FROM messages ORDER BY seq').all() as Array<{ content: string }>
    db.close()
    expect(rows[0]!.content).toContain('legacy text')
    expect(rows[1]!.content.startsWith('enc1:')).toBe(true)
  })

  it('seals checkpoint records and file snapshots', () => {
    const file = path.join(dir, 'sessions.db')
    const s = new SqliteSessionStore(file, { cipher: new FieldCipher(crypto.randomBytes(32)) })
    s.create({ id: 'c', cwd: '/w', model: 'm', createdAt: new Date().toISOString() })
    const h = s.checkpoints.putBlob(Buffer.from('const zephyrSecret = 42\n'))
    s.checkpoints.save('c', { index: 0, createdAt: new Date().toISOString(), files: { '/w/zephyr.ts': { before: null, after: h } } } as any)
    expect(s.checkpoints.getBlob(h)!.toString()).toBe('const zephyrSecret = 42\n')
    expect(s.checkpoints.list('c')[0]!.files['/w/zephyr.ts']).toEqual({ before: null, after: h })
    s.close()
    expect(rawDb(file)).not.toContain('zephyr')
  })
})

describe('memory, profile and audit files', () => {
  it('are sealed when a data cipher is active and read back', () => {
    setDataCipher(new FieldCipher(crypto.randomBytes(32)))
    addMemory(dir, { text: 'The user works with Zephyr Ltd on billing' })
    expect(fs.readFileSync(memoryFile(dir), 'utf8')).not.toContain('Zephyr')
    expect(loadMemoryFile(dir).memories.map((m) => m.text)).toContain('The user works with Zephyr Ltd on billing')

    saveProfile(dir, 'Prefers short answers. Team: Zephyr')
    expect(readProfile(dir).text.trim()).toBe('Prefers short answers. Team: Zephyr')

    const audit = path.join(dir, 'audit.jsonl')
    appendPermissionAudit({ file: audit }, { at: new Date().toISOString(), sessionId: 's', toolCallId: 't', tool: 'Bash', kind: 'exec', subject: 'cat zephyr.txt', outcome: 'allowed', reason: 'rule' } as any)
    expect(fs.readFileSync(audit, 'utf8')).not.toContain('zephyr')
    expect(readPermissionAudit(audit)[0]!.subject).toBe('cat zephyr.txt')
  })

  it('a sealed file is never set aside and overwritten when no key is loaded', () => {
    setDataCipher(new FieldCipher(crypto.randomBytes(32)))
    addMemory(dir, { text: 'kept memory' })
    const before = fs.readFileSync(memoryFile(dir), 'utf8')
    setDataCipher(undefined)
    expect(() => addMemory(dir, { text: 'another' })).toThrow(DataKeyUnavailableError)
    expect(fs.readFileSync(memoryFile(dir), 'utf8')).toBe(before)
  })

  it('readSealedJson / sealText are identity without a cipher', () => {
    const f = path.join(dir, 'x.json')
    fs.writeFileSync(f, sealText(JSON.stringify({ a: 1 })))
    expect(fs.readFileSync(f, 'utf8')).toBe('{"a":1}')
    expect(readSealedJson(f)).toEqual({ a: 1 })
  })
})
