import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyKeyMessage, startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
const closers: (() => void)[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const c of closers.splice(0)) c()
})
const FAKE = 'sk-test-1111111111wxyz'

/** fake OpenAI-compatible /models endpoint that only accepts FAKE */
async function fakeEndpoint() {
  const srv = http.createServer((req, res) => {
    if (req.url !== '/v1/models') return void res.writeHead(404).end()
    if (req.headers.authorization !== `Bearer ${FAKE}`) return void res.writeHead(401).end('{}')
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-reasoner-x' }] }))
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  closers.push(() => srv.close())
  return `http://127.0.0.1:${(srv.address() as any).port}/v1`
}

describe('BL-050a connections API', () => {
  it('CRUD, test, refresh; a stored key makes the built-in provider available and never shows up', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-api-'))
    const keys = new Map<string, string>()
    const s = await startServer({ home, env: {}, heartbeatMs: 50, connectionKeys: keys })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const base = await fakeEndpoint()

    expect(await c.connections()).toEqual({ connections: [] })
    expect((await c.config()).providers.find((p) => p.id === 'deepseek')!.available).toBe(false)
    const { connection: ds } = await c.addConnection({ preset: 'deepseek', baseURL: base })
    expect(ds).toMatchObject({ name: 'DeepSeek', key: 'missing', usable: false, builtin: 'deepseek' })

    expect(await c.testConnection(ds.id)).toMatchObject({ ok: false, status: 401, error: 'the key was rejected' })
    // what the desktop main process sends after saving the key in the OS keychain
    expect(applyKeyMessage(keys, { type: 'connection-key', id: ds.id, key: FAKE })).toBe(true)
    expect(applyKeyMessage(keys, { type: 'other' })).toBe(false)

    const t = await c.testConnection(ds.id)
    expect(t).toMatchObject({ ok: true, models: ['deepseek-flash', 'deepseek-reasoner-x'] })
    const r = await c.refreshConnectionModels(ds.id)
    expect(r.added).toEqual(['deepseek-reasoner-x'])
    expect(r.connection!.models.find((m) => m.id === 'deepseek-reasoner-x')).toEqual({ id: 'deepseek-reasoner-x', enabled: false })
    const list = await c.connections()
    expect(list.connections[0]).toMatchObject({ key: 'stored', keyHint: '••••wxyz', usable: true })
    expect((await c.config()).providers.find((p) => p.id === 'deepseek')!.available).toBe(true)

    const { connection: renamed } = await c.updateConnection(ds.id, { name: 'DeepSeek (work)', enabled: false })
    expect(renamed).toMatchObject({ name: 'DeepSeek (work)', usable: false })
    expect((await c.config()).providers.find((p) => p.id === 'deepseek')!.available).toBe(false)
    await expect(c.updateConnection(ds.id, { baseURL: 'javascript:alert(1)' })).rejects.toThrow(/base URL/)
    await expect(c.addConnection({ preset: 'nope' })).rejects.toThrow(/unknown preset/)

    const { connection: local } = await c.addConnection({ preset: 'ollama' })
    expect(local).toMatchObject({ key: 'none' })
    expect(await c.removeConnection(ds.id)).toEqual({ removed: ds.id })
    expect(keys.has(ds.id)).toBe(false)
    await expect(c.testConnection(ds.id)).rejects.toThrow()

    const everything = JSON.stringify([await c.connections(), await c.config(), fs.readFileSync(path.join(home, '.ode', 'connections.json'), 'utf8')])
    expect(everything).not.toContain(FAKE)
  })

  it('refreshes an Anthropic Messages relay cleanly when /v1/models includes wildcard and malformed model ids', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-api-relay-'))
    const keys = new Map<string, string>()
    const s = await startServer({ home, env: {}, heartbeatMs: 50, connectionKeys: keys })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    let mode: 'mixed' | 'only-invalid' = 'mixed'
    const srv = http.createServer((req, res) => {
      const pathOnly = new URL(req.url!, 'http://127.0.0.1').pathname
      if (pathOnly !== '/v1/models') return void res.writeHead(404).end()
      if (req.headers['x-api-key'] !== FAKE) return void res.writeHead(401).end('{}')
      const data =
        mode === 'mixed'
          ? [
              { id: 'claude-sonnet-4-5-20250929' },
              { id: '  gpt-4o-mini  ' },
              { id: 'gemini-2.5-flash-thinking-*' },
              { id: 'claude-*' },
              { id: '' },
              { id: 'bad model id' },
              { id: 'x'.repeat(161) },
              { id: 'anthropic/claude-opus-4-5:thinking' },
            ]
          : [{ id: 'gemini-2.5-flash-thinking-*' }, { id: '   ' }, { id: 'bad\nid' }]
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data }))
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    closers.push(() => srv.close())
    const base = `http://127.0.0.1:${(srv.address() as any).port}/v1`

    const { connection: relay } = await c.addConnection({ preset: 'anthropic', name: 'Anthropic 2', protocol: 'anthropic', baseURL: base })
    applyKeyMessage(keys, { type: 'connection-key', id: relay.id, key: FAKE })

    const probed = await c.testConnection(relay.id)
    expect(probed).toMatchObject({
      ok: true,
      models: ['anthropic/claude-opus-4-5:thinking', 'claude-sonnet-4-5-20250929', 'gpt-4o-mini'],
    })

    const refreshed = await c.refreshConnectionModels(relay.id)
    expect(refreshed.ok).toBe(true)
    expect(refreshed.models).toEqual(['anthropic/claude-opus-4-5:thinking', 'claude-sonnet-4-5-20250929', 'gpt-4o-mini'])
    expect(refreshed.added).toEqual(['anthropic/claude-opus-4-5:thinking', 'claude-sonnet-4-5-20250929', 'gpt-4o-mini'])
    expect(refreshed.connection!.models.map((m) => m.id)).not.toContain('gemini-2.5-flash-thinking-*')
    expect(refreshed.connection!.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['anthropic/claude-opus-4-5:thinking', 'claude-sonnet-4-5-20250929', 'gpt-4o-mini']),
    )

    // Relay returning ONLY wildcard/invalid entries yields empty cleanly instead of crashing
    mode = 'only-invalid'
    const emptyRefresh = await c.refreshConnectionModels(relay.id)
    expect(emptyRefresh).toMatchObject({ ok: true, models: [], kind: 'empty', added: [] })
    expect(emptyRefresh.connection!.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['anthropic/claude-opus-4-5:thinking', 'claude-sonnet-4-5-20250929', 'gpt-4o-mini']),
    )

    // Manual add / update with wildcard model id is still rejected cleanly with 400
    await expect(
      c.addConnection({
        preset: 'custom',
        name: 'Manual Bad',
        baseURL: base,
        models: [{ id: 'gemini-2.5-flash-thinking-*', enabled: true }],
      }),
    ).rejects.toThrow(/invalid model id/)
    await expect(
      c.updateConnection(relay.id, { models: [{ id: 'gemini-2.5-flash-thinking-*', enabled: true }] }),
    ).rejects.toThrow(/invalid model id/)
  })
})
