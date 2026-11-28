// BL-301b: model-crash retry. When the normal retries run out in the middle of a turn that already did work, the turn
// waits longer for the connection (resume waits) and redoes the step; if it still fails, the chat keeps a `model` marker
// so the desktop / CLI offer "Continue", and the next message tells the model what happened.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, dismissInterrupted, INTERRUPTED_NOTE, interruptedRun, MemorySessionStore, MODEL_DROPPED_NOTE, ScriptedMockModel, STREAM_DEFAULTS, type AgentEvent, type MockStep, type RunMarker } from '../src'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const script: MockStep[][] = [
  [
    { text: 'a', toolCalls: [{ name: 'Glob', input: { pattern: '*' } }] },
    { text: 'b', toolCalls: [{ name: 'Glob', input: { pattern: '*' } }] },
    { text: 'done' },
  ],
  [{ text: 'carried on' }],
]

/** fails requests number `from`…`from + n - 1` (1-based) with `err` */
class Down implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const
  readonly provider = 'down'
  readonly modelId = 'down'
  readonly supportedUrls = {}
  requests = 0
  seen: LanguageModelV4CallOptions[] = []
  constructor(private inner: ScriptedMockModel, private from: number, private n: number, private err: () => Error = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })) {}
  doGenerate(o: LanguageModelV4CallOptions) {
    return this.inner.doGenerate(o)
  }
  async doStream(o: LanguageModelV4CallOptions) {
    const k = ++this.requests
    this.seen.push(o)
    if (k >= this.from && k < this.from + this.n) throw this.err()
    return this.inner.doStream(o)
  }
}

const fast = { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 2, resumeDelayMs: 5 }
function open(model: LanguageModelV4, stream: object = fast) {
  const store = new MemorySessionStore()
  const s = createSession({ model, cwd: tmp(), skillDirs: [], store, sessionId: 'r', permissionMode: 'bypassPermissions', stream } as never)
  return { s, store }
}
const drain = async (g: AsyncGenerator<AgentEvent>) => {
  const out: AgentEvent[] = []
  for await (const e of g) out.push(e)
  return out
}
const retries = (ev: AgentEvent[]) => ev.filter((e): e is Extract<AgentEvent, { type: 'stream.retry' }> => e.type === 'stream.retry')
const text = (o: LanguageModelV4CallOptions) => JSON.stringify(o.prompt)

