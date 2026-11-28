// BL-234: GET /api/permissions and GET /api/sessions/:id/permissions take ?until= (exclusive, ms or ISO) and say how
// many older decisions weren't sent (`earlier`), so the desktop panel can load earlier pages.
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

const T0 = Date.parse('2026-10-01T00:00:00.000Z')
const entry = (sessionId: string, i: number) => ({ at: new Date(T0 + i * 60_000).toISOString(), sessionId, toolCallId: `t${i}`, tool: 'Bash', kind: 'exec', subject: `cmd ${i}`, outcome: 'allowed', by: 'user', answer: 'once', asked: true, reason: 'commands require approval', mode: 'default' })

describe('permission audit paging API (BL-234)', () => {
  it('pages back through every chat and one chat with until, counting what is left', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pae-home-'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pae-proj-'))
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const logs = path.join(home, '.ode', 'logs')
    fs.mkdirSync(logs, { recursive: true })
    const rows = Array.from({ length: 30 }, (_, i) => entry(i % 3 ? a : 'other-chat', i))
    fs.writeFileSync(path.join(logs, 'permissions.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')

    // all chats: newest 8, then page back
    const first = await c.permissionAuditAll({ limit: 8 })
    expect(first.entries.map((e) => e.subject)).toEqual(Array.from({ length: 8 }, (_, i) => `cmd ${22 + i}`))
    expect(first.earlier).toBe(22)
    const back = await c.permissionAuditAll({ limit: 8, until: Date.parse(first.entries[0]!.at) })
    expect(back.entries.map((e) => e.subject)).toEqual(Array.from({ length: 8 }, (_, i) => `cmd ${14 + i}`))
    expect(back.earlier).toBe(14)
    expect(back.summary.total).toBe(8)
    expect(back.chats.find((x) => x.id === 'other-chat')).toMatchObject({ missing: true })
    // ISO until works too; a number limit still works (BL-227 callers)
    const iso = (await (await fetch(`${s.url}/api/permissions?limit=3&until=${encodeURIComponent(new Date(T0 + 3 * 60_000).toISOString())}`, { headers: { authorization: `Bearer ${s.token}` } })).json()) as { entries: { subject: string }[]; earlier: number }
    expect(iso.entries.map((e) => e.subject)).toEqual(['cmd 0', 'cmd 1', 'cmd 2'])
    expect(iso.earlier).toBe(0)
    expect((await c.permissionAuditAll(2)).entries).toHaveLength(2)
    // unreadable until = newest
    const bad = (await (await fetch(`${s.url}/api/permissions?limit=1&until=soon`, { headers: { authorization: `Bearer ${s.token}` } })).json()) as { entries: { subject: string }[] }
    expect(bad.entries.map((e) => e.subject)).toEqual(['cmd 29'])

    // one chat: 20 of a's decisions (i % 3 != 0); default page is everything, with earlier 0
    const mine = await c.permissionAudit(a)
    expect(mine.entries).toHaveLength(20)
    expect(mine.earlier).toBe(0)
    const page = await c.permissionAudit(a, { limit: 5 })
    expect(page.entries.map((e) => e.subject)).toEqual(['cmd 22', 'cmd 23', 'cmd 25', 'cmd 26', 'cmd 28', 'cmd 29'].slice(1))
    expect(page.earlier).toBe(15)
    const seen = [...page.entries.map((e) => e.subject)]
    let until = Date.parse(page.entries[0]!.at)
    for (let g = 0; g < 10; g++) {
      const p = await c.permissionAudit(a, { limit: 5, until })
      seen.unshift(...p.entries.map((e) => e.subject))
      if (!p.earlier) break
      until = Date.parse(p.entries[0]!.at)
    }
    expect(seen).toEqual(rows.filter((r) => r.sessionId === a).map((r) => r.subject))
  })
})
