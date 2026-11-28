import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { blobHash, decodeForEdit, editFileWithPoint, EDIT_LIMITS, encodeForSave, listRestorePoints, MemorySessionStore, openForEdit, saveEdit, undoRewind } from '../src'

// FE-a: the editable file panel — every check on the server side; never writes over a version you have not seen
let dir: string
let outside: string
const f = (n: string) => path.join(dir, n)
const w = (n: string, t: string | Buffer) => (fs.mkdirSync(path.dirname(f(n)), { recursive: true }), fs.writeFileSync(f(n), t))
const read = (n: string) => fs.readFileSync(f(n), 'utf8')
const hashOf = (n: string) => blobHash(fs.readFileSync(f(n)))
const posix = process.platform !== 'win32'

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fe-a-'))
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'fe-a-out-'))
  w('src/a.ts', 'export const a = 1\nexport const b = 2\n')
  w('win.txt', 'one\r\ntwo\r\n')
  w('bom.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('héllo\n')]))
  w('.env', 'TOKEN=nope\n')
  w('keys/server.pem', 'x')
  w('id_ed25519', 'x')
  w('.git/config', '[core]\n')
  w('img.bin', Buffer.from([0x89, 0x50, 0, 1, 2]))
  w('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9])) // "café" in Latin-1: not UTF-8
  w('big.txt', 'x'.repeat(EDIT_LIMITS.maxBytes + 1))
  w('private/notes.md', 'hidden\n')
  w('locked/conf.ts', 'x\n')
  fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside\n')
})

describe('FE-a openForEdit', () => {
  it('gives the text with \\n line ends, the version hash, line ending style and BOM', () => {
    expect(openForEdit(dir, 'src/a.ts')).toMatchObject({ ok: true, rel: 'src/a.ts', text: 'export const a = 1\nexport const b = 2\n', eol: 'lf', bom: false, hash: hashOf('src/a.ts') })
    expect(openForEdit(dir, 'win.txt')).toMatchObject({ ok: true, text: 'one\ntwo\n', eol: 'crlf' })
    expect(openForEdit(dir, 'bom.txt')).toMatchObject({ ok: true, text: 'héllo\n', bom: true })
    expect(openForEdit(dir, f('src/a.ts'))).toMatchObject({ ok: true, rel: 'src/a.ts' })
  })

  it('refuses secrets, .git, binary, non-UTF-8, too large, deny rules, folders and missing files — each with its reason', () => {
    const rules = { deny: ['Read(private/**)', 'Edit(locked/**)'] }
    const code = (p: string) => {
      const r = openForEdit(dir, p, { rules })
      return r.ok ? 'ok' : r.code
    }
    expect(code('.env')).toBe('secret')
    expect(code('keys/server.pem')).toBe('secret')
    expect(code('id_ed25519')).toBe('secret')
    expect(code('.git/config')).toBe('vcs')
    expect(code('img.bin')).toBe('binary')
    expect(code('latin1.txt')).toBe('encoding')
    expect(code('big.txt')).toBe('too-large')
    expect(code('private/notes.md')).toBe('denied')
    expect(code('locked/conf.ts')).toBe('edit-denied')
    expect(code('src')).toBe('not-a-file')
    expect(code('nope.ts')).toBe('missing')
    const r = openForEdit(dir, 'big.txt')
    expect(r.ok === false && r.message).toMatch(/Too large to edit here/)
  })

  it('refuses paths outside the folder: .., absolute, and symlink escapes (file and folder)', () => {
    expect(openForEdit(dir, '../x.txt')).toMatchObject({ ok: false, code: 'outside' })
    expect(openForEdit(dir, 'src/../../x.txt')).toMatchObject({ ok: false, code: 'outside' })
    expect(openForEdit(dir, path.join(outside, 'outside.txt'))).toMatchObject({ ok: false, code: 'outside' })
    if (!posix) return
    fs.symlinkSync(path.join(outside, 'outside.txt'), f('link.txt'))
    fs.symlinkSync(outside, f('linkdir'))
    expect(openForEdit(dir, 'link.txt')).toMatchObject({ ok: false, code: 'outside' })
    expect(openForEdit(dir, 'linkdir/outside.txt')).toMatchObject({ ok: false, code: 'outside' })
    // and a save through them writes nothing
    expect(saveEdit(dir, 'link.txt', { text: 'pwned', baseHash: '0'.repeat(64) })).toMatchObject({ ok: false, code: 'outside' })
    expect(fs.readFileSync(path.join(outside, 'outside.txt'), 'utf8')).toBe('outside\n')
    // a link to a secret inside the folder is still a secret
    fs.symlinkSync(f('.env'), f('settings.txt'))
    expect(openForEdit(dir, 'settings.txt')).toMatchObject({ ok: false, code: 'secret' })
  })
})

