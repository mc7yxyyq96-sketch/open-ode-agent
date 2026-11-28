// BL-270c: Auto-review for ordinary (non-bot) chats. Off by default; the switch is the user's
// ~/.ode/settings.json (a project file cannot turn it on). On: a step that would ask is reviewed by
// this chat's own model first — a clearly safe one runs with no card, an unclear one still asks with
// the reason — and the setting counts both since Ode Agent started. Bots keep their own Computer-tab
// switch and do not share this count. Off: nothing is reviewed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import type { MockScript } from '@ode/core'
import { AgentClient } from '../src'

let home: string
let dir: string
const servers: RunningServer[] = []
const subs: { close(): void }[] = []
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-270c-home-'))
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-270c-proj-'))
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
})
afterEach(async () => {
  for (const x of subs.splice(0)) x.close()
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(dir, { recursive: true, force: true })
})
const until = async <T>(f: () => Promise<T | undefined | false>, ms = 20000): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}
const SAFE = 'echo 本周完成三项 > report.txt'
const UNCLEAR = 'python3 cleanup.py --all'
const script = (): MockScript =>
  ({
    turns: [
      [{ text: '', toolCalls: [{ name: 'Bash', input: { command: SAFE } }] }, { text: '', toolCalls: [{ name: 'Bash', input: { command: UNCLEAR } }] }, { text: '周报写好了。' }],
      [{ text: '', toolCalls: [{ name: 'Bash', input: { command: SAFE } }] }, { text: '又写好了。' }],
    ],
    autoReview: [
      { match: 'report.txt', text: '{"decision":"allow","reason":"只在对话的文件夹里写一个报告文件"}' },
      { match: 'cleanup.py', text: '{"decision":"ask","reason":"看不到 cleanup.py 会做什么，--all 可能删除文件"}' },
    ],
  }) as any
const start = async () => {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script() }, heartbeatMs: 50 })
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}
const listen = (c: AgentClient, id: string, fn: (e: any) => void) => {
  const sub = c.subscribe(id, fn)
  subs.push(sub)
  return sub
}
const api = async (s: RunningServer, method: string, body?: unknown) => {
  const r = await fetch(`${s.url}/api/auto-review`, {
    method,
    headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any }
}
describe('BL-270c Auto-review for ordinary chats', () => {
  it('the switch is off by default, only true/false, and a project file cannot turn it on', async () => {
    const { s, c } = await start()
    const got = await api(s, 'GET')
    expect(got.status).toBe(200)
    expect(got.body.autoReview).toBe(false)
    expect(got.body.reviewed).toBeUndefined()
    const on = await api(s, 'PUT', { autoReview: true, folder: '/etc' })
    expect(on.status).toBe(200)
    expect(on.body.autoReview).toBe(true)
    expect((await api(s, 'GET')).body.autoReview).toBe(true)
    const user = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(user.autoReview).toBe(true)
    expect(user.folder).toBeUndefined()
    expect((await api(s, 'PUT', { autoReview: 'yes' })).status).toBe(400)
    expect((await api(s, 'GET')).body.autoReview).toBe(true)
    expect((await api(s, 'PUT', { autoReview: false })).body.autoReview).toBe(false)
    // a project file must not turn it on when the user setting is off
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ autoReview: true }))
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const pending = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no approval')), 20000)
      const sub = listen(c, id, (e) => {
        if (e.type === 'permission.request') {
          clearTimeout(t)
          sub.close()
          resolve(e)
        }
      })
    })
    await c.send(id, '写本周周报')
    const ask = await pending
    // If the project file won, the safe step would have been reviewed and allowed. It must still ask, with no reason.
    expect(String((ask as any).input?.command ?? (ask as any).text ?? JSON.stringify(ask))).toContain('report.txt')
    expect((ask as any).review).toBeUndefined()
    await c.answer(id, (ask as any).requestId, { decision: 'deny' })
  }, 30000)

  it('on: the safe step runs with no card, the unclear one asks with the reason; counts, audit and the tool row say so', async () => {
    const { s, c } = await start()
    expect((await api(s, 'PUT', { autoReview: true })).body.autoReview).toBe(true)
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const pending = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no approval')), 20000)
      const sub = listen(c, id, (e) => {
        if (e.type === 'permission.request') {
          clearTimeout(t)
          sub.close()
          resolve(e)
        }
      })
    })
    await c.send(id, '写本周周报')
    const ask = await pending
    expect(String((ask as any).input?.command)).toContain('cleanup.py')
    expect((ask as any).review).toBe('看不到 cleanup.py 会做什么，--all 可能删除文件')
    expect(fs.readFileSync(path.join(dir, 'report.txt'), 'utf8')).toContain('本周完成三项')
    const counts = (await api(s, 'GET')).body
    expect(counts.autoReview).toBe(true)
    expect(counts.reviewed).toEqual({ allowed: 1, asked: 1 })
    await c.answer(id, (ask as any).requestId, { decision: 'deny' })
    await until(async () => {
      const sess = await c.getSession(id)
      return sess.busy === false ? sess : undefined
    })
    const sess = await c.getSession(id)
    expect(JSON.stringify(sess)).toContain('report.txt')
    const audit = await c.permissionAudit(id)
    expect(audit.entries.find((a) => String(a.subject).includes('report.txt'))).toMatchObject({
      outcome: 'allowed',
      by: 'review',
      reason: 'auto-review: 只在对话的文件夹里写一个报告文件',
    })
    expect(audit.entries.find((a) => String(a.subject).includes('cleanup.py'))).toMatchObject({ outcome: 'denied', by: 'user' })
  }, 60000)

  it('off: nothing is reviewed — the safe step asks as before, with no reason', async () => {
    const { s, c } = await start()
    expect((await api(s, 'GET')).body.autoReview).toBe(false)
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const pending = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no approval')), 20000)
      const sub = listen(c, id, (e) => {
        if (e.type === 'permission.request') {
          clearTimeout(t)
          sub.close()
          resolve(e)
        }
      })
    })
    await c.send(id, '写本周周报')
    const ask = await pending
    expect(String((ask as any).input?.command)).toContain('report.txt')
    expect((ask as any).review).toBeUndefined()
    expect(fs.existsSync(path.join(dir, 'report.txt'))).toBe(false)
    expect((await api(s, 'GET')).body.reviewed).toBeUndefined()
    await c.answer(id, (ask as any).requestId, { decision: 'deny' })
  }, 60000)

})
