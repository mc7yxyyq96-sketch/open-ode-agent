import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  backoffDelay,
  classifyStreamError,
  createModel,
  createSession,
  LoopGuard,
  parseRetryAfter,
  RetryBudget,
  ScriptedMockModel,
  stableStringify,
  StreamTimeoutError,
  type AgentEvent,
  type MockStep,
  type StreamSettings,
} from '../src'

/** what the fake provider does with one request */
type Step = 'ok' | 'reset' | 'stall' | 'hang' | { status: number; headers?: Record<string, string> }

/** a local OpenAI-compatible endpoint that misbehaves on cue, so the real SDK error paths are exercised */
async function flakyServer(plan: Step[], answer = 'All good.') {
  let n = 0
  const sockets = new Set<import('node:net').Socket>()
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const step = plan[n++] ?? 'ok'
      if (typeof step === 'object') {
        res.writeHead(step.status, { 'content-type': 'application/json', ...step.headers })
        return res.end(JSON.stringify({ error: { message: `fake ${step.status}`, type: 'error' } }))
      }
      if (step === 'hang') return // never answers: the header timeout has to fire
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: object, finish: string | null = null) =>
        res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      if (step !== 'ok') {
        chunk({ role: 'assistant', content: 'Partial ' })
        chunk({ content: 'answer' })
        if (step === 'reset') setTimeout(() => res.socket?.destroy(), 20)
        return // 'stall': the stream stays open and silent
      }
      chunk({ role: 'assistant', content: answer })
      chunk({}, 'stop')
      res.end(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } })}\n\ndata: [DONE]\n\n`)
    })
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(server.address() as any).port}/v1`
  return {
    url,
    requests: () => n,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy()
        server.close(() => r())
      }),
  }
}

const open: Array<{ close: () => Promise<void> }> = []
afterEach(async () => {
  while (open.length) await open.pop()!.close()
})

const fast: StreamSettings = { baseDelayMs: 5, maxDelayMs: 20, headerTimeoutMs: 2000, chunkTimeoutMs: 2000 }

async function runAgainst(plan: Step[], stream: StreamSettings = fast, signal?: AbortSignal) {
  const srv = await flakyServer(plan)
  open.push(srv)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-resil-'))
  const { model } = createModel({ provider: 'deepseek', model: 'deepseek-flash', baseURL: srv.url, env: { DEEPSEEK_API_KEY: 'test' } })
  const s = createSession({ model, cwd: dir, skillDirs: [], stream })
  const events: AgentEvent[] = []
  for await (const e of s.send('hi', { signal })) events.push(e)
  return { events, srv, session: s }
}
const of = <T extends AgentEvent['type']>(events: AgentEvent[], t: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === t)