describe('FE-a saveEdit', () => {
  it('writes the edit, keeping CRLF and the BOM, and leaves no temp file', () => {
    const a = openForEdit(dir, 'win.txt')
    if (!a.ok) throw new Error('open')
    const r = saveEdit(dir, 'win.txt', { text: 'one\ntwo\nthree\n', baseHash: a.hash })
    expect(r).toMatchObject({ ok: true, unchanged: false })
    expect(fs.readFileSync(f('win.txt'), 'utf8')).toBe('one\r\ntwo\r\nthree\r\n')
    const b = openForEdit(dir, 'bom.txt')
    if (!b.ok) throw new Error('open')
    saveEdit(dir, 'bom.txt', { text: 'hé\n', baseHash: b.hash })
    expect([...fs.readFileSync(f('bom.txt')).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(fs.readdirSync(dir).filter((n) => n.includes('hi-edit'))).toEqual([])
  })

  it('never writes over a newer version on disk: conflict with what is there; overwrite needs that exact version', () => {
    const a = openForEdit(dir, 'src/a.ts')
    if (!a.ok) throw new Error('open')
    w('src/a.ts', 'export const a = 42 // the agent\n')
    const r = saveEdit(dir, 'src/a.ts', { text: 'mine\n', baseHash: a.hash })
    expect(r).toMatchObject({ ok: false, code: 'conflict', current: { text: 'export const a = 42 // the agent\n' } })
    expect(read('src/a.ts')).toBe('export const a = 42 // the agent\n')
    // overwrite naming the version you compared against works …
    const seen = r.ok === false && r.code === 'conflict' ? r.current.hash : ''
    w('src/a.ts', 'changed yet again\n')
    // … but not when it moved on again in the meantime
    expect(saveEdit(dir, 'src/a.ts', { text: 'mine\n', baseHash: a.hash, overwrite: seen })).toMatchObject({ ok: false, code: 'conflict' })
    expect(read('src/a.ts')).toBe('changed yet again\n')
    const again = hashOf('src/a.ts')
    expect(saveEdit(dir, 'src/a.ts', { text: 'mine\n', baseHash: a.hash, overwrite: again })).toMatchObject({ ok: true })
    expect(read('src/a.ts')).toBe('mine\n')
  })

  it('reports an unchanged save, refuses NUL text and text grown past the limit', () => {
    const a = openForEdit(dir, 'src/a.ts')
    if (!a.ok) throw new Error('open')
    expect(saveEdit(dir, 'src/a.ts', { text: a.text, baseHash: a.hash })).toMatchObject({ ok: true, unchanged: true })
    expect(saveEdit(dir, 'src/a.ts', { text: 'a\0b', baseHash: a.hash })).toMatchObject({ ok: false, code: 'binary' })
    expect(saveEdit(dir, 'src/a.ts', { text: 'y'.repeat(EDIT_LIMITS.maxBytes + 5), baseHash: a.hash })).toMatchObject({ ok: false, code: 'too-large' })
    expect(read('src/a.ts')).toBe('export const a = 1\nexport const b = 2\n')
  })

  it.runIf(posix)('keeps the file mode, writes the target of an inside link, and does not write through a hard link', () => {
    fs.chmodSync(f('src/a.ts'), 0o755)
    const a = openForEdit(dir, 'src/a.ts')
    if (!a.ok) throw new Error('open')
    saveEdit(dir, 'src/a.ts', { text: 'x\n', baseHash: a.hash })
    expect(fs.statSync(f('src/a.ts')).mode & 0o777).toBe(0o755)
    fs.symlinkSync(f('src/a.ts'), f('alias.ts'))
    const b = openForEdit(dir, 'alias.ts')
    if (!b.ok) throw new Error('open')
    saveEdit(dir, 'alias.ts', { text: 'through the link\n', baseHash: b.hash })
    expect(fs.lstatSync(f('alias.ts')).isSymbolicLink()).toBe(true)
    expect(read('src/a.ts')).toBe('through the link\n')
    fs.linkSync(path.join(outside, 'outside.txt'), f('hard.txt'))
    const c = openForEdit(dir, 'hard.txt')
    if (!c.ok) throw new Error('open')
    saveEdit(dir, 'hard.txt', { text: 'edited\n', baseHash: c.hash })
    expect(read('hard.txt')).toBe('edited\n')
    expect(fs.readFileSync(path.join(outside, 'outside.txt'), 'utf8')).toBe('outside\n')
  })

  it('decode / encode round-trip mixed line ends with the more common one', () => {
    const bytes = Buffer.from('a\r\nb\r\nc\n')
    const d = decodeForEdit(bytes)!
    expect(d).toMatchObject({ text: 'a\nb\nc\n', eol: 'mixed' })
    expect(encodeForSave(d.text, d, true).toString()).toBe('a\r\nb\r\nc\r\n')
    expect(decodeForEdit(Buffer.from([0xff, 0xfe]))).toBeUndefined()
  })
})

describe('FE-a editFileWithPoint: every save is a 时光倒流 restore point', () => {
  const chat = () => {
    const store = new MemorySessionStore()
    store.create({ id: 's1', cwd: dir, model: 'mock', createdAt: new Date().toISOString() })
    return store
  }

  it('saves, leaves an "edit" point, tells the agent, and one undo puts the file back (then redo)', () => {
    const store = chat()
    const a = openForEdit(dir, 'src/a.ts')
    if (!a.ok) throw new Error('open')
    const r = editFileWithPoint({ store, sessionId: 's1', cwd: dir, file: 'src/a.ts', text: 'export const a = 2\n', baseHash: a.hash })
    expect(r).toMatchObject({ ok: true, unchanged: false })
    const id = r.ok ? r.restorePoint! : 0
    expect(listRestorePoints(store.checkpoints!, 's1')).toMatchObject([{ id, kind: 'edit', prompt: 'src/a.ts', conversation: false }])
    expect(store.get('s1')!.meta.rewindNote).toMatch(/edited src\/a\.ts by hand/)
    const u = undoRewind({ store, checkpoints: store.checkpoints!, sessionId: 's1', id })
    expect(u).toMatchObject({ kind: 'edit', restored: [fs.realpathSync(f('src/a.ts'))], kept: [] })
    expect(read('src/a.ts')).toBe('export const a = 1\nexport const b = 2\n')
    expect(store.get('s1')!.meta.rewindNote).toMatch(/undid a hand edit/)
    undoRewind({ store, checkpoints: store.checkpoints!, sessionId: 's1', id: u.redo! })
    expect(read('src/a.ts')).toBe('export const a = 2\n')
  })

  it('undo keeps a file changed again after the save (nothing is thrown away)', () => {
    const store = chat()
    const a = openForEdit(dir, 'src/a.ts')
    if (!a.ok) throw new Error('open')
    const r = editFileWithPoint({ store, sessionId: 's1', cwd: dir, file: 'src/a.ts', text: 'mine\n', baseHash: a.hash })
    w('src/a.ts', 'the agent after me\n')
    const u = undoRewind({ store, checkpoints: store.checkpoints!, sessionId: 's1', id: r.ok ? r.restorePoint : undefined })
    expect(u.kept).toHaveLength(1)
    expect(read('src/a.ts')).toBe('the agent after me\n')
  })

  it('a conflict, a refusal or an unchanged save leaves no point; another folder or chat is refused', () => {
    const store = chat()
    const a = openForEdit(dir, 'src/a.ts')
    if (!a.ok) throw new Error('open')
    expect(editFileWithPoint({ store, sessionId: 's1', cwd: dir, file: 'src/a.ts', text: a.text, baseHash: a.hash })).toMatchObject({ ok: true, unchanged: true })
    expect(editFileWithPoint({ store, sessionId: 's1', cwd: dir, file: '.env', text: 'x', baseHash: a.hash })).toMatchObject({ ok: false, code: 'secret' })
    w('src/a.ts', 'newer\n')
    expect(editFileWithPoint({ store, sessionId: 's1', cwd: dir, file: 'src/a.ts', text: 'x', baseHash: a.hash })).toMatchObject({ ok: false, code: 'conflict' })
    expect(listRestorePoints(store.checkpoints!, 's1')).toEqual([])
    expect(editFileWithPoint({ store, sessionId: 's1', cwd: outside, file: 'outside.txt', text: 'x', baseHash: a.hash })).toMatchObject({ ok: false, code: 'outside' })
    expect(editFileWithPoint({ store, sessionId: 'nope', cwd: dir, file: 'src/a.ts', text: 'x', baseHash: a.hash })).toMatchObject({ ok: false, code: 'no-chat' })
    expect(fs.readFileSync(path.join(outside, 'outside.txt'), 'utf8')).toBe('outside\n')
  })
})
