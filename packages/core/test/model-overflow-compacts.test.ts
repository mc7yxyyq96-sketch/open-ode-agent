// A refused model request says what to do (context too long, out of credit, key not accepted), and a chat that grew
// longer than the model takes is compacted once and the step sent again instead of failing every message after.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyStreamError, createModel, createSession, type AgentEvent, type StreamSettings } from '../src'

type Reply = 'ok' | { status: number; message: string; code?: string }
const OVERFLOW = { status: 400, message: "This model's maximum context length is 65536 tokens. However, you requested 70210 tokens (70210 in the messages, 0 in the completion). Please reduce the length of the messages or completion.", code: 'invalid_request_error' }

/** a local OpenAI-compatible endpoint: streamed chat calls follow `plan`; a non-streamed call (the compaction summary) answers a summary */
async function fakeServer(plan: Reply[]) {
  let n = 0
  const bodies: any[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = JSON.parse(raw || '{}')
      bodies.push(body)
      if (!body.stream || JSON.stringify(body.messages ?? []).includes('You are compacting')) {
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          const sc = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
          sc({ role: 'assistant', content: 'Summary: we talked about apples.' })
          sc({}, 'stop')
          return res.end(`data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [], usage: { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 } })}\n\ndata: [DONE]\n\n`)
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ id: 's', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'Summary: we talked about apples.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 } }))
      }
      const step = plan[n++] ?? 'ok'
      if (step !== 'ok') {
        res.writeHead(step.status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: step.message, type: 'invalid_request_error', ...(step.code ? { code: step.code } : {}) } }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      chunk({ role: 'assistant', content: `Answer ${n}.` })
      chunk({}, 'stop')
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, chats: () => n, bodies, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const open: Array<{ close: () => Promise<void> }> = []
afterEach(async () => { while (open.length) await open.pop()!.close() })
const fast: StreamSettings = { baseDelayMs: 5, maxDelayMs: 20, headerTimeoutMs: 3000, chunkTimeoutMs: 3000 }
const of = <T extends AgentEvent['type']>(events: AgentEvent[], t: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === t)

async function chat(plan: Reply[], sends: string[], compaction?: { auto?: boolean }) {
  const srv = await fakeServer(plan)
  open.push(srv)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-overflow-'))
  const { model } = createModel({ provider: 'deepseek', model: 'deepseek-flash', baseURL: srv.url, env: { DEEPSEEK_API_KEY: 'test' } })
  const s = createSession({ model, cwd: dir, skillDirs: [], stream: fast, systemPrompt: 'x', ...(compaction ? { compaction } : {}) })
  let events: AgentEvent[] = []
  for (const text of sends) {
    events = []
    for await (const e of s.send(text)) events.push(e)
  }
  return { events, srv, s }
}

describe('a chat longer than the model takes', () => {
  it('is compacted once and the step sent again; the model limit becomes the session context length', async () => {
    const { events, srv, s } = await chat(['ok', OVERFLOW, 'ok'], ['first', 'second'])
    expect(srv.chats()).toBe(3)
    expect(of(events, 'context.compacting').map((e) => e.reason)).toEqual(['auto'])
    expect(of(events, 'context.compacted')).toHaveLength(1)
    expect(of(events, 'error')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(of(events, 'message.done').map((e) => e.text)).toEqual(['Answer 3.'])
    // the step sent again carries the summary and the new message, not the old turns
    const last = JSON.stringify(srv.bodies.at(-1).messages)
    expect(last).toContain('we talked about apples')
    expect(last).toContain('second')
    expect(last).not.toContain('Answer 1.')
    expect(s.contextUsage().window).toBe(65_536) // later turns compact before they hit the model's limit
  })

  it('says plainly what to do when compacting did not make it fit (no endless loop)', async () => {
    const { events, srv } = await chat(['ok', OVERFLOW, OVERFLOW, 'ok'], ['first', 'second'])
    expect(srv.chats()).toBe(3)
    const err = of(events, 'error').map((e) => e.message)
    expect(err).toHaveLength(1)
    expect(err[0]).toMatch(/^This chat is longer than the model can read at once \(its limit is 65,536 tokens\) \(400\)\. Server said: This model's maximum context length/)
    expect(err[0]).toContain('Compacted the earlier part of the chat and it still did not fit')
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
  })

  it('with automatic compaction off it is not compacted and the error says /compact', async () => {
    const { events, srv } = await chat(['ok', OVERFLOW], ['first', 'second'], { auto: false })
    expect(srv.chats()).toBe(2)
    expect(of(events, 'context.compacting')).toEqual([])
    expect(of(events, 'error')[0].message).toContain('Automatic compaction is off: run /compact')
  })
})

describe('refused requests say what is wrong', () => {
  it('out of credit (DeepSeek 402, OpenAI 429 insufficient_quota) is not retried and says to top up', async () => {
    const a = await chat([{ status: 402, message: 'Insufficient Balance' }], ['hi'])
    expect(a.srv.chats()).toBe(1)
    expect(of(a.events, 'error')[0].message).toBe('The model account has run out of credit or quota (402). Top it up with the provider, or pick another model. Server said: Insufficient Balance')
    const b = await chat([{ status: 429, message: 'You exceeded your current quota, please check your plan and billing details.', code: 'insufficient_quota' }, 'ok'], ['hi'])
    expect(b.srv.chats()).toBe(1) // waiting does not bring credit back
    expect(of(b.events, 'stream.retry')).toEqual([])
    expect(of(b.events, 'error')[0].message).toMatch(/^The model account has run out of credit or quota \(429\)/)
  })

  it('a key that is not accepted points to Connections; a plain 400 / 429 stay as before', async () => {
    const a = await chat([{ status: 401, message: 'Authentication Fails, Your api key is invalid' }], ['hi'])
    expect(of(a.events, 'error')[0].message).toBe('The model service did not accept the API key (401): it may be wrong, expired or for another service. Check the key of this connection in Connections. Server said: Authentication Fails, Your api key is invalid')
    const fake = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode })
    expect(classifyStreamError(fake(400, 'messages[3]: bad role'))).toEqual({ retryable: false, status: 400, message: 'messages[3]: bad role' })
    expect(classifyStreamError(fake(429, 'Rate limit reached')).retryable).toBe(true)
    expect(classifyStreamError(fake(500, 'maximum context length is 8192')).retryable).toBe(true)
    const anth = classifyStreamError(fake(400, 'prompt is too long: 210012 tokens > 200000 maximum'))
    expect([anth.problem, anth.limit]).toEqual(['context', 200000])
    const gem = classifyStreamError(fake(400, 'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).'))
    expect([gem.problem, gem.limit]).toEqual(['context', 1048576])
    // Transient per-minute RPM/TPM 429 stays retryable instead of aborting as out-of-credit
    const rpm429 = classifyStreamError(fake(429, 'You exceeded your current quota of 60 requests per minute, please retry after 12s'))
    expect(rpm429).toMatchObject({ retryable: true, kind: 'rate_limit', status: 429 })
    expect(rpm429.problem).toBeUndefined()
    // Output/TPM figures inside overflow text do not poison the parsed context-window limit
    const tpm400 = classifyStreamError(fake(400, 'Request too large: input is too long for tier (token limit: 4000 TPM)'))
    expect([tpm400.problem, tpm400.limit]).toEqual(['context', undefined])
  })
})