describe('stream retries (fake provider over HTTP)', () => {
  it('retries a dropped connection, a 429 and a 503, then finishes normally', async () => {
    const { events, srv, session } = await runAgainst(['reset', { status: 429, headers: { 'retry-after-ms': '15' } }, { status: 503 }, 'ok'])
    expect(srv.requests()).toBe(4)
    const retries = of(events, 'stream.retry')
    expect(retries.map((r) => [r.attempt, r.kind, r.status, r.discarded])).toEqual([
      [1, 'network', undefined, true],
      [2, 'rate_limit', 429, false],
      [3, 'server', 503, false],
    ])
    expect(retries[1].delayMs).toBe(15) // the server's retry-after-ms wins over backoff
    expect(retries.every((r) => r.maxAttempts === 4)).toBe(true)
    expect(of(events, 'stream.recovered')).toEqual([{ type: 'stream.recovered', attempts: 3 }])
    expect(of(events, 'error')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    // the half-streamed attempt never reaches history: only the final answer is stored
    const asst = session.messages().filter((m) => m.role === 'assistant')
    expect(asst).toHaveLength(1)
    expect(JSON.stringify(asst[0].content)).toContain('All good.')
    expect(JSON.stringify(asst[0].content)).not.toContain('Partial')
    expect(of(events, 'message.done').map((e) => e.text)).toEqual(['All good.'])
  })

  it('does not retry a 400 and reports it once', async () => {
    const { events, srv } = await runAgainst([{ status: 400 }])
    expect(srv.requests()).toBe(1)
    expect(of(events, 'stream.retry')).toEqual([])
    expect(of(events, 'error').map((e) => e.message)).toEqual(['fake 400'])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
  })

  it('gives up after maxRetries and says so', async () => {
    const { events, srv } = await runAgainst([{ status: 502 }, { status: 502 }, { status: 502 }], { ...fast, maxRetries: 2 })
    expect(srv.requests()).toBe(3)
    expect(of(events, 'stream.retry')).toHaveLength(2)
    expect(of(events, 'error')[0].message).toMatch(/Server error \(502\).*gave up after 2 retries/)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
  })

  it('maxRetries 0 turns retrying off', async () => {
    const { events, srv } = await runAgainst([{ status: 503 }], { ...fast, maxRetries: 0 })
    expect(srv.requests()).toBe(1)
    expect(of(events, 'stream.retry')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
  })

  it('a session-wide budget stops retry storms', async () => {
    const { events, srv } = await runAgainst([{ status: 500 }, { status: 500 }, { status: 500 }, 'ok'], { ...fast, retryBudget: 2, retryWindowMs: 60_000 })
    expect(srv.requests()).toBe(3)
    expect(of(events, 'stream.retry')).toHaveLength(2)
    expect(of(events, 'error')[0].message).toMatch(/gave up after 2 retries/)
  })

  it('times out a stream that goes quiet mid-answer and retries it', async () => {
    const t0 = Date.now()
    const { events, srv } = await runAgainst(['stall', 'ok'], { ...fast, chunkTimeoutMs: 150 })
    expect(srv.requests()).toBe(2)
    const [r] = of(events, 'stream.retry')
    expect(r).toMatchObject({ kind: 'timeout', discarded: true })
    expect(r.message).toMatch(/went quiet/)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(Date.now() - t0).toBeLessThan(1500)
  })

  it('times out a request that never answers (header timeout)', async () => {
    const { events, srv } = await runAgainst(['hang', 'ok'], { ...fast, headerTimeoutMs: 150 })
    expect(srv.requests()).toBe(2)
    expect(of(events, 'stream.retry')[0]).toMatchObject({ kind: 'timeout', discarded: false })
    expect(of(events, 'stream.retry')[0].message).toMatch(/No response/)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('stopping during the backoff wait ends the turn as aborted, without another request', async () => {
    const ac = new AbortController()
    const srvPlan: Step[] = [{ status: 503 }, 'ok']
    const p = runAgainst(srvPlan, { ...fast, baseDelayMs: 5000, maxDelayMs: 5000 }, ac.signal)
    setTimeout(() => ac.abort(), 300)
    const t0 = Date.now()
    const { events, srv } = await p
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(srv.requests()).toBe(1)
    expect(of(events, 'stream.retry')).toHaveLength(1)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'aborted' })
  })
})

describe('error classification', () => {
  const api = (statusCode: number, responseHeaders?: Record<string, string>) => Object.assign(new Error(`status ${statusCode}`), { statusCode, responseHeaders })
  it('sorts provider failures into retryable kinds', () => {
    expect(classifyStreamError(api(429, { 'retry-after': '3' }))).toMatchObject({ retryable: true, kind: 'rate_limit', retryAfterMs: 3000 })
    expect(classifyStreamError(api(500))).toMatchObject({ retryable: true, kind: 'server' })
    expect(classifyStreamError(api(529))).toMatchObject({ retryable: true, kind: 'server' })
    expect(classifyStreamError(api(408))).toMatchObject({ retryable: true })
    for (const s of [400, 401, 403, 404, 422, 426]) expect(classifyStreamError(api(s)).retryable).toBe(false)
    // AI_RetryError wraps the last attempt
    expect(classifyStreamError(Object.assign(new Error('retries failed'), { lastError: api(503) }))).toMatchObject({ kind: 'server', status: 503 })
    // a 200 whose body broke off: network, from the socket error deep in the cause chain
    const broken = Object.assign(new Error('Failed to process successful response'), { statusCode: 200, cause: Object.assign(new TypeError('terminated'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) }) })
    expect(classifyStreamError(broken)).toMatchObject({ retryable: true, kind: 'network', message: 'Connection dropped (UND_ERR_SOCKET)' })
    expect(classifyStreamError(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).toMatchObject({ kind: 'network' })
    expect(classifyStreamError(new TypeError('fetch failed'))).toMatchObject({ kind: 'network' })
    expect(classifyStreamError(new StreamTimeoutError('chunk', 5000))).toMatchObject({ kind: 'timeout' })
    expect(classifyStreamError(new Error('Invalid tool input'))).toMatchObject({ retryable: false })
  })

  it('extracts real upstream message / HTML hint from responseBody on generic SDK errors and redacts secrets', () => {
    const secret = 'sk-ant-api03-1234567890abcdefghijklmnop'
    const jsonRelay = Object.assign(new Error('Failed to process error response'), {
      statusCode: 403,
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: JSON.stringify({ code: 'forbidden', message: `Key ${secret} lacks model access` }),
    })
    const c1 = classifyStreamError(jsonRelay)
    expect(c1).toEqual({ retryable: false, status: 403, message: 'Key [REDACTED] lacks model access' })
    expect(c1.message).not.toContain(secret)

    const msgRelay = Object.assign(new Error(''), {
      statusCode: 429,
      responseBody: JSON.stringify({ code: 429, msg: 'Too many concurrent requests' }),
    })
    expect(classifyStreamError(msgRelay)).toMatchObject({
      retryable: true,
      kind: 'rate_limit',
      status: 429,
      message: 'Rate limited (429): Too many concurrent requests',
    })

    const htmlErr = Object.assign(new Error('Failed to process error response'), {
      statusCode: 404,
      responseHeaders: { 'content-type': 'text/html; charset=utf-8' },
      responseBody: '<!doctype html><html><head><title>Console</title></head><body>login</body></html>',
    })
    expect(classifyStreamError(htmlErr)).toEqual({
      retryable: false,
      status: 404,
      message: 'HTTP 404 (HTML page instead of JSON API — check /v1 in Base URL)',
    })
  })

  it('reads Retry-After in seconds, HTTP dates and retry-after-ms', () => {
    expect(parseRetryAfter({ 'Retry-After': '2' })).toBe(2000)
    expect(parseRetryAfter({ 'retry-after-ms': '250', 'retry-after': '9' })).toBe(250)
    expect(parseRetryAfter({ 'retry-after': new Date(10_000 + 4000).toUTCString() }, 10_000)).toBeGreaterThanOrEqual(3000)
    expect(parseRetryAfter({ 'retry-after': 'soon' })).toBeUndefined()
    expect(parseRetryAfter(undefined)).toBeUndefined()
  })

  it('backs off exponentially with jitter, capped, and honours (but caps) Retry-After', () => {
    const s = { baseDelayMs: 1000, maxDelayMs: 30_000 }
    expect(backoffDelay(1, {}, s, () => 0.5)).toBe(1000)
    expect(backoffDelay(3, {}, s, () => 0.5)).toBe(4000)
    expect(backoffDelay(3, {}, s, () => 0)).toBe(3000)
    expect(backoffDelay(3, {}, s, () => 1)).toBe(5000)
    expect(backoffDelay(10, {}, s, () => 1)).toBe(30_000)
    expect(backoffDelay(1, { retryAfterMs: 7000 }, s)).toBe(7000)
    expect(backoffDelay(1, { retryAfterMs: 600_000 }, s)).toBe(60_000)
  })

  it('the retry budget slides', () => {
    let t = 0
    const b = new RetryBudget(2, 1000, () => t)
    expect([b.take(), b.take(), b.take()]).toEqual([true, true, false])
    t = 1001
    expect(b.take()).toBe(true)
  })
})

describe('loop guard', () => {
  it('counts identical call + identical result, and resets when the result changes', () => {
    const g = new LoopGuard({ warnAt: 3, stopAt: 4 })
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(stableStringify({ a: [1, { c: 3, d: 2 }], b: 1 }))
    expect(g.record('Read', { a: 1, b: 2 }, 'x').action).toBe('ok')
    expect(g.record('Read', { b: 2, a: 1 }, 'x').action).toBe('ok')
    expect(g.record('Read', { a: 1, b: 2 }, 'x')).toEqual({ action: 'warn', count: 3 })
    expect(g.record('Read', { a: 1, b: 2 }, 'changed').action).toBe('ok')
    expect(g.record('Read', { a: 1, b: 3 }, 'changed').action).toBe('ok')
    for (let i = 0; i < 2; i++) g.record('Bash', { command: 'make' }, 'fail')
    expect(g.record('Bash', { command: 'make' }, 'fail').action).toBe('warn')
    expect(g.record('Bash', { command: 'make' }, 'fail')).toEqual({ action: 'stop', count: 4 })
  })

  const looping = (n: number): MockStep[] => [
    ...Array.from({ length: n }, () => ({ text: 'Checking again.', toolCalls: [{ name: 'Grep', input: { pattern: 'NEEDLE', path: '.' } }] })),
    { text: 'Gave up.' },
  ]

  it('warns the model at 3 and stops the turn at 5 identical calls', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-loop-'))
    fs.writeFileSync(path.join(dir, 'a.txt'), 'nothing here\n')
    const s = createSession({ model: new ScriptedMockModel(looping(8)), cwd: dir, skillDirs: [], mode: 'auto' })
    const events: AgentEvent[] = []
    for await (const e of s.send('find NEEDLE')) events.push(e)
    expect(of(events, 'tool.call')).toHaveLength(5)
    expect(of(events, 'loop.detected').map((e) => [e.action, e.count])).toEqual([
      ['warned', 3],
      ['warned', 4],
      ['stopped', 5],
    ])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'loop' })
    // the warning travels to the model inside the tool result; the 5th result is still stored so history stays valid
    const toolMsgs = s.messages().filter((m) => m.role === 'tool')
    expect(toolMsgs).toHaveLength(5)
    expect(JSON.stringify(toolMsgs[2].content)).toContain('[loop guard]')
    expect(JSON.stringify(toolMsgs[1].content)).not.toContain('[loop guard]')
  })

  it('can be tuned or turned off, and starts fresh each turn', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-loop-'))
    const off = createSession({ model: new ScriptedMockModel(looping(6)), cwd: dir, skillDirs: [], mode: 'auto', loopGuard: false })
    const a: AgentEvent[] = []
    for await (const e of off.send('find NEEDLE')) a.push(e)
    expect(of(a, 'loop.detected')).toEqual([])
    expect(a.at(-1)).toEqual({ type: 'done', reason: 'stop' })

    const tuned = createSession({
      model: new ScriptedMockModel({ turns: [looping(2), looping(2)] }),
      cwd: dir,
      skillDirs: [],
      mode: 'auto',
      loopGuard: { warnAt: 2, stopAt: 3 },
    })
    for (const turn of [0, 1]) {
      const ev: AgentEvent[] = []
      for await (const e of tuned.send(`turn ${turn}`)) ev.push(e)
      expect(of(ev, 'loop.detected').map((e) => e.action)).toEqual(['warned'])
      expect(ev.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    }
  })
})
