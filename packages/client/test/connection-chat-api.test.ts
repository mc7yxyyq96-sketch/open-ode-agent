import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyKeyMessage, startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
const closers: (() => void)[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const c of closers.splice(0)) c()
})
const FAKE = 'sk-test-3333333333ijkl'

/** fake OpenAI-compatible chat endpoint: streams "pong from <model>" when the key matches */
async function fakeChat() {
  const calls: { model: string; auth?: string; thinking?: unknown }[] = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.url !== '/v1/chat/completions') return void res.writeHead(404).end()
      const j = JSON.parse(body)
      calls.push({ model: j.model, auth: req.headers.authorization, thinking: j.thinking })
      if (req.headers.authorization !== `Bearer ${FAKE}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"bad key"}}')
      const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model: j.model }
      const chunks = [
        { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: `pong from ${j.model}` } }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { ...base, choices: [], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } },
      ]
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  closers.push(() => srv.close())
  return { url: `http://127.0.0.1:${(srv.address() as any).port}/v1`, calls }
}

function until(c: AgentClient, id: string, type: string) {
  return new Promise<WireEvent[]>((resolve) => {
    const ev: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (e.type === type) {
        sub.close()
        resolve(ev)
      }
    })
  })
}
async function turn(c: AgentClient, id: string, text: string) {
  const d = until(c, id, 'done')
  await c.send(id, text)
  return d
}
const answer = (ev: WireEvent[]) => (ev.filter((e) => e.type === 'message.done').at(-1) as any)?.text

describe('BL-050b chat through a saved connection', () => {
  it('lists the connection as a provider, chats through it, switches models and survives a restart', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-chat-home-'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-chat-proj-'))
    const keys = new Map<string, string>()
    const fake = await fakeChat()
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [{ text: 'mock' }] } as any, heartbeatMs: 50, connectionKeys: keys, usageLog: false })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const { connection: k } = await c.addConnection({ preset: 'kimi', name: 'Kimi work', baseURL: fake.url, models: [{ id: 'kimi-a', enabled: true }, { id: 'kimi-b', enabled: true }, { id: 'kimi-off', enabled: false }] })
    const pid = `conn:${k.id}` as const
    let info = (await c.config()).providers.find((p) => p.id === pid)!
    // a loopback URL may run without a key (local servers), so it is offered right away
    expect(info).toMatchObject({ label: 'Kimi work', models: ['kimi-a', 'kimi-b'], defaultModel: 'kimi-a', available: true, thinking: ['off', 'high'], connection: { preset: 'kimi', keySource: 'none', enabled: true } })
    expect((await c.connections()).connections.find((x) => x.id === k.id)).toMatchObject({ usable: true, key: 'none' })
    const d = await c.createSession({ cwd: dir, provider: pid })
    expect(d.meta.model).toBe(`${pid}/kimi-a`)
    const failed = await turn(c, d.meta.id, 'no key yet')
    expect(failed.some((e) => e.type === 'error')).toBe(true)
    expect(fake.calls[0]!.auth).toBeUndefined()

    // what the desktop main process sends after saving the key in the OS keychain; the session picks it up
    applyKeyMessage(keys, { type: 'connection-key', id: k.id, key: FAKE })
    info = (await c.config()).providers.find((p) => p.id === pid)!
    expect(info.connection?.keySource).toBe('stored')
    // no model switch needed: the running session reads the connection per request
    expect(answer(await turn(c, d.meta.id, 'ping'))).toBe('pong from kimi-a')

    await c.updateSession(d.meta.id, { provider: pid, model: 'kimi-b' })
    expect(answer(await turn(c, d.meta.id, 'ping again'))).toBe('pong from kimi-b')
    expect(fake.calls.map((x) => x.model)).toEqual(['kimi-a', 'kimi-a', 'kimi-b'])
    await expect(c.updateSession(d.meta.id, { provider: 'conn:../etc' as any })).rejects.toThrow(/unknown provider/)

    // a mock session can switch to the connection too
    const m = await c.createSession({ cwd: dir, provider: 'mock' })
    await c.updateSession(m.meta.id, { provider: pid })
    expect((await c.getSession(m.meta.id)).meta.model).toBe(`${pid}/kimi-a`)

    // turning the connection off hides it as usable; the session explains the problem on switch
    await c.updateConnection(k.id, { enabled: false })
    expect((await c.config()).providers.find((p) => p.id === pid)!.available).toBe(false)
    await expect(c.updateSession(m.meta.id, { provider: pid, model: 'kimi-b' })).rejects.toThrow(/turned off/)
    await c.updateConnection(k.id, { enabled: true })

    // restart: the session reloads with the same connection model
    await s.close()
    servers.splice(0)
    const s2 = await startServer({ home, env: {}, heartbeatMs: 50, connectionKeys: keys, usageLog: false })
    servers.push(s2)
    const c2 = new AgentClient(s2.url, s2.token)
    expect((await c2.getSession(d.meta.id)).meta.model).toBe(`${pid}/kimi-b`)
    expect(answer(await turn(c2, d.meta.id, 'after restart'))).toBe('pong from kimi-b')

    const everything = JSON.stringify([await c2.config(), await c2.connections(), await c2.getSession(d.meta.id)])
    expect(everything).not.toContain(FAKE)
  })

  it('BL-052b: lists per-model thinking levels and sends no thinking field for GLM-5 at off', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-chat-home-'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-chat-proj-'))
    const keys = new Map<string, string>()
    const fake = await fakeChat()
    const s = await startServer({ home, env: {}, heartbeatMs: 50, connectionKeys: keys, usageLog: false })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const { connection: g } = await c.addConnection({ preset: 'glm', name: 'GLM', baseURL: fake.url, models: [{ id: 'glm-4.6', enabled: true }, { id: 'glm-5.1', enabled: true }] })
    applyKeyMessage(keys, { type: 'connection-key', id: g.id, key: FAKE })
    const pid = `conn:${g.id}` as const
    const info = (await c.config()).providers.find((p) => p.id === pid)!
    expect(info.thinking).toEqual(['off', 'high'])
    // t182u: the same key also lists Zhipu's image / video models, which take no thinking control
    expect(Object.fromEntries(Object.entries(info.modelThinking ?? {}).filter(([, v]) => (v as string[]).length))).toEqual({ 'glm-5.1': ['high'] })
    expect((await c.config()).providers.find((p) => p.id === 'deepseek')!.modelThinking).toBeUndefined()

    const d = await c.createSession({ cwd: dir, provider: pid, thinking: 'off' })
    expect(answer(await turn(c, d.meta.id, 'ping'))).toBe('pong from glm-4.6')
    await c.updateSession(d.meta.id, { provider: pid, model: 'glm-5.1' })
    expect(answer(await turn(c, d.meta.id, 'ping'))).toBe('pong from glm-5.1')
    expect(fake.calls.map((x) => [x.model, x.thinking])).toEqual([
      ['glm-4.6', { type: 'disabled' }],
      ['glm-5.1', undefined],
    ])
  })
})