describe('resume waits in the middle of a turn', () => {
  it('defaults: 2 longer waits of 20 s and 40 s', () => {
    expect(STREAM_DEFAULTS.resumeTries).toBe(2)
    expect(STREAM_DEFAULTS.resumeDelayMs).toBe(20_000)
  })

  it('an outage longer than the retries at step 3 is waited out and the turn finishes', async () => {
    // step 3 = request 3; each round = 1 try + 2 retries; 6 failures = two rounds, each followed by a resume wait
    const model = new Down(new ScriptedMockModel({ turns: script }), 3, 6)
    const { s, store } = open(model)
    const ev = await drain(s.send('go'))
    expect(ev[ev.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    const r = retries(ev)
    expect(r.filter((x) => x.resume).map((x) => [x.attempt, x.maxAttempts, x.delayMs])).toEqual([[1, 2, 5], [2, 2, 10]])
    expect(r.filter((x) => !x.resume).length).toBe(4)
    expect(ev.find((e) => e.type === 'stream.recovered')).toMatchObject({ attempts: 6 })
    expect(ev.some((e) => e.type === 'error')).toBe(false)
    expect(store.get('r')!.meta.run).toBeUndefined()
    expect(s.interrupted()).toBeUndefined()
  })

  it('still down after the resume waits: one error, the chat offers Continue (cause model) and the next turn tells the model', async () => {
    const model = new Down(new ScriptedMockModel({ turns: script }), 3, 99)
    const { s, store } = open(model)
    const ev = await drain(s.send('fix the login page'))
    expect(ev.filter((e) => e.type === 'error')).toHaveLength(1)
    expect(ev[ev.length - 1]).toMatchObject({ type: 'done', reason: 'error' })
    expect(retries(ev).filter((x) => x.resume)).toHaveLength(2)
    const cut = s.interrupted()
    expect(cut).toMatchObject({ cause: 'model', step: 2, pending: [], prompt: 'fix the login page' })
    expect(cut!.error).toMatch(/Connection dropped/)
    expect((store.get('r')!.meta.run as RunMarker).cause).toBe('model')
    // the connection is back: "Continue" carries on and the model hears why
    ;(model as any).n = 0
    const next = await drain(s.send('Continue the unfinished work from where you were interrupted.'))
    expect(next[next.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    const last = text(model.seen[model.seen.length - 1]!)
    expect(last).toContain(MODEL_DROPPED_NOTE.slice(0, 60))
    expect(last).not.toContain(INTERRUPTED_NOTE.slice(0, 40))
    expect(s.interrupted()).toBeUndefined()
    expect(store.get('r')!.meta.run).toBeUndefined()
  })

  it('the first model call of a turn does not wait longer (nothing to lose), but still offers Continue', async () => {
    const model = new Down(new ScriptedMockModel({ turns: script }), 1, 99)
    const { s } = open(model)
    const ev = await drain(s.send('go'))
    expect(retries(ev).some((x) => x.resume)).toBe(false)
    expect(model.requests).toBe(3)
    expect(s.interrupted()).toMatchObject({ cause: 'model', step: 0 })
  })

  it('a non-retryable error (400) neither waits nor leaves a marker', async () => {
    const model = new Down(new ScriptedMockModel({ turns: script }), 3, 99, () => Object.assign(new Error('HTTP 400 bad request'), { statusCode: 400 }))
    const { s, store } = open(model)
    const ev = await drain(s.send('go'))
    expect(retries(ev)).toHaveLength(0)
    expect(ev[ev.length - 1]).toMatchObject({ type: 'done', reason: 'error' })
    expect(store.get('r')!.meta.run).toBeUndefined()
    expect(s.interrupted()).toBeUndefined()
  })

  it('resumeTries 0 turns the longer waits off', async () => {
    const model = new Down(new ScriptedMockModel({ turns: script }), 3, 99)
    const { s } = open(model, { ...fast, resumeTries: 0 })
    const ev = await drain(s.send('go'))
    expect(retries(ev).some((x) => x.resume)).toBe(false)
    expect(model.requests).toBe(5) // 2 good steps + 1 try + 2 retries
    expect(s.interrupted()).toMatchObject({ cause: 'model' })
  })

  it('stopping during a resume wait ends the turn at once and leaves no marker', async () => {
    const model = new Down(new ScriptedMockModel({ turns: script }), 3, 99)
    const { s, store } = open(model, { ...fast, resumeDelayMs: 60_000 })
    const ac = new AbortController()
    const ev: AgentEvent[] = []
    const t0 = Date.now()
    for await (const e of s.send('go', { signal: ac.signal })) {
      ev.push(e)
      if (e.type === 'stream.retry' && e.resume) ac.abort()
    }
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(ev[ev.length - 1]).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(store.get('r')!.meta.run).toBeUndefined()
  })
})

describe('the model marker', () => {
  const marker = (over: Partial<RunMarker> = {}): RunMarker => ({ runId: 'r1', pid: process.ppid, startedAt: 't0', updatedAt: 't1', userIndex: 0, step: 2, phase: 'model', pending: [], prompt: 'p', cause: 'model', error: 'Connection dropped', ...over })
  it('counts as interrupted even when the process that wrote it is alive (the turn is over)', () => {
    expect(interruptedRun({ run: marker() }, [{ role: 'user', content: 'p' }])).toMatchObject({ cause: 'model', error: 'Connection dropped' })
    // a live crash-type marker of another process is a running turn, not an interruption
    expect(interruptedRun({ run: marker({ cause: undefined }) }, [{ role: 'user', content: 'p' }])).toBeUndefined()
    // this process runs a turn right now: never interrupted
    expect(interruptedRun({ run: marker() }, [], { live: true })).toBeUndefined()
  })
  it('"Not now" clears it', () => {
    const store = new MemorySessionStore()
    store.create({ id: 'x', cwd: tmp() } as never)
    store.append('x', { role: 'user', content: 'p' })
    store.updateMeta('x', { run: marker() })
    expect(dismissInterrupted(store, 'x')).toBe(true)
    expect(store.get('x')!.meta.run).toBeUndefined()
  })
  it('the mock provider can drop the connection for a scripted step (dropConnection)', async () => {
    const model = new ScriptedMockModel({ turns: [[{ text: 'a', toolCalls: [{ name: 'Glob', input: { pattern: '*' } }] }, { text: 'after the outage', dropConnection: 4 }]] })
    const { s } = open(model)
    const ev = await drain(s.send('go'))
    expect(ev[ev.length - 1]).toMatchObject({ type: 'done', reason: 'stop' })
    expect(retries(ev).map((x) => !!x.resume)).toEqual([false, false, true, false])
    expect(ev.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['a', 'after the outage'])
  })
})
