// t261u (「没连接的模型不要出现在模型选择器里」): a keyless model server that is not running is not connected
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalReach } from '../src/local-reach'
import { startServer, type RunningServer } from '../src'

describe('createLocalReach', () => {
  it('probes a never-seen keyless server before answering; any HTTP status counts, a refusal does not', async () => {
    const seen: string[] = []
    const fetch = (async (u: string) => {
      seen.push(u)
      if (u.startsWith('http://up')) return new Response('nope', { status: 401 })
      throw new TypeError('fetch failed')
    }) as unknown as typeof globalThis.fetch
    const r = createLocalReach({ fetch })
    await r.warm([
      { baseURL: 'http://up:11434/v1/', keySource: 'none' },
      { baseURL: 'http://down:1234/v1', keySource: 'none' },
      { baseURL: 'https://api.example.com/v1', keySource: 'stored' }, // keyed: never probed
    ])
    expect(seen.sort()).toEqual(['http://down:1234/v1/models', 'http://up:11434/v1/models'])
    expect(r.known('http://up:11434/v1')).toBe(true)
    expect(r.flag({ baseURL: 'http://up:11434/v1', keySource: 'none' })).toEqual({})
    expect(r.flag({ baseURL: 'http://down:1234/v1', keySource: 'none' })).toEqual({ reachable: false })
    expect(r.flag({ baseURL: 'https://api.example.com/v1', keySource: 'stored' })).toEqual({})
  })
  it('a fresh answer is reused; a stale one is refreshed in the background (the old answer stays meanwhile)', async () => {
    let t = 0
    let up = false
    let calls = 0
    const fetch = (async () => {
      calls++
      if (up) return new Response('', { status: 200 })
      throw new TypeError('refused')
    }) as unknown as typeof globalThis.fetch
    const r = createLocalReach({ fetch, now: () => t, failTtlMs: 1000 })
    const c = [{ baseURL: 'http://127.0.0.1:11434/v1', keySource: 'none' }]
    await r.warm(c)
    await r.warm(c)
    expect(calls).toBe(1)
    expect(r.known(c[0]!.baseURL)).toBe(false)
    up = true
    t = 5000
    await r.warm(c) // stale: not awaited
    expect(calls).toBe(2)
    await new Promise((res) => setTimeout(res, 10))
    expect(r.known(c[0]!.baseURL)).toBe(true)
  })
  it('a server that never answers times out as unreachable', async () => {
    const fetch = ((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof globalThis.fetch
    const r = createLocalReach({ fetch, timeoutMs: 30 })
    await r.warm([{ baseURL: 'http://10.255.255.1:8000/v1', keySource: 'none' }])
    expect(r.known('http://10.255.255.1:8000/v1')).toBe(false)
  })
})

describe('/api/config and /api/model-choices (t261u)', () => {
  const servers: RunningServer[] = []
  const closers: (() => void)[] = []
  afterEach(async () => {
    for (const s of servers.splice(0)) await s.close()
    for (const c of closers.splice(0)) c()
  })
  it('flag a stopped local server reachable: false and leave it out of the phone choices; a running one stays', async () => {
    const live = http.createServer((_q, res) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end('{"data":[]}')))
    await new Promise<void>((r) => live.listen(0, '127.0.0.1', r))
    closers.push(() => live.close())
    const dead = http.createServer()
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r))
    const deadPort = (dead.address() as { port: number }).port
    await new Promise<void>((r) => dead.close(() => r()))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-reach-'))
    const at = '2026-11-12T08:00:00.000Z'
    const conn = (id: string, preset: string, baseURL: string, m: string) => ({ id, name: id, preset, protocol: 'openai-chat', baseURL, models: [{ id: m, enabled: true }], enabled: true, createdAt: at, updatedAt: at })
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(
      path.join(home, '.ode', 'connections.json'),
      JSON.stringify({ version: 1, connections: [conn('ollama-up', 'ollama', `http://127.0.0.1:${(live.address() as { port: number }).port}/v1`, 'qwen3:8b'), conn('lms-down', 'lmstudio', `http://127.0.0.1:${deadPort}/v1`, 'gemma-3')] }),
    )
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: {} })
    servers.push(s)
    const get = async (p: string) => (await fetch(s.url + p, { headers: { authorization: `Bearer ${s.token}` } })).json() as Promise<any>
    // the phone asks first (no desktop /api/config call has checked the servers yet)
    const mc = await get('/api/model-choices')
    expect(mc.choices.map((c: any) => c.provider)).toContain('conn:ollama-up')
    expect(mc.choices.map((c: any) => c.provider)).not.toContain('conn:lms-down')
    const cfg = await get('/api/config')
    const up = cfg.providers.find((p: any) => p.id === 'conn:ollama-up')
    const down = cfg.providers.find((p: any) => p.id === 'conn:lms-down')
    expect(up.available).toBe(true)
    expect(up.reachable).toBeUndefined()
    expect(down.reachable).toBe(false)
  })
})
