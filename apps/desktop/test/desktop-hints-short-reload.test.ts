// INV-7j: on the computer, a vault key of 16+ characters is masked in a command card by its hint; a shorter one gets no
// hint (it could be brute-forced from its hash) and is masked only where a rule sees it (`--password …`, `NAME=…`).
// A key saved while the app runs is masked at once: the server sends a `secrets` activity line, the renderer reloads
// its hints — no restart, no reconnect.
// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { registerSecret, unregisterSecret } from '@ode/core'
import { secretHints, startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '@ode/client'
import { loadSecretHints, maskCommand, setSecretHints } from '../src/renderer/src/lib/mask'
import { activityNotice, DEFAULT_NOTIFY } from '../src/renderer/src/lib/notify'

const SHORT = '73915846'
const MID = ['Pw7kz9', 'Qm2xLp4'].join('') // 13
const LONG = ['q9Zt4Lm2', 'Vx8Rw1Np7Kd3'].join('') // 20
const NEW = ['Zk2Qw9Lp', '4Xn7Rt1Vb8Mc'].join('') // 20, saved later
const servers: RunningServer[] = []
let home = ''
afterEach(async () => {
  setSecretHints(undefined)
  unregisterSecret()
  for (const s of servers.splice(0)) await s.close()
  if (home) fs.rmSync(home, { recursive: true, force: true })
})
const until = async (ok: () => boolean, ms = 3000) => {
  for (let t = 0; t < ms && !ok(); t += 20) await new Promise((r) => setTimeout(r, 20))
}

describe('INV-7j: hints only for long keys; a saved key masked at once', () => {
  it('a command card: the long vault key masked by hint, short ones only by a rule', () => {
    setSecretHints(secretHints('s1', [SHORT, MID, LONG]))
    expect(maskCommand(`echo ${LONG}`)).toBe('echo [REDACTED]')
    expect(maskCommand(`echo ${SHORT} ${MID}`)).toBe(`echo ${SHORT} ${MID}`) // no hint for them: never sent
    expect(maskCommand(`login --password ${MID}`)).not.toContain(MID)
    expect(maskCommand(`DB_PASSWORD=${SHORT} ./x`)).not.toContain(SHORT)
  })

  it('a key saved while the app runs: a `secrets` line, the hints reloaded, the key masked', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-7j-'))
    registerSecret(LONG)
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    let fetched = 0
    let last: { hashes: string[] } = { hashes: [] }
    await loadSecretHints({ secretHints: () => c.secretHints().then((h) => ((fetched++, (last = h)), h)) })
    expect(maskCommand(`echo ${LONG}`)).toBe('echo [REDACTED]')
    const before = last.hashes.length // the vault key (+ the server's own secrets)
    const kinds: string[] = []
    let open!: () => void
    const opened = new Promise<void>((r) => (open = r))
    const sub = c.activity(
      (e) => {
        kinds.push(e.kind)
        expect(activityNotice(e, DEFAULT_NOTIFY, { viewing: null, focused: true }, () => 'p')).toBeNull()
      },
      { onOpen: () => open() },
    )
    await opened
    registerSecret(NEW) // e.g. saved in Settings → key vault
    registerSecret(NEW) // the same value again: no second line
    await until(() => fetched === 2)
    await new Promise((r) => setTimeout(r, 150))
    sub.close()
    expect(kinds).toEqual(['secrets'])
    expect(fetched).toBe(2) // reloaded once, by itself
    expect(last.hashes).toHaveLength(before + 1) // the new key's hint is in
    unregisterSecret() // the renderer has no registered values of its own: the hint alone masks it
    expect(maskCommand(`echo ${NEW}`)).toBe('echo [REDACTED]')
  })
})
