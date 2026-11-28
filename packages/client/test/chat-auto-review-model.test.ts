// BL-270e: Auto-review can use a cheaper / separate model (user file only). Default is still
// this chat's (or the bot's) own model. A project file cannot pick it. If the chosen model
// cannot run, the step still asks, with that reason.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { createModel, type MockScript, type ModelOptions } from '@ode/core'
import { AgentClient } from '../src'

let home: string
let dir: string
const servers: RunningServer[] = []
const subs: { close(): void }[] = []
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-270e-home-'))
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-270e-proj-'))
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
const script = (): MockScript =>
  ({
    turns: [[{ text: '', toolCalls: [{ name: 'Bash', input: { command: SAFE } }] }, { text: '周报写好了。' }]],
    autoReview: [{ match: 'report.txt', text: '{"decision":"allow","reason":"只在对话的文件夹里写一个报告文件"}' }],
  }) as any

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

describe('BL-270e Auto-review reviewer model', () => {
  it('GET has no model by default; PUT sets / clears only a provider/model in the user file; a project file cannot pick it; junk is 400', async () => {
    const made: string[] = []
    const s = await startServer({
      home,
      sessionsDir: path.join(home, 'sessions'),
      skillDirs: [],
      env: { ODE_MOCK_SCRIPT: 'inline' },
      modelOptions: { mockScript: script() },
      createModel: (mo: ModelOptions) => {
        const r = createModel(mo)
        made.push(r.id)
        return r
      },
      heartbeatMs: 50,
    })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const got = await api(s, 'GET')
    expect(got.status).toBe(200)
    expect(got.body.autoReview).toBe(false)
    expect(got.body.autoReviewModel).toBeUndefined()

    const bad = await api(s, 'PUT', { autoReviewModel: 'yes' })
    expect(bad.status).toBe(400)
    expect((await api(s, 'GET')).body.autoReviewModel).toBeUndefined()

    const noProvider = await api(s, 'PUT', { autoReviewModel: 'not-a-provider/cheap' })
    expect(noProvider.status).toBe(400)

    const on = await api(s, 'PUT', { autoReview: true, autoReviewModel: 'mock/cheap', folder: '/etc' })
    expect(on.status).toBe(200)
    expect(on.body.autoReview).toBe(true)
    expect(on.body.autoReviewModel).toBe('mock/cheap')
    expect(on.body.settingsFile).toContain('.ode')
    const user = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(user.autoReview).toBe(true)
    expect(user.autoReviewModel).toBe('mock/cheap')
    expect(user.folder).toBeUndefined()

    const onlyModel = await api(s, 'PUT', { autoReviewModel: 'mock/other' })
    expect(onlyModel.status).toBe(200)
    expect(onlyModel.body.autoReview).toBe(true)
    expect(onlyModel.body.autoReviewModel).toBe('mock/other')

    const cleared = await api(s, 'PUT', { autoReviewModel: null })
    expect(cleared.status).toBe(200)
    expect(cleared.body.autoReview).toBe(true)
    expect(cleared.body.autoReviewModel).toBeUndefined()
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8')).autoReviewModel).toBeUndefined()

    // a project file must not pick the reviewer when the user setting is unset
    await api(s, 'PUT', { autoReview: true })
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ autoReviewModel: 'mock/cheap' }))
    made.length = 0
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const pending = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no approval or done')), 20000)
      const sub = listen(c, id, (e) => {
        if (e.type === 'permission.request' || e.type === 'done') {
          clearTimeout(t)
          sub.close()
          resolve(e)
        }
      })
    })
    await c.send(id, '写本周周报')
    const ev = await pending
    // project file did not win: reviewer is still this chat's mock model, not mock/cheap
    expect(made.filter((id) => id === 'mock/cheap')).toHaveLength(0)
    // the safe step is still reviewed by the chat model (allow) — or asked if review failed; either way cheap was not built
    if (ev.type === 'permission.request') await c.answer(id, ev.requestId, { decision: 'deny' })
  }, 30000)

  it('the chosen model reviews; if it cannot run, the step still asks with that reason', async () => {
    const made: string[] = []
    const s = await startServer({
      home,
      sessionsDir: path.join(home, 'sessions'),
      skillDirs: [],
      env: { ODE_MOCK_SCRIPT: 'inline' },
      modelOptions: { mockScript: script() },
      createModel: (mo: ModelOptions) => {
        if (mo.provider === 'mock' && mo.model === 'broken') throw new Error('no key')
        const r = createModel(mo)
        made.push(r.id)
        return r
      },
      heartbeatMs: 50,
    })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    expect((await api(s, 'PUT', { autoReview: true, autoReviewModel: 'mock/cheap' })).body.autoReviewModel).toBe('mock/cheap')
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    made.length = 0
    const first = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no done')), 20000)
      const sub = listen(c, id, (e) => {
        if (e.type === 'permission.request') {
          clearTimeout(t)
          sub.close()
          resolve({ kind: 'ask', e })
        }
        if (e.type === 'done') {
          clearTimeout(t)
          sub.close()
          resolve({ kind: 'done' })
        }
      })
    })
    await c.send(id, '写本周周报')
    const ev = await first
    expect(ev).toMatchObject({ kind: 'done' })
    expect(made).toContain('mock/cheap')
    expect(fs.readFileSync(path.join(dir, 'report.txt'), 'utf8')).toContain('本周完成三项')
    await until(async () => ((await c.getSession(id)).busy === false ? true : undefined))

    expect((await api(s, 'PUT', { autoReviewModel: 'mock/broken' })).body.autoReviewModel).toBe('mock/broken')
    fs.rmSync(path.join(dir, 'report.txt'), { force: true })
    const id2 = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const askP = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no approval')), 20000)
      const sub = listen(c, id2, (e) => {
        if (e.type === 'permission.request') {
          clearTimeout(t)
          sub.close()
          resolve(e)
        }
      })
    })
    await c.send(id2, '再写一份')
    const ask = await askP
    expect(String((ask as any).input?.command)).toContain('report.txt')
    expect((ask as any).review).toBe('自动审查用的模型现在用不了')
    expect(fs.existsSync(path.join(dir, 'report.txt'))).toBe(false)
    await c.answer(id2, (ask as any).requestId, { decision: 'deny' })
  }, 60000)
})
