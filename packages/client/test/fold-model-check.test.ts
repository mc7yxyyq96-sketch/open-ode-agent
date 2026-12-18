import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { readUsage, usageLogPath } from '@ode/core'
import { AgentClient } from '../src'

const key = 'sk-test-only-local-verification'
let home: string, api: RunningServer, provider: http.Server, client: AgentClient, id: string
let requests: { body: any; path?: string; auth?: string }[]
let variant = ''
beforeEach(async () => {
  vi.stubEnv('ODE_SPEND_LEDGER', '')
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'model-check-'))
  requests = []
  variant = ''
  provider = http.createServer(async (req, res) => {
    let buf = ''
    for await (const piece of req) buf += piece
    const body = JSON.parse(buf || '{}')
    requests.push({ body, path: req.url, auth: req.headers.authorization })
    if (variant === 'auth') {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: key } }))
      return
    }
    const code = /ODE-[A-F0-9]{6}/.exec(body.messages?.[0]?.content)?.[0] ?? ''
    const tool = !!body.tools
    const args = variant === 'extra' ? { code, extra: true } : { code: variant === 'wrong' ? 'old' : code }
    const name = variant === 'name' ? 'Read' : 'EchoCode'
    const call = (index: number) => ({ index, id: 'c' + index, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    const delta = tool && variant !== 'text' ? { tool_calls: variant === 'duplicate' ? [call(0), call(1)] : [call(0)] } : { content: variant === 'text' ? key : code }
    const parts = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: variant === 'truncated' ? 'length' : tool ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 } },
    ]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const p of parts) res.write('data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: body.model, ...p }) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const address = provider.address() as { port: number }
  const keys = new Map<string, string>()
  api = await startServer({ home, env: {}, connectionKeys: keys })
  client = new AgentClient(api.url, api.token)
  const { connection } = await client.addConnection({
    preset: 'custom', protocol: 'openai-chat', name: 'Local check', baseURL: `http://127.0.0.1:${address.port}/v1`,
    models: [{ id: 'enabled', enabled: true }, { id: 'other', enabled: false }], prices: { '*': { in: 1000, out: 50 } },
  })
  id = connection.id
  keys.set(id, key)
})
afterEach(async () => {
  await api.close()
  await new Promise<void>(done => provider.close(() => done()))
  fs.rmSync(home, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('saved model capability checks', () => {
  it('sends only two bounded synthetic requests and logs usage without prompts or tools executing', async () => {
    const before = await client.connections()
    expect(requests).toHaveLength(0)
    const result = await client.checkConnectionModel(id, 'enabled')
    expect(result).toMatchObject({ text: 'ok', tool: 'ok', latencyMs: expect.any(Number) })
    expect(requests).toHaveLength(2)
    for (const { body, path, auth } of requests) {
      expect(path).toBe('/v1/chat/completions')
      expect(auth).toBe('Bearer ' + key)
      expect(body).toMatchObject({ model: 'enabled', max_tokens: 256, stream: true })
      expect(body.messages).toEqual([{ role: 'user', content: expect.stringMatching(/ODE-[A-F0-9]{6}/) }])
    }
    expect(requests[0]!.body.tools).toBeUndefined()
    expect(requests[1]!.body.tools).toMatchObject([{ function: { name: 'EchoCode' } }])
    expect(requests[1]!.body.tools).toHaveLength(1)
    expect(await client.connections()).toEqual(before)
    const usage = readUsage(usageLogPath(home))
    expect(usage).toHaveLength(2)
    expect(usage[0]).toMatchObject({ inputTokens: 100, outputTokens: 12, costUSD: expect.any(Number) })
    expect(JSON.stringify([usage, result])).not.toContain(key)
    expect(JSON.stringify([usage, result])).not.toContain('ODE-')
  })
  it.each(['wrong', 'extra', 'name', 'duplicate', 'text', 'truncated'])('rejects unverified responses (%s)', async v => {
    variant = v
    const result = await client.checkConnectionModel(id, 'enabled')
    expect(result.text).toBe(v === 'text' ? 'mismatch' : v === 'truncated' ? 'truncated' : 'ok')
    expect(result.tool).toBe(v === 'truncated' ? 'truncated' : 'mismatch')
    expect(requests).toHaveLength(2)
    expect(JSON.stringify(result)).not.toContain(key)
  })
  it('never returns raw authentication errors or retries them', async () => {
    variant = 'auth'
    const result = await client.checkConnectionModel(id, 'enabled')
    expect(result).toMatchObject({ text: 'auth', tool: 'skipped' })
    expect(JSON.stringify(result)).not.toContain(key)
    expect(requests).toHaveLength(1)
  })
  it('checks the spending gate before each request', async () => {
    await client.setSpendLimit({ dailyCny: 0.05, hardStop: true })
    expect(await client.checkConnectionModel(id, 'enabled')).toMatchObject({ text: 'ok', tool: 'budget' })
    expect(await client.checkConnectionModel(id, 'enabled')).toMatchObject({ text: 'budget', tool: 'skipped' })
    expect(requests).toHaveLength(1)
  })
  it('rejects unsaved endpoints, disabled models and disabled connections before inference', async () => {
    const r = await fetch(`${api.url}/api/connections/${id}/model-check`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + api.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'enabled', baseURL: 'http://127.0.0.1:9' }),
    })
    expect(r.status).toBe(400)
    await expect(client.checkConnectionModel(id, 'other')).rejects.toMatchObject({ status: 400 })
    await client.updateConnection(id, { enabled: false })
    await expect(client.checkConnectionModel(id, 'enabled')).rejects.toMatchObject({ status: 400 })
    expect(requests).toHaveLength(0)
  })
})
