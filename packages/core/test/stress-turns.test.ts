// BL-341a: stress tests for the turn loop — abort at every event, abandoned streams, retry storms, tool output extremes.
// The invariant under test: whatever happens, the stored history never keeps a tool call without a result (every
// provider answers that with a 400), the run marker is cleared, the turn ends with exactly one `done`, and the chat
// still works on the next message.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider'
import type { ModelMessage } from 'ai'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, defineTool, MemorySessionStore, orphanToolCalls, ScriptedMockModel, type AgentEvent, type MockStep } from '../src'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** counts timers still pending, so a leak after an aborted turn shows */
const timers = () => (process.getActiveResourcesInfo?.() ?? []).filter((r) => r === 'Timeout').length

/** an extra tool that takes `ms`, ends early when the turn is aborted, and returns `size` bytes */
const slow = defineTool({
  name: 'Slow',
  description: 'waits',
  inputSchema: z.object({ ms: z.number().default(5), size: z.number().default(10) }),
  kind: 'read',
  subject: () => ({ kind: 'read', tool: 'Slow', summary: 'slow' }) as never,
  async execute(input, ctx) {
    await new Promise<void>((r) => {
      const t = setTimeout(r, input.ms)
      ctx.signal?.addEventListener('abort', () => (clearTimeout(t), r()), { once: true })
    })
    return { output: 'x'.repeat(input.size) }
  },
})

const script: MockStep[][] = [
  [
    { text: 'looking around', toolCalls: [{ name: 'Slow', input: { ms: 5 } }, { name: 'Slow', input: { ms: 15 } }, { name: 'Slow', input: { ms: 1 } }] },
    { text: 'one more', toolCalls: [{ name: 'Slow', input: { ms: 5 } }] },
    { text: 'all done' },
  ],
  [{ text: 'second answer' }],
]

function open(model: LanguageModelV4, store = new MemorySessionStore(), extra: Record<string, unknown> = {}) {
  const s = createSession({ model, cwd: tmp(), skillDirs: [], store, sessionId: 's', permissionMode: 'bypassPermissions', extraTools: [slow], stream: { baseDelayMs: 1, maxDelayMs: 4 }, ...extra } as never)
  return { s, store }
}

const assistantMsgs = (store: MemorySessionStore) => store.get('s')!.messages.filter((m) => m.role === 'assistant')
/** every tool call is answered by exactly one result, in order, and no result is without a call */
function assertPaired(messages: readonly ModelMessage[]) {
  const open = new Set<string>()
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      expect(open.size, 'a new assistant message while calls are unanswered').toBe(0)
      for (const p of m.content) if (p.type === 'tool-call') open.add(p.toolCallId)
    } else if (m.role === 'tool') {
      for (const p of m.content) if (p.type === 'tool-result') expect(open.delete(p.toolCallId), `result ${p.toolCallId} without a call`).toBe(true)
    } else if (m.role === 'user') expect(open.size, 'a user message while calls are unanswered').toBe(0)
  }
  return open.size === 0
}
const drain = async (g: AsyncGenerator<AgentEvent>) => {
  const out: AgentEvent[] = []
  for await (const e of g) out.push(e)
  return out
}

