// The desktop key file (connection-keys.json in the app's data folder) holds every saved API key, connector secret and
// chat-channel secret, encrypted with the OS keychain. A file with text in it but no readable `keys` (a disk error, a
// sync tool's half copy, a hand edit) was read as "no keys", and saving the next key wrote the file from that, so every
// other key was gone for good. Now such a file is kept as <file>.unreadable-<time> and the Connections page says so.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createKeyVault, type Cipher } from '../src/main/key-vault'

const cipher: Cipher = {
  available: () => true,
  strength: () => 'keychain',
  encrypt: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
}
const at = () => new Date('2026-11-12T12:30:00.000Z')
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vault-kept-'))
const kept = (d: string) => fs.readdirSync(d).filter((f) => f.startsWith('keys.json.unreadable-')).sort()

describe('damaged key file is kept, not written over', () => {
  it('a half-written file is kept when the vault opens; saving a key does not replace it; good or empty files are left alone', () => {
    const d = dir()
    const f = path.join(d, 'keys.json')
    const broken = '{"version":1,"keys":{"c_0123ab":"KTEuNy4p","cx_github":"Pz8'
    fs.writeFileSync(f, broken)
    const v = createKeyVault(f, cipher, at)
    expect(v.status().setAside).toBe('keys.json.unreadable-20261112-123000')
    expect(v.ids()).toEqual([])
    v.set('c_0123ab', 'sk-test-new')
    expect(fs.readFileSync(path.join(d, kept(d)[0]!), 'utf8')).toBe(broken)
    expect(v.all()).toEqual({ c_0123ab: 'sk-test-new' })
    expect(kept(d)).toHaveLength(1)
    // the good file written now is not set aside again; an empty or missing file is left alone
    expect(createKeyVault(f, cipher, at).status()).toEqual({ available: true, strength: 'keychain' })
    const e = path.join(dir(), 'keys.json')
    expect(createKeyVault(e, cipher, at).status().setAside).toBeUndefined()
    fs.writeFileSync(e, '')
    expect(createKeyVault(e, cipher, at).status().setAside).toBeUndefined()
    expect(kept(d)).toHaveLength(1)
  })

  it('a file that turns bad after the vault opened is kept before the next write, next to one kept earlier', () => {
    const d = dir()
    const f = path.join(d, 'keys.json')
    fs.writeFileSync(f, '[]') // parses, but holds no keys object: also not something to write over
    const v = createKeyVault(f, cipher, at)
    expect(kept(d)).toEqual(['keys.json.unreadable-20261112-123000'])
    v.set('c_0123ab', 'sk-test-a')
    fs.writeFileSync(f, '\u0000\u0000\u0000garbage')
    v.clear('c_0123ab') // nothing to clear in a file with no keys: no write
    expect(kept(d)).toHaveLength(1)
    v.set('cx_github', 'ghp-test')
    expect(kept(d)).toEqual(['keys.json.unreadable-20261112-123000', 'keys.json.unreadable-20261112-123000-2'])
    expect(fs.readFileSync(path.join(d, 'keys.json.unreadable-20261112-123000'), 'utf8')).toBe('[]')
    expect(v.status().setAside).toBe('keys.json.unreadable-20261112-123000-2')
  })

  it('the Connections page line names only the kept file', async () => {
    const { keyFileSetAsideNote } = await import('../src/renderer/src/lib/connections')
    expect(keyFileSetAsideNote(undefined)).toBeUndefined()
    expect(keyFileSetAsideNote({})).toBeUndefined()
    expect(keyFileSetAsideNote({ setAside: 'connection-keys.json.unreadable-20261112-123000' })).toBe('The saved keys file could not be read. It was kept as connection-keys.json.unreadable-20261112-123000 in the app’s data folder; enter your keys again.')
  })
})
