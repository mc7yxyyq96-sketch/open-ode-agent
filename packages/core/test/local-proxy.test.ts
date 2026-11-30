import net from 'node:net'
import os from 'node:os'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { afterEach, describe, expect, it } from 'vitest'
import { EgressPolicyMatcher, isLoopbackHostHeader, ScriptedMockModel, startLocalProxy, tokenMatches, type LocalProxy, type MockScript } from '../src'

const FAKE_KEY = 'sk-' + 'test' + 'ZyXwVuTsRqPoNmLkJiHg9876'
const FAKE_HOST = 'ci02.' + 'internal'

let proxy: LocalProxy | undefined
afterEach(async () => {
  await proxy?.close()
  proxy = undefined
})

const start = async (o: { record?: LanguageModelV4CallOptions[]; answer?: (prompt: string) => string; restore?: boolean; anthropic?: boolean; baseURL?: string; egress?: EgressPolicyMatcher } = {}) => {
  proxy = await startLocalProxy({
    resolveModel: (name) => {
      const script = { turns: [[{ text: 'echo' }]], ...(o.record ? { record: o.record } : {}) } as MockScript
      const m = new ScriptedMockModel(script)
      // answer with the placeholders the model saw (like a model that repeats them)
      if (o.answer) {
        const orig = m.doGenerate.bind(m)
        m.doGenerate = async (opts) => {
          o.record?.push(opts)
          const r = await orig(opts)
          const prompt = JSON.stringify(opts.prompt)
          return { ...r, content: [{ type: 'text', text: o.answer!(prompt) }] }
        }
      }
      return { model: m, id: `mock/${name ?? 'default'}`, ...(o.baseURL ? { baseURL: o.baseURL } : {}) }
    },
    models: ['mock/scripted'],
    redaction: { secrets: () => [] },
    ...(o.restore === false ? { restorePlaceholders: false } : {}),
    ...(o.anthropic ? { anthropic: true } : {}),
    ...(o.egress ? { egress: o.egress } : {}),
  })
  return proxy
}
const post = (p: LocalProxy, path: string, body: unknown, headers: Record<string, string> = { authorization: `Bearer ${p.token}` }) =>
  fetch(`${p.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

describe('local masking proxy', () => {
  it('listens on 127.0.0.1 only and refuses another host', async () => {
    const p = await start()
    expect(p.url.startsWith('http://127.0.0.1:')).toBe(true)
    await expect(startLocalProxy({ host: '0.0.0.0', resolveModel: () => ({ model: new ScriptedMockModel([]), id: 'x' }) })).rejects.toThrow(/only listens on 127\.0\.0\.1/)
    // a non-loopback address of this machine gets no answer on that port
    const other = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address
    if (other) {
      const reached = await new Promise<boolean>((resolve) => {
        const s = net.connect({ host: other, port: p.port }, () => (s.destroy(), resolve(true)))
        s.on('error', () => resolve(false))
      })
      expect(reached).toBe(false)
    }
  })

  it('needs the random token', async () => {
    const p = await start()
    expect(p.token.length).toBeGreaterThanOrEqual(40)
    expect((await post(p, '/v1/chat/completions', { messages: [{ role: 'user', content: 'hi' }] }, {})).status).toBe(401)
    expect((await post(p, '/v1/chat/completions', { messages: [{ role: 'user', content: 'hi' }] }, { authorization: 'Bearer wrong-token-wrong-token' })).status).toBe(401)
    const ok = await post(p, '/v1/chat/completions', { messages: [{ role: 'user', content: 'hi' }] }, { 'x-api-key': p.token })
    expect(ok.status).toBe(200)
    expect(tokenMatches({ headers: { authorization: `Bearer ${p.token}` } }, p.token)).toBe(true)
    const models = await fetch(`${p.url}/v1/models`, { headers: { authorization: `Bearer ${p.token}` } })
    expect(((await models.json()) as any).data[0].id).toBe('mock/scripted')
  })

  it('refuses a non-loopback Host header (DNS rebinding)', async () => {
    expect(isLoopbackHostHeader('127.0.0.1:1234')).toBe(true)
    expect(isLoopbackHostHeader('localhost')).toBe(true)
    expect(isLoopbackHostHeader('evil.example:1234')).toBe(false)
    const p = await start()
    const status = await new Promise<number>((resolve, reject) => {
      const s = net.connect({ host: '127.0.0.1', port: p.port }, () => {
        s.write(`GET /v1/models HTTP/1.1\r\nHost: evil.example\r\nAuthorization: Bearer ${p.token}\r\nConnection: close\r\n\r\n`)
      })
      let buf = ''
      s.on('data', (d) => (buf += d.toString()))
      s.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(buf)?.[1])))
      s.on('error', reject)
    })
    expect(status).toBe(403)
  })

  it('masks before forwarding and restores placeholders in the answer', async () => {
    const record: LanguageModelV4CallOptions[] = []
    const p = await start({ record, answer: (prompt) => `seen ${/<SECRET_1>/.exec(prompt)?.[0] ?? '-'} and ${/<HOST_1>/.exec(prompt)?.[0] ?? '-'}` })
    const r = await post(p, '/v1/chat/completions', { model: 'scripted', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: `key ${FAKE_KEY} host ${FAKE_HOST}` }] })
    expect(r.status).toBe(200)
    const sent = JSON.stringify(record.map((x) => x.prompt))
    expect(sent).not.toContain(FAKE_KEY)
    expect(sent).not.toContain(FAKE_HOST)
    const j = (await r.json()) as any
    expect(j.object).toBe('chat.completion')
    expect(j.choices[0].message.content).toBe(`seen ${FAKE_KEY} and ${FAKE_HOST}`)
  })

  it('keeps placeholders when restoring is off', async () => {
    const p = await start({ restore: false, answer: (prompt) => /<SECRET_1>/.exec(prompt)?.[0] ?? '-' })
    const j = (await (await post(p, '/v1/chat/completions', { messages: [{ role: 'user', content: `key ${FAKE_KEY}` }] })).json()) as any
    expect(j.choices[0].message.content).toBe('<SECRET_1>')
  })

  it('streams OpenAI chunks', async () => {
    const p = await start()
    const r = await post(p, '/v1/chat/completions', { stream: true, messages: [{ role: 'user', content: 'hi' }] })
    const text = await r.text()
    expect(text).toContain('chat.completion.chunk')
    expect(text.trim().endsWith('data: [DONE]')).toBe(true)
  })

  it('blocks a provider endpoint outside the allowlist', async () => {
    const record: LanguageModelV4CallOptions[] = []
    const egress = new EgressPolicyMatcher({ mode: 'allowlist', allow: ['llm.corp.example'], allowPrivateNetworks: false, allowModelHosts: false })
    const p = await start({ record, baseURL: 'https://203.0.113.7/v1', egress })
    const r = await post(p, '/v1/chat/completions', { messages: [{ role: 'user', content: 'hi' }] })
    expect(r.status).toBe(403)
    expect(((await r.json()) as any).error.message).toMatch(/allowlist/)
    expect(record.length).toBe(0)
  })

  it('serves Anthropic /v1/messages only when switched on', async () => {
    let p = await start()
    expect((await post(p, '/v1/messages', { max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] })).status).toBe(404)
    await p.close()
    p = await start({ anthropic: true, answer: () => 'ok' })
    const j = (await (await post(p, '/v1/messages', { max_tokens: 10, system: 'x', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).json()) as any
    expect(j.type).toBe('message')
    expect(j.content[0].text).toBe('ok')
  })

  it('rejects tools and odd roles without echoing the request', async () => {
    const p = await start()
    const r = await post(p, '/v1/chat/completions', { messages: [{ role: 'tool', content: `secret ${FAKE_KEY}` }] })
    expect(r.status).toBe(400)
    expect(await r.text()).not.toContain(FAKE_KEY)
  })
})
