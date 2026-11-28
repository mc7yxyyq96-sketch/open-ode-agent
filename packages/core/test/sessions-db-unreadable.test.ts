// A sessions.db that is not a usable SQLite file (overwritten, cut off by a disk error, a sync tool's half copy) used to
// stop every start: openSessionStore threw "file is not a database", so the desktop app's server exited and the CLI
// crashed with a stack. Now the file is kept under a new name (never deleted) and an empty history is started.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openSessionStore, unreadableDb } from '../src/session/sqlite'

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-db-unreadable-'))
const meta = (id: string) => ({ id, cwd: '/tmp', model: 'mock/x', createdAt: new Date().toISOString() })

describe('a sessions.db that SQLite cannot read', () => {
  it('is kept under a new name and an empty store opens', () => {
    const h = home()
    const file = path.join(h, '.ode', 'sessions.db')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const junk = Buffer.alloc(8192, 7)
    fs.writeFileSync(file, junk)
    fs.writeFileSync(`${file}-wal`, 'wal bytes')
    const o = openSessionStore({ home: h })
    expect(o.setAside?.movedTo).toMatch(/sessions\.db\.unreadable-\d{8}-\d{6}$/)
    expect(o.setAside?.reason).toMatch(/not a database/)
    expect(fs.readFileSync(o.setAside!.movedTo)).toEqual(junk)
    expect(fs.readFileSync(`${o.setAside!.movedTo}-wal`, 'utf8')).toBe('wal bytes')
    expect(o.store.list()).toEqual([])
    o.store.create(meta('s1'))
    o.store.close()
    const again = openSessionStore({ home: h })
    expect(again.setAside).toBeUndefined()
    expect(again.store.list().map((s) => s.id)).toEqual(['s1'])
    again.store.close()
  })

  it('a second bad file the same second does not overwrite the first one kept', () => {
    const h = home()
    const file = path.join(h, '.ode', 'sessions.db')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'first junk that is long enough to not be a database header'.repeat(100))
    const a = openSessionStore({ home: h })
    a.store.close()
    fs.writeFileSync(file, 'second junk'.repeat(500))
    const b = openSessionStore({ home: h })
    b.store.close()
    expect(b.setAside?.movedTo).not.toBe(a.setAside?.movedTo)
    expect(fs.readFileSync(a.setAside!.movedTo, 'utf8')).toMatch(/^first junk/)
    expect(fs.readFileSync(b.setAside!.movedTo, 'utf8')).toMatch(/^second junk/)
  })

  it('a SQLite file whose table pages are damaged is also kept and replaced', () => {
    const h = home()
    const first = openSessionStore({ home: h })
    first.store.create(meta('old'))
    first.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    first.store.close()
    const file = path.join(h, '.ode', 'sessions.db')
    const bytes = fs.readFileSync(file)
    bytes.fill(0xff, 100, 4096) // the schema page after the 100-byte header
    fs.writeFileSync(file, bytes)
    const o = openSessionStore({ home: h })
    expect(o.setAside?.reason).toMatch(/malformed|not a database/)
    expect(fs.readFileSync(o.setAside!.movedTo)).toEqual(bytes)
    expect(o.store.list()).toEqual([])
    o.store.close()
  })

  it('a good file is left alone, and other open errors still surface', () => {
    const h = home()
    const ok = openSessionStore({ home: h })
    ok.store.create(meta('keep'))
    ok.store.close()
    const re = openSessionStore({ home: h })
    expect(re.setAside).toBeUndefined()
    expect(re.store.list().map((s) => s.id)).toEqual(['keep'])
    re.store.close()
    expect(fs.readdirSync(path.join(h, '.ode')).some((f) => f.includes('unreadable'))).toBe(false)
    expect(unreadableDb(new Error('unable to open database file'))).toBe(false)
    expect(unreadableDb(new Error('database disk image is malformed'))).toBe(true)
  })
})
