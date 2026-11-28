import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyKeyMessage, startServer, type RunningServer, type WireEvent } from '@ode/server'
import { REDACTED, unregisterSecret } from '@ode/core'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-home-'))
})
afterEach(async () => {
  unregisterSecret()
  for (const s of servers.splice(0)) await s.close()
})

const KEY = 'vault-' + 'k'.repeat(24)
const script = {
  turns: [
    [
      { toolCalls: [{ name: 'Bash', input: { command: 'echo first' } }] },
      { toolCalls: [{ name: 'Bash', input: { command: `echo ${KEY}` } }] },
      { toolCalls: [{ name: 'Write', input: { file_path: 'x.txt', content: 'x' } }] },
      { text: 'done' },
    ],
  ],
}

describe('permission audit over the API', () => {
  it('lists who allowed what for a session, with secrets redacted in the trail, the transcript and exports', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    // a key handed over by the desktop key vault is registered for redaction
    expect(applyKeyMessage(new Map(), { type: 'connection-key', id: 'c1', key: KEY })).toBe(true)
    const c = new AgentClient(s.url, s.token)
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const events: WireEvent[] = []
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e) => {
        events.push(e)
        if (e.type === 'permission.request') {
          const deny = (e as any).name === 'Write'
          void c.answer(id, (e as any).requestId, deny ? { decision: 'deny', message: 'no new files' } : { decision: 'approve' })
        }
        if (e.type === 'done') {
          sub.close()
          resolve()
        }
      })
    })
    await c.send(id, 'go')
    await done

    const audit = await c.permissionAudit(id)
    expect(audit.sessionId).toBe(id)
    expect(audit.entries.map((e) => [e.tool, e.outcome, e.by, e.answer])).toEqual([
      ['Bash', 'allowed', 'user', 'once'],
      ['Bash', 'allowed', 'user', 'once'],
      ['Write', 'denied', 'user', 'deny'],
    ])
    expect(audit.entries[1]!.subject).toBe(`echo ${REDACTED}`)
    expect(audit.entries[2]!.message).toBe('no new files')
    expect(audit.summary).toMatchObject({ total: 3, allowed: 2, denied: 1, asked: 3, byUser: 3 })
    expect(JSON.stringify(audit)).not.toContain(KEY)

    // the tool output the model and the transcript saw is redacted too
    const result = events.find((e) => e.type === 'tool.result' && (e as any).output?.includes(REDACTED)) as any
    expect(result).toBeTruthy()
    const md = await c.exportSession(id, 'markdown')
    expect(md.content).not.toContain(KEY)
    // BL-097b: the export says how many secrets it hid (the key in the tool-call input; run-time markers aren't recounted)
    expect(md.redacted).toBeGreaterThanOrEqual(1)
    expect(md.redacted).toBeLessThan(md.content.split(REDACTED).length)

    await expect(c.permissionAudit('nope')).rejects.toThrow(/not found|404/)
  })
})