describe('abort at every event of a scripted multi-tool turn', () => {
  it('leaves paired history, one done event, no marker, and a working chat', async () => {
    // a dry run to count the events
    const dry = open(new ScriptedMockModel({ turns: script }))
    const total = (await drain(dry.s.send('go'))).length
    expect(total).toBeGreaterThan(20)
    const before = timers()
    for (let k = 0; k < total; k++) {
      const { s, store } = open(new ScriptedMockModel({ turns: script }))
      const ac = new AbortController()
      let n = 0
      const events: AgentEvent[] = []
      for await (const e of s.send('go', { signal: ac.signal })) {
        events.push(e)
        if (n++ === k) ac.abort()
      }
      const dones = events.filter((e) => e.type === 'done')
      expect(dones, `k=${k}`).toHaveLength(1)
      expect(events[events.length - 1]!.type, `k=${k}`).toBe('done')
      expect(assertPaired(store.get('s')!.messages), `k=${k}`).toBe(true)
      expect(orphanToolCalls(store.get('s')!.messages), `k=${k}`).toEqual([])
      expect(store.get('s')!.meta.run, `k=${k}`).toBeUndefined()
      expect(s.interrupted(), `k=${k}`).toBeUndefined()
      // the chat is still usable after an abort
      const next = await drain(s.send('again'))
      expect(next[next.length - 1], `k=${k}`).toMatchObject({ type: 'done' })
      expect(assertPaired(store.get('s')!.messages), `k=${k} after next`).toBe(true)
    }
    expect(timers() - before).toBeLessThanOrEqual(2)
  }, 60_000)

  it('aborting twice and aborting before the turn starts are harmless', async () => {
    const { s, store } = open(new ScriptedMockModel({ turns: script }))
    const ac = new AbortController()
    ac.abort()
    ac.abort()
    const events = await drain(s.send('go', { signal: ac.signal }))
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(assertPaired(store.get('s')!.messages)).toBe(true)
    expect(store.get('s')!.meta.run).toBeUndefined()
    const next = await drain(s.send('hello'))
    expect(next[next.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
  })
})

describe('a consumer that walks away mid-turn (generator.return)', () => {
  it('clears the marker and the next message repairs any orphan tool call', async () => {
    const dry = open(new ScriptedMockModel({ turns: script }))
    const total = (await drain(dry.s.send('go'))).length
    for (let k = 0; k < total; k += 2) {
      const { s, store } = open(new ScriptedMockModel({ turns: script }))
      const g = s.send('go')
      for (let i = 0; i <= k; i++) {
        const r = await g.next()
        if (r.done) break
      }
      await g.return(undefined)
      expect(store.get('s')!.meta.run, `k=${k}`).toBeUndefined()
      // a new turn can start right away (the old one is not "still running")
      const next = await drain(s.send('again'))
      expect(next[next.length - 1], `k=${k}`).toMatchObject({ type: 'done' })
      expect(assertPaired(store.get('s')!.messages), `k=${k} after next`).toBe(true)
    }
  }, 60_000)

  it('refuses a second turn while one is running', async () => {
    const { s } = open(new ScriptedMockModel({ turns: script }))
    const g = s.send('go')
    await g.next()
    await expect(s.send('second').next()).rejects.toThrow(/already running/)
    await g.return(undefined)
  })
})

/** wraps a model: per request number it can fail before the stream, break the stream after `after` parts, or hang until aborted */
type Fault = 'ok' | { status: number } | { breakAfter: number } | 'hang'
class FlakyModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const
  readonly provider = 'flaky'
  readonly modelId = 'flaky'
  readonly supportedUrls = {}
  requests = 0
  constructor(private inner: ScriptedMockModel, private plan: Fault[]) {}
  doGenerate(o: LanguageModelV4CallOptions) {
    return this.inner.doGenerate(o)
  }
  async doStream(o: LanguageModelV4CallOptions) {
    const fault = this.plan[this.requests++] ?? 'ok'
    if (typeof fault === 'object' && 'status' in fault) throw Object.assign(new Error(`HTTP ${fault.status}`), { statusCode: fault.status, isRetryable: fault.status >= 500 || fault.status === 429 })
    if (fault === 'hang')
      return {
        stream: new ReadableStream({
          start(c) {
            o.abortSignal?.addEventListener('abort', () => c.error(o.abortSignal!.reason ?? new Error('aborted')), { once: true })
          },
        }),
      }
    const { stream } = await this.inner.doStream(o)
    if (typeof fault === 'object' && 'breakAfter' in fault) {
      let n = 0
      const limit = fault.breakAfter
      const reader = stream.getReader()
      return {
        stream: new ReadableStream({
          async pull(c) {
            if (n++ >= limit) return c.error(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
            const r = await reader.read()
            if (r.done) c.close()
            else c.enqueue(r.value)
          },
        }),
      }
    }
    return { stream }
  }
}

describe('retry storms', () => {
  it('recovers from every combination of early errors and broken streams, and stores each answer once', async () => {
    const faults: Fault[] = ['ok', { status: 503 }, { status: 429 }, { breakAfter: 0 }, { breakAfter: 3 }, { breakAfter: 7 }]
    let cases = 0
    for (const a of faults) {
      for (const b of faults) {
        for (const c of faults) {
          cases++
          const model = new FlakyModel(new ScriptedMockModel({ turns: script }), [a, b, c])
          const { s, store } = open(model, undefined, { stream: { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 3 } })
          const events = await drain(s.send('go'))
          const label = JSON.stringify([a, b, c])
          // at most 3 failures in a row with 3 retries: always recovers
          expect(events[events.length - 1], label).toMatchObject({ type: 'done', reason: 'stop' })
          expect(assertPaired(store.get('s')!.messages), label).toBe(true)
          // each scripted step is stored exactly once, never a half answer from a failed attempt
          const texts = assistantMsgs(store).map((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'text').map((p: any) => p.text).join('') : m.content))
          expect(texts, label).toEqual(['looking around', 'one more', 'all done'])
          expect(events.filter((e) => e.type === 'tool.call'), label).toHaveLength(4)
          expect(events.filter((e) => e.type === 'tool.result'), label).toHaveLength(4)
          const recovered = events.filter((e) => e.type === 'stream.retry').length
          expect(recovered, label).toBe([a, b, c].filter((f) => f !== 'ok').length)
        }
      }
    }
    expect(cases).toBe(216)
  }, 120_000)

  it('gives up with one error + done(error) when failures outlast the retries, history stays valid, chat works afterwards', async () => {
    const model = new FlakyModel(new ScriptedMockModel({ turns: script }), [{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }])
    const { s, store } = open(model, undefined, { stream: { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 2 } })
    const events = await drain(s.send('go'))
    expect(events.filter((e) => e.type === 'error')).toHaveLength(1)
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'error' })
    expect(model.requests).toBe(3)
    expect(assertPaired(store.get('s')!.messages)).toBe(true)
    // BL-301b: a retryable give-up keeps a `model` marker so the chat offers "Continue"; the next turn clears it
    expect(store.get('s')!.meta.run).toMatchObject({ cause: 'model', pending: [] })
    const next = await drain(s.send('again')) // the plan is exhausted: requests succeed now
    expect(next[next.length - 1]).toMatchObject({ type: 'done' })
    expect(store.get('s')!.meta.run).toBeUndefined()
  })

  it('a non-retryable error is reported at once (no retries)', async () => {
    const model = new FlakyModel(new ScriptedMockModel({ turns: script }), [{ status: 400 }])
    const { s } = open(model)
    const events = await drain(s.send('go'))
    expect(events.filter((e) => e.type === 'stream.retry')).toHaveLength(0)
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'error' })
    expect(model.requests).toBe(1)
  })

  it('abort during a retry wait and during a hung stream ends the turn promptly', async () => {
    for (const plan of [[{ status: 503 }, 'ok'], ['hang']] as Fault[][]) {
      const model = new FlakyModel(new ScriptedMockModel({ turns: script }), plan)
      const { s, store } = open(model, undefined, { stream: { baseDelayMs: 5000, maxDelayMs: 5000, maxRetries: 3, headerTimeoutMs: 60_000, chunkTimeoutMs: 60_000 } })
      const ac = new AbortController()
      const t0 = Date.now()
      const out: AgentEvent[] = []
      // the user presses stop shortly after the turn starts: while waiting to retry, or while the stream hangs
      setTimeout(() => ac.abort(), 60)
      for await (const e of s.send('go', { signal: ac.signal })) out.push(e)
      expect(Date.now() - t0).toBeLessThan(3000)
      expect(out[out.length - 1]).toMatchObject({ type: 'done' })
      expect(assertPaired(store.get('s')!.messages)).toBe(true)
    }
  }, 20_000)
})

