// INV-7j: GET /api/secret-hints sends a hint (salted hash + length) only for a value of 16+ characters. A short one
// (a 6–8 digit code, a short password) gets nothing — no hash, no length — so it can't be found by trying them all
// offline with the salt; it stays masked by the key-format rules. A long one is still hinted and still masked.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, secretHints, HINT_MIN_LENGTH, type RunningServer } from '@ode/server'
import { registerSecret, unregisterSecret } from '@ode/core'
import { AgentClient } from '../src'

const SHORT = ['73915846', ['Pw7k', 'z9Qm2x'].join(''), ['Rt5vN8', 'qL2wZ6pXa'].join('')] // 8, 10, 15
const LONG = [['q9Zt4Lm2', 'Vx8Rw1Np'].join(''), ['q9Zt4Lm2', 'Vx8Rw1Np7Kd3'].join('')] // 16, 20
const hash = (salt: string, v: string) => createHash('sha256').update(salt + v).digest('hex')
let home = ''
const servers: RunningServer[] = []
afterEach(async () => {
  for (const v of [...SHORT, ...LONG]) unregisterSecret(v)
  for (const s of servers.splice(0)) await s.close()
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

describe('INV-7j: no hint for a short secret', () => {
  it('the rule: 16 characters and up', () => {
    expect(HINT_MIN_LENGTH).toBe(16)
    const h = secretHints('salt-x', [...SHORT, ...LONG])
    expect(h.lengths).toEqual([16, 20])
    expect(h.hashes.sort()).toEqual(LONG.map((v) => hash('salt-x', v)).sort())
    expect(secretHints('salt-x', SHORT)).toEqual({ salt: 'salt-x', lengths: [], hashes: [] })
  })

  it('over the real route: short values give no hash and no length, long ones are hinted', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-7j-'))
    for (const v of [...SHORT, ...LONG]) registerSecret(v)
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: {}, heartbeatMs: 50 })
    servers.push(s)
    const h = await new AgentClient(s.url, s.token).secretHints()
    const raw = JSON.stringify(h)
    for (const v of [...SHORT, ...LONG]) expect(raw).not.toContain(v)
    for (const v of SHORT) {
      expect(h.hashes).not.toContain(hash(h.salt, v))
      expect(h.lengths).not.toContain(v.length)
    }
    for (const v of LONG) expect(h.hashes).toContain(hash(h.salt, v))
    expect(h.lengths).toEqual(expect.arrayContaining([16, 20]))
    expect(h.lengths.every((n) => n >= 16)).toBe(true)
  })
})
