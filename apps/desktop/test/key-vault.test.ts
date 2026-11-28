import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createKeyVault, type Cipher } from '../src/main/key-vault'

// reversible stand-in for safeStorage (xor), so the file content differs from the key
const cipher = (on = true): Cipher => ({
  available: () => on,
  strength: () => 'keychain',
  encrypt: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
})
const FAKE = 'sk-test-2222222222qrst'

describe('BL-050a key vault', () => {
  it('stores encrypted, returns keys only via all(), clears', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-')), 'keys.json')
    const v = createKeyVault(f, cipher())
    v.set('c_0123ab', FAKE)
    expect(fs.readFileSync(f, 'utf8')).not.toContain(FAKE)
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o600)
    expect(v.ids()).toEqual(['c_0123ab'])
    expect(v.all()).toEqual({ c_0123ab: FAKE })
    expect(() => v.set('../x', FAKE)).toThrow(/invalid connection id/)
    expect(() => v.set('c_0123ab', 'has space')).toThrow(/API key/)
    // keyed MCP presets share the vault
    v.set('cx_slack_bot', 'xoxb-test-token-value')
    expect(v.all()).toMatchObject({ cx_slack_bot: 'xoxb-test-token-value' })
    expect(() => v.set('cx_email', 'x')).toThrow(/invalid connection id/)
    v.clear('cx_slack_bot')
    v.clear('c_0123ab')
    v.clear('c_0123ab')
    expect(v.all()).toEqual({})
  })
  it('refuses to store without a keychain and skips keys it cannot decrypt', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-')), 'keys.json')
    expect(() => createKeyVault(f, cipher(false)).set('c_0123ab', FAKE)).toThrow(/keychain is not available/)
    fs.writeFileSync(f, JSON.stringify({ version: 1, keys: { c_0123ab: 'garbage' } }))
    const bad: Cipher = { ...cipher(), decrypt: () => { throw new Error('nope') } }
    expect(createKeyVault(f, bad).all()).toEqual({})
  })
})
