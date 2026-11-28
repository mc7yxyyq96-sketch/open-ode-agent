// BL-227: GET /api/permissions — every chat's permission decisions (the desktop panel's "All chats" view), with titles.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const entry = (sessionId: string, at: string, subject: string, o: Record<string, unknown> = {}) => ({
  at,
  sessionId,
  toolCallId: `t-${subject}`,
  tool: 'Bash',
  kind: 'exec',
  subject,
  outcome: 'allowed',
  by: 'user',
  answer: 'once',
  asked: true,
  reason: 'commands require approval',
  mode: 'default',
  ...o,
})

describe('all-chats permission audit API (BL-227)', () => {
  it('returns every chat’s decisions oldest first, with chat titles, a deleted chat marked missing, and a limit', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'paa-home-'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paa-proj-'))
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const b = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    await c.rename(a, 'Fix the login bug')
    const logs = path.join(home, '.ode', 'logs')
    fs.mkdirSync(logs, { recursive: true })
    const rows = [
      entry('gone-chat-1234', '2026-10-28T10:00:00.000Z', 'rm -rf dist', { safety: true, outcome: 'denied', answer: 'deny' }),
      entry(a, '2026-10-30T10:00:00.000Z', 'npm test'),
      entry(b, '2026-10-31T10:00:00.000Z', 'git push', { outcome: 'denied', answer: 'deny' }),
      entry(a, '2026-11-01T10:00:00.000Z', 'npm run build'),
    ]
    fs.writeFileSync(path.join(logs, 'permissions.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')

    const all = await c.permissionAuditAll()
    expect(all.entries.map((e) => e.subject)).toEqual(['rm -rf dist', 'npm test', 'git push', 'npm run build'])
    expect(all.summary).toMatchObject({ total: 4, denied: 2, safety: 1 })
    const chats = Object.fromEntries(all.chats.map((x) => [x.id, x]))
    expect(chats[a]).toMatchObject({ title: 'Fix the login bug', cwd: dir })
    expect(chats[b]!.missing).toBeUndefined()
    expect(chats['gone-chat-1234']).toEqual({ id: 'gone-chat-1234', missing: true })

    // newest n
    const two = await c.permissionAuditAll(2)
    expect(two.entries.map((e) => e.subject)).toEqual(['git push', 'npm run build'])
    expect(two.chats.map((x) => x.id).sort()).toEqual([a, b].sort())
    // a bad limit falls back to the default instead of failing
    const res = await fetch(`${s.url}/api/permissions?limit=abc`, { headers: { authorization: `Bearer ${s.token}` } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).entries).toHaveLength(4)
  })

})
