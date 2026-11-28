import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError, applyEvent, emptyState } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'think-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'think-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(o: { env?: Record<string, string>; modelOptions?: Record<string, unknown> } = {}) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline', ...o.env }, modelOptions: o.modelOptions as any, heartbeatMs: 50 })
  servers.push(s)
  return { c: new AgentClient(s.url, s.token), s }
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

const sse = (chunks: object[]) => chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'
const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash' }

describe('thinking level over the API', () => {
  it('advertises levels per provider and per-model overrides (GPT-6 / Claude 5.x 5-stop low..max)', async () => {
    const { c } = await boot({ modelOptions: { mockScript: [{ text: 'hi' }] } })
    const cfg = await c.config()
    const by = Object.fromEntries(cfg.providers.map((p) => [p.id, p.thinking]))
    expect(by.deepseek).toEqual(['off', 'low', 'high', 'max'])
    expect(by.mock).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(by.openai).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(by.anthropic).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    const oai = cfg.providers.find((p) => p.id === 'openai')!
    expect(oai.modelThinking).toEqual({
      'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    const ant = cfg.providers.find((p) => p.id === 'anthropic')!
    expect(ant.modelThinking).toEqual({
      'claude-sonnet-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
      'claude-opus-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
      'claude-haiku-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
    })
  })

  it('switches thinking on a live session, persists it and applies it to the next turn (mock drops reasoning when off)', async () => {
    const script = { turns: [[{ reasoning: 'let me think', text: 'one' }], [{ reasoning: 'more thoughts', text: 'two' }], [{ reasoning: 'again', text: 'three' }]] }
    const { c } = await boot({ modelOptions: { mockScript: script } })
    const d0 = await c.createSession({ cwd: dir, provider: 'mock', thinking: 'high' })
    const id = d0.meta.id
    expect(d0.meta.thinking).toBe('high')
    let ev = await turn(c, id, 'first')
    expect(ev.some((e) => e.type === 'reasoning.done')).toBe(true)

    const upd = until(c, id, 'session.updated')
    const d1 = await c.updateSession(id, { thinking: 'off' })
    expect(d1.meta.thinking).toBe('off')
    const u = (await upd).at(-1) as any
    expect(u).toMatchObject({ type: 'session.updated', model: 'mock/scripted', thinking: 'off' })
    expect(applyEvent(emptyState(), u).items.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('Thinking: Off') })
    ev = await turn(c, id, 'second')
    expect(ev.some((e) => e.type === 'reasoning.done')).toBe(false)
    expect(ev.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['two'])

    // null goes back to the provider default
    const d2 = await c.updateSession(id, { thinking: null })
    expect(d2.meta.thinking).toBeUndefined()
    ev = await turn(c, id, 'third')
    expect(ev.some((e) => e.type === 'reasoning.done')).toBe(true)
    expect((await c.getSession(id)).messages).toHaveLength(6) // history kept across rebuilds
  }, 20_000)

  it('rejects unsupported levels and providers without thinking', async () => {
    const { c } = await boot({ env: { OPENAI_API_KEY: 'test-not-real' }, modelOptions: { mockScript: [{ text: 'hi' }] } })
    await expect(c.createSession({ cwd: dir, provider: 'mock', thinking: 'huge' as any })).rejects.toBeInstanceOf(ApiError)
    // a custom OpenAI-compatible connection marked as a cloud API has no known thinking control; Kimi only has off/high
    const { connection: g } = await c.addConnection({ preset: 'custom', name: 'Relay', baseURL: 'http://127.0.0.1:9/v1', deploy: 'cloud', models: [{ id: 'm', enabled: true }] })
    const { connection: k } = await c.addConnection({ preset: 'kimi', name: 'Kimi', baseURL: 'http://127.0.0.1:9/v1', models: [{ id: 'k', enabled: true }] })
    await expect(c.createSession({ cwd: dir, provider: `conn:${g.id}`, thinking: 'high' })).rejects.toMatchObject({ status: 400 })
    await expect(c.createSession({ cwd: dir, provider: `conn:${k.id}`, thinking: 'low' })).rejects.toMatchObject({ status: 400 })
    expect((await c.createSession({ cwd: dir, provider: `conn:${k.id}`, thinking: 'off' })).meta.thinking).toBe('off')
    expect((await c.createSession({ cwd: dir, provider: 'openai', model: 'gpt-6-astra', thinking: 'xhigh' })).meta.thinking).toBe('xhigh')
    expect((await c.createSession({ cwd: dir, provider: 'openai', model: 'gpt-6-astra', thinking: 'max' })).meta.thinking).toBe('max')
    await expect(c.createSession({ cwd: dir, provider: 'openai', model: 'gpt-6-astra', thinking: 'off' })).rejects.toMatchObject({ status: 400 })
    expect((await c.createSession({ cwd: dir, provider: 'openai', model: 'gpt-6-luna', thinking: 'off' })).meta.thinking).toBe('off')
    const id = (await c.createSession({ cwd: dir, provider: 'mock', thinking: 'low' })).meta.id
    expect((await c.updateSession(id, { thinking: 'xhigh' })).meta.thinking).toBe('xhigh')
    const xhighNotice = applyEvent(emptyState(), { type: 'session.updated', mode: 'default', model: 'mock/scripted', thinking: 'xhigh' } as any)
    expect(xhighNotice.items.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('Thinking: Extra high') })
    await expect(c.updateSession(id, { thinking: 'ultra' as any })).rejects.toMatchObject({ status: 400 })
    // switching to a provider without thinking drops the level instead of failing
    const d = await c.updateSession(id, { provider: `conn:${g.id}` })
    expect(d.meta.model).toBe(`conn:${g.id}/m`)
    expect(d.meta.thinking).toBeUndefined()
  })

  it('restores the level after a server restart and sends it to DeepSeek', async () => {
    const bodies: any[] = []
    const fakeFetch = (async (_u: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response(sse([{ ...base, choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }]), { status: 200 })
    }) as typeof fetch
    const env = { DEEPSEEK_API_KEY: 'test-not-real' }
    const a = await boot({ env, modelOptions: { fetch: fakeFetch } })
    const id = (await a.c.createSession({ cwd: dir, provider: 'deepseek', thinking: 'max' })).meta.id
    await turn(a.c, id, 'hi')
    expect(bodies.at(-1)).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' })
    await a.s.close()
    servers.splice(servers.indexOf(a.s), 1)

    const b = await boot({ env, modelOptions: { fetch: fakeFetch } })
    expect((await b.c.getSession(id)).meta.thinking).toBe('max')
    await turn(b.c, id, 'again')
    expect(bodies.at(-1)).toMatchObject({ reasoning_effort: 'max' })
    await b.c.updateSession(id, { thinking: 'off' })
    await turn(b.c, id, 'quick')
    expect(bodies.at(-1)).toMatchObject({ thinking: { type: 'disabled' } })
    expect(bodies.at(-1).reasoning_effort).toBeUndefined()
  }, 20_000)
})
