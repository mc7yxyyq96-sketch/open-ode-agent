// The limit a model service named when it refused a chat as too long stays with the chat (a reopened chat after a
// restart compacts in time instead of sending one more refused request), and a key the server echoed back in its
// error (often with only the middle hidden) does not reach the chat.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyStreamError, createModel, createSession, forkSession, keptModelLimit, SqliteSessionStore, type AgentEvent, type StreamSettings } from '../src'

type Reply = 'ok' | { status: number; message: string }
const OVERFLOW = { status: 400, message: "This model's maximum context length is 65536 tokens. However, you requested 70210 tokens. Please reduce the length of the messages." }

async function fakeServer(plan: Reply[]) {
  let n = 0
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = JSON.parse(raw || '{}')
      if (!body.stream || JSON.stringify(body.messages ?? []).includes('You are compacting')) {
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          const sc = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
          sc({ role: 'assistant', content: 'Summary.' })
          sc({}, 'stop')
          return res.end(`data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })}\n\ndata: [DONE]\n\n`)
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ id: 's', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'Summary.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }))
      }
      const step = plan[n++] ?? 'ok'
      if (step !== 'ok') {
        res.writeHead(step.status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: step.message, type: 'invalid_request_error' } }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      chunk({ role: 'assistant', content: `Answer ${n}.` })
      chunk({}, 'stop')
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, chats: () => n, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const open: Array<{ close: () => Promise<void> }> = []
afterEach(async () => { while (open.length) await open.pop()!.close() })
const fast: StreamSettings = { baseDelayMs: 5, maxDelayMs: 20, headerTimeoutMs: 3000, chunkTimeoutMs: 3000 }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-limit-kept-'))

async function setup(plan: Reply[]) {
  const srv = await fakeServer(plan)
  open.push(srv)
  const dir = tmp()
  const file = path.join(dir, 'sessions.db')
  const { model } = createModel({ provider: 'deepseek', model: 'deepseek-flash', baseURL: srv.url, env: { DEEPSEEK_API_KEY: 'test' } })
  const make = (store: SqliteSessionStore, sessionId?: string, extra: object = {}) => createSession({ model, cwd: dir, skillDirs: [], stream: fast, systemPrompt: 'x', store, ...(sessionId ? { sessionId } : {}), ...extra })
  return { srv, file, make }
}
const drain = async (g: AsyncGenerator<AgentEvent>) => { const out: AgentEvent[] = []; for await (const e of g) out.push(e); return out }

describe("the model's own limit stays with the chat", () => {
  it('a chat reopened after a restart starts from the limit the model named (and keeps it on disk)', async () => {
    const { file, make } = await setup(['ok', OVERFLOW, 'ok'])
    const first = make(new SqliteSessionStore(file))
    const before = first.contextUsage().window
    expect(before).toBeGreaterThan(65_536)
    await drain(first.send('first'))
    await drain(first.send('second'))
    expect(first.contextUsage().window).toBe(65_536)
    // restart: a new store over the same file, the same chat opened again
    const again = new SqliteSessionStore(file)
    expect(again.get(first.id)!.meta.modelLimit).toEqual({ model: expect.stringMatching(/deepseek-flash$/), tokens: 65_536 })
    expect(make(again, first.id).contextUsage().window).toBe(65_536)
    // a copy of the chat (fork) keeps it too
    const copy = forkSession({ store: again, sessionId: first.id }).meta.id
    expect(make(again, copy).contextUsage().window).toBe(65_536)
    // a new chat with the same model is not affected
    expect(make(again).contextUsage().window).toBe(before)
  })

  it('explicit contextWindow overrides win over a stale kept limit; another model or connection ignores it', async () => {
    const { file, make } = await setup(['ok', OVERFLOW, 'ok'])
    const s = make(new SqliteSessionStore(file))
    await drain(s.send('first'))
    await drain(s.send('second'))
    const again = new SqliteSessionStore(file)
    expect(make(again, s.id).contextUsage().window).toBe(65_536)
    expect(make(again, s.id, { compaction: { contextWindow: 200_000 } }).contextUsage().window).toBe(200_000)
    expect(make(again, s.id, { compaction: { contextWindow: 32_000 } }).contextUsage().window).toBe(32_000)
    const meta = again.get(s.id)!.meta
    expect(keptModelLimit(meta, 'openai/gpt-4.1', 1_000_000)).toBe(1_000_000)
    expect(keptModelLimit({ modelLimit: { model: 'm', tokens: 12 } }, 'm', 128_000)).toBe(128_000) // nonsense ignored
  })
})

describe('a key the server echoed back in its error is hidden', () => {
  const fake = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode })

  it('OpenAI-style partly hidden key, DeepSeek-style tail, dotted tail and a whole key', async () => {
    const a = classifyStreamError(fake(401, 'Incorrect API key provided: sk-proj-ab12****************************wxyz. You can find your API key at the dashboard.'))
    expect(a.problem).toBe('key')
    expect(a.message).toContain('Server said: Incorrect API key provided: [REDACTED]. You can find your API key at the dashboard.')
    expect(a.message).not.toMatch(/ab12|wxyz/)
    const b = classifyStreamError(fake(401, 'Authentication Fails, Your api key: ****1a2b is invalid'))
    expect(b.message).toMatch(/Server said: Authentication Fails, Your api key: \[REDACTED\] is invalid$/)
    const c = classifyStreamError(fake(401, 'invalid key sk-9f3e...c41d'))
    expect(c.message).not.toMatch(/9f3e|c41d/)
    const whole = `sk-${'Ab3'.repeat(12)}`
    const d = classifyStreamError(fake(403, `API key ${whole} is not valid for this model`))
    expect(d.message).not.toContain(whole)
    expect(d.message).toContain('[REDACTED]')
  })

  it('in the chat too, and ordinary words with stars are left alone', async () => {
    const { file, make } = await setup([{ status: 401, message: 'Authentication Fails, Your api key: ****9z8y is invalid' }])
    const events = await drain(make(new SqliteSessionStore(file)).send('hi'))
    const err = events.filter((e): e is Extract<AgentEvent, { type: 'error' }> => e.type === 'error').map((e) => e.message)
    expect(err).toHaveLength(1)
    expect(err[0]).not.toContain('9z8y')
    expect(classifyStreamError(fake(400, 'messages[2] *** bad role ***')).message).toBe('messages[2] *** bad role ***')
    expect(classifyStreamError(fake(400, 'Model ***claude-3-opus*** is deprecated in src/***/index.ts (char*** argv)')).message).toBe('Model ***claude-3-opus*** is deprecated in src/***/index.ts (char*** argv)')
    expect(classifyStreamError(fake(401, 'Invalid keys: AIzaSyA1...9z8y, ghp_12ab...89yz, sk-ab**yz')).message).not.toMatch(/AIza|9z8y|12ab|89yz|sk-ab/)
    expect(classifyStreamError(fake(429, 'Rate limit reached, try again')).message).toBe('Rate limited (429): Rate limit reached, try again')
  })
})