describe('tool output extremes', () => {
  it.each([
    ['empty', 0],
    ['one byte', 1],
    ['3 MB', 3_000_000],
  ])('%s output is stored, paired and the turn finishes', async (_n, size) => {
    const steps: MockStep[][] = [[{ toolCalls: [{ name: 'Slow', input: { ms: 1, size } }] }, { text: 'ok' }]]
    const { s, store } = open(new ScriptedMockModel({ turns: steps }))
    const events = await drain(s.send('go'))
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    expect(assertPaired(store.get('s')!.messages)).toBe(true)
    const results = events.filter((e): e is Extract<AgentEvent, { type: 'tool.result' }> => e.type === 'tool.result')
    expect(results).toHaveLength(1)
    expect(results[0]!.isError).toBe(false)
  }, 30_000)

  it('odd characters (NUL, lone surrogates, huge single line) survive the store round trip', async () => {
    const weird = defineTool({
      name: 'Weird',
      description: 'odd output',
      inputSchema: z.object({}),
      kind: 'read',
      subject: () => ({ kind: 'read', tool: 'Weird', summary: 'weird' }) as never,
      async execute() {
        return { output: `a\u0000b\ud800c\u2028${'é'.repeat(50_000)}` }
      },
    })
    const steps: MockStep[][] = [[{ toolCalls: [{ name: 'Weird', input: {} }] }, { text: 'ok' }]]
    const { s, store } = open(new ScriptedMockModel({ turns: steps }), undefined, { extraTools: [weird] })
    const events = await drain(s.send('go'))
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    expect(assertPaired(store.get('s')!.messages)).toBe(true)
  })

  it('a tool that throws, a tool with bad input and an unknown tool each answer their call', async () => {
    const boom = defineTool({
      name: 'Boom',
      description: 'throws',
      inputSchema: z.object({ n: z.number() }),
      kind: 'read',
      subject: () => ({ kind: 'read', tool: 'Boom', summary: 'boom' }) as never,
      async execute() {
        throw new Error('kaboom')
      },
    })
    const steps: MockStep[][] = [[{ toolCalls: [{ name: 'Boom', input: { n: 1 } }, { name: 'Boom', input: { n: 'x' } }, { name: 'Nope', input: {} }] }, { text: 'ok' }]]
    const { s, store } = open(new ScriptedMockModel({ turns: steps }), undefined, { extraTools: [boom] })
    const events = await drain(s.send('go'))
    expect(events[events.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    expect(assertPaired(store.get('s')!.messages)).toBe(true)
    const r = events.filter((e): e is Extract<AgentEvent, { type: 'tool.result' }> => e.type === 'tool.result')
    expect(r.map((x) => x.isError)).toEqual([true, true, true])
  })
})

describe('abort during compaction', () => {
  it('an abort while the context is being summarised leaves the history valid and the chat usable', async () => {
    for (const delay of [0, 1, 3, 8]) {
      const long: MockStep[][] = [[{ text: 'a '.repeat(2000), toolCalls: [{ name: 'Slow', input: { ms: 1 } }] }, { text: 'done' }], [{ text: 'again' }]]
      const model = new ScriptedMockModel({ turns: long, summary: 'short summary' }, { chunkDelayMs: 1 })
      const { s, store } = open(model, undefined, { compaction: { auto: true, threshold: 0.0001 }, contextWindow: 1000 })
      const ac = new AbortController()
      setTimeout(() => ac.abort(), delay)
      const events = await drain(s.send('go', { signal: ac.signal }))
      expect(events[events.length - 1], `delay ${delay}`).toMatchObject({ type: 'done' })
      expect(assertPaired(store.get('s')!.messages), `delay ${delay}`).toBe(true)
      expect(store.get('s')!.meta.run).toBeUndefined()
      const next = await drain(s.send('again'))
      expect(next[next.length - 1]).toMatchObject({ type: 'done' })
      expect(assertPaired(store.get('s')!.messages), `delay ${delay} after`).toBe(true)
    }
  }, 30_000)
})

describe('many sessions at once with random faults and aborts (seeded)', () => {
  it('40 concurrent turns all end with one done and a paired history', async () => {
    let a = 20261105
    const rnd = () => ((a = (Math.imul(a ^ (a >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 4294967296)
    const faults: Fault[] = ['ok', 'ok', { status: 503 }, { breakAfter: 2 }, { breakAfter: 9 }]
    const runs = Array.from({ length: 40 }, async (_x, i) => {
      const plan = Array.from({ length: 3 }, () => faults[Math.floor(rnd() * faults.length)]!)
      const abortAt = rnd() < 0.5 ? Math.floor(rnd() * 40) : -1
      const { s, store } = open(new FlakyModel(new ScriptedMockModel({ turns: script }), plan), undefined, { stream: { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 3 } })
      const ac = new AbortController()
      let n = 0
      const events: AgentEvent[] = []
      for await (const e of s.send('go', { signal: ac.signal })) {
        events.push(e)
        if (n++ === abortAt) ac.abort()
      }
      const label = `run ${i} plan ${JSON.stringify(plan)} abort ${abortAt}`
      expect(events.filter((e) => e.type === 'done'), label).toHaveLength(1)
      expect(assertPaired(store.get('s')!.messages), label).toBe(true)
      expect(store.get('s')!.meta.run, label).toBeUndefined()
    })
    await Promise.all(runs)
  }, 60_000)
})
