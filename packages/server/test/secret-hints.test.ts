// INV-7i: the keys only the vault knows reach the desktop as salted hashes (never the value) and are masked on screen;
// a numbered Read line of `.env` is masked.
import { afterEach, describe, expect, it } from 'vitest'
import { registerSecret, redactDisplay, redactKeyFormats, unregisterSecret } from '@ode/core'
import { hintHash, secretHints } from '../src/secret-hints'
import { doneSummary } from '../src/waiting-text'

const VAULT = ['q9Zt4Lm2', 'Vx8Rw1Np7Kd3'].join('') // no secret-looking name, flag or format
const FAKE = ['tk', 'live', 'Q7w9E2r4T6y8U0i1O3p5'].join('_')
const pieces = (t: string) => Array.from({ length: t.length - 9 }, (_, i) => t.slice(i, i + 10))
const leaks = (v: unknown, t = FAKE) => pieces(t).filter((p) => (typeof v === 'string' ? v : JSON.stringify(v)).includes(p))
afterEach(() => unregisterSecret(VAULT))

describe('INV-7i: secret hints, Read lines', () => {
  it('hints carry a salted hash and the length of a registered key, never the value; a new salt changes the hash', () => {
    registerSecret(VAULT)
    const h = secretHints('salt-a')
    expect(leaks(h, VAULT)).toEqual([])
    expect(h.lengths).toContain(VAULT.length)
    expect(h.hashes).toContain(hintHash('salt-a', VAULT))
    expect(secretHints('salt-b').hashes).not.toContain(hintHash('salt-a', VAULT))
  })

  it('a Read of .env: numbered lines keep their number, the value is masked', () => {
    const out = `     1\tDEPLOY_TOKEN=${FAKE}\n     2\tPORT=3000\n     3\t# 说明`
    const r = redactDisplay(out).text
    expect(leaks(r)).toEqual([])
    expect(r).toBe('     1\tDEPLOY_TOKEN=[REDACTED]\n     2\tPORT=3000\n     3\t# 说明')
  })

  it('key formats only: a GitHub token goes, ordinary code that names a token stays', () => {
    const gh = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
    expect(leaks(redactKeyFormats(`用这个：${gh}`), gh)).toEqual([])
    const code = 'const token = getToken()\nconst cfg = { password: req.body.password, apiKey: process.env.API_KEY }'
    expect(redactKeyFormats(code)).toBe(code)
  })

  it('the finished-turn line (bell, notification) masks a key before markdown is stripped', () => {
    const gh = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
    registerSecret(VAULT)
    const s = doneSummary(`**好了**，令牌 ${gh}，口令 ${VAULT}。\n\n\`\`\`ts\nconst token = getToken()\n\`\`\``)
    expect(leaks(s, gh.replace('_', ''))).toEqual([])
    expect(leaks(s, VAULT)).toEqual([])
    expect(s).toContain('const token = getToken()')
  })

})
