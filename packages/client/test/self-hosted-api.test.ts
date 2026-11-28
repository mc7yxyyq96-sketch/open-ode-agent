// BL-282b: the deploy choice of a connection and /api/connections/:id/server-info
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { clearServerProbes } from '@ode/core'
import { AgentClient, ApiError } from '../src'

let home: string
const servers: RunningServer[] = []
const closers: (() => void)[] = []
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'self-hosted-home-'))
  clearServerProbes()
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const c of closers.splice(0)) c()
})
async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
/** a fake vLLM on 127.0.0.1 */
async function fakeVllm() {
  const auth: string[] = []
  const srv = http.createServer((req, res) => {
    auth.push(String(req.headers.authorization ?? ''))
    res.setHeader('content-type', 'application/json')
    if (req.url === '/v1/models') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'Qwen3-32B', object: 'model', owned_by: 'vllm', max_model_len: 40960 }] }))
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  closers.push(() => srv.close())
  return { url: `http://127.0.0.1:${(srv.address() as any).port}/v1`, auth }
}

describe('BL-282b self-hosted connections over the API', () => {
  it('summaries say whether a connection is self-hosted and why; deploy is saved, reset and validated', async () => {
    const c = await boot()
    const { connection: pub } = await c.addConnection({ preset: 'custom', name: 'GPU', baseURL: 'https://llm.example.com/v1', models: [{ id: 'qwen3-32b', enabled: true }] })
    expect(pub).toMatchObject({ selfHosted: false, deployReason: 'cloud-host' })
    expect(pub.deploy).toBeUndefined()
    const { connection: ipBox } = await c.addConnection({ preset: 'custom', name: 'IP GPU', baseURL: 'http://203.0.113.7:8000/v1', models: [{ id: 'qwen3-32b', enabled: true }] })
    expect(ipBox).toMatchObject({ selfHosted: true, deployReason: 'custom-endpoint' })
    const { connection: relay } = await c.addConnection({ preset: 'custom', name: 'Relay', baseURL: 'https://relay.example.com/v1', models: [{ id: 'gpt-4o', enabled: true }] })
    expect(relay).toMatchObject({ selfHosted: false, deployReason: 'cloud-host' })
    const { connection: dash } = await c.addConnection({ preset: 'custom', name: 'Dash', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [{ id: 'qwen3.5-plus', enabled: true }] })
    expect(dash).toMatchObject({ selfHosted: false, deployReason: 'cloud-host' })
    const { connection: ds } = await c.addConnection({ preset: 'deepseek', name: 'DS', models: [{ id: 'deepseek-chat', enabled: true }] })
    expect(ds.selfHosted).toBe(false)

    const cloud = await c.updateConnection(ipBox.id, { deploy: 'cloud' })
    expect(cloud.connection).toMatchObject({ deploy: 'cloud', selfHosted: false, deployReason: 'setting' })
    const file = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'connections.json'), 'utf8'))
    expect(file.connections.find((x: any) => x.id === ipBox.id).deploy).toBe('cloud')
    const auto = await c.updateConnection(ipBox.id, { deploy: 'auto' })
    expect(auto.connection.deploy).toBeUndefined()
    expect(auto.connection.selfHosted).toBe(true)
    expect((await c.updateConnection(relay.id, { deploy: 'self-hosted' })).connection).toMatchObject({ selfHosted: true, deployReason: 'setting' })
    expect((await c.updateConnection(relay.id, { deploy: null })).connection).toMatchObject({ selfHosted: false, deployReason: 'cloud-host' })
    expect((await c.updateConnection(relay.id, { deploy: null })).connection.deploy).toBeUndefined()
    await expect(c.updateConnection(pub.id, { deploy: 'edge' as any })).rejects.toBeInstanceOf(ApiError)
  })

  it('server-info: the detected server and its context length; knob memory starts empty', async () => {
    const v = await fakeVllm()
    const c = await boot()
    const { connection } = await c.addConnection({ preset: 'custom', name: 'Lab', baseURL: v.url, models: [{ id: 'Qwen3-32B', enabled: true }] })
    expect(connection).toMatchObject({ selfHosted: true, deployReason: 'lan' })
    const info = await c.connectionServerInfo(connection.id)
    expect(info).toMatchObject({ kind: 'vllm', model: 'Qwen3-32B', contextWindow: 40960, refused: [], ignored: false })
    expect(info.contextSource).toContain('/v1/models')
    expect((await c.connectionServerInfo(connection.id, { fresh: true })).kind).toBe('vllm')
    await expect(c.connectionServerInfo('c_missing')).rejects.toMatchObject({ status: 404 })
  })
})
