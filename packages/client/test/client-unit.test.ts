import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState, parseDiff, SSEParser, type SSEMessage } from '../src'

describe('SSEParser', () => {
  it('handles chunks split anywhere, CRLF, comments and multi-line data', () => {
    const got: SSEMessage[] = []
    const p = new SSEParser((m) => got.push(m))
    const raw = ': hi\r\nid: 1\r\ndata: {"a":\r\ndata: 1}\r\n\r\nevent: ping\ndata:\n\nid: 2\ndata: x\n\n'
    for (const ch of raw) p.push(ch)
    expect(got).toEqual([
      { event: 'message', data: '{"a":\n1}', id: '1' },
      { event: 'ping', data: '', id: '1' },
      { event: 'message', data: 'x', id: '2' },
    ])
  })
})

describe('parseDiff', () => {
  it('parses the core diff format', () => {
    const d = parseDiff('src/a.js\n   1   keep\n   2 - old\n   2 + new')
    expect(d.file).toBe('src/a.js')
    expect(d.lines).toEqual([
      { n: '1', sign: ' ', text: 'keep' },
      { n: '2', sign: '-', text: 'old' },
      { n: '2', sign: '+', text: 'new' },
    ])
  })
  it('keeps 5-digit line numbers and leading indentation (BL-011)', () => {
    const d = parseDiff('big.ts\n 9999     keep()\n10000 -   old()\n10000 +   new()')
    expect(d.lines).toEqual([
      { n: '9999', sign: ' ', text: '  keep()' },
      { n: '10000', sign: '-', text: '  old()' },
      { n: '10000', sign: '+', text: '  new()' },
    ])
  })
})

describe('applyEvent', () => {
  it('builds streaming text, tool cards and ignores replayed duplicates', () => {
    let s = emptyState()
    const evs: any[] = [
      { type: 'turn.start', text: 'hi', seq: 1 },
      { type: 'message.delta', text: 'Hel', seq: 2 },
      { type: 'message.delta', text: 'lo', seq: 3 },
      { type: 'tool.call', toolCallId: 't1', name: 'Bash', input: { command: 'ls' }, seq: 4 },
      { type: 'permission.request', requestId: 'r1', toolCallId: 't1', name: 'Bash', input: {}, reason: 'exec', preview: '$ ls', seq: 5 },
      { type: 'permission.request', requestId: 'r1', toolCallId: 't1', name: 'Bash', input: {}, reason: 'exec', seq: 5 },
      { type: 'permission.result', requestId: 'r1', toolCallId: 't1', decision: 'deny', message: 'no', seq: 6 },
      { type: 'tool.result', toolCallId: 't1', name: 'Bash', output: 'denied', isError: true, seq: 7 },
      { type: 'usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 4, costUSD: 0.001, seq: 8 },
      { type: 'done', reason: 'stop', seq: 9 },
    ]
    for (const e of evs) s = applyEvent(s, e)
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool'])
    expect(s.items[1]).toMatchObject({ text: 'Hello', streaming: false })
    expect(s.items[2]).toMatchObject({ status: 'denied', preview: '$ ls', permission: { decision: 'deny', message: 'no' } })
    expect(s.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 4, costUSD: 0.001 })
    expect(s.busy).toBe(false)
  })
})

describe('thinking order', () => {
  it('keeps the thinking block above the answer even when it streams late, and times it', () => {
    let s = emptyState()
    let seq = 0
    const ev = (e: any) => (s = applyEvent(s, { ...e, seq: ++seq }))
    ev({ type: 'turn.start', text: 'hi' })
    ev({ type: 'message.delta', text: 'The answer' })
    ev({ type: 'reasoning.delta', text: 'late ' })
    ev({ type: 'reasoning.delta', text: 'thought' })
    ev({ type: 'message.delta', text: ' is 4.' })
    ev({ type: 'reasoning.done', text: 'late thought' })
    ev({ type: 'message.done', text: 'The answer is 4.' })
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'reasoning', 'assistant'])
    const r = s.items[1] as any
    expect(r.text).toBe('late thought')
    expect(r.streaming).toBe(false)
    expect(typeof r.ms).toBe('number')
    expect((s.items[2] as any).text).toBe('The answer is 4.')
  })
})

describe('applyEvent: retries and the loop guard (BL-030)', () => {
  const fold = (events: any[]) => events.reduce((st, e) => applyEvent(st, e), emptyState())
  const retry = (attempt: number, discarded: boolean, extra: object = {}) => ({ type: 'stream.retry', attempt, maxAttempts: 4, delayMs: 2000, kind: 'network', message: 'Connection dropped', discarded, ...extra })

  it('BL-301b: a long wait keeps the same card, marked resume, and goes back to a plain retry after', () => {
    const st = fold([{ type: 'turn.start', text: 'hi' }, { type: 'step.start', step: 3 }, retry(4, false), retry(1, false, { maxAttempts: 2, delayMs: 20_000, resume: true })])
    expect(st.items.filter((i: any) => i.kind === 'retry')).toHaveLength(1)
    expect(st.items[st.items.length - 1]).toMatchObject({ kind: 'retry', resume: true, attempt: 1, maxAttempts: 2, state: 'waiting' })
    const st2 = applyEvent(st, retry(1, false) as any)
    expect((st2.items[st2.items.length - 1] as any).resume).toBeUndefined()
  })

  it('drops the failed attempt’s partial output and keeps one retry card, updated in place', () => {
    const st = fold([
      { type: 'turn.start', text: 'hi' },
      { type: 'step.start', step: 1 },
      { type: 'reasoning.delta', text: 'thinking' },
      { type: 'reasoning.done', text: 'thinking' },
      { type: 'message.delta', text: 'Partial' },
      retry(1, true),
    ])
    expect(st.items.map((i: any) => i.kind)).toEqual(['user', 'retry'])
    const r1 = st.items[1] as any
    expect(r1).toMatchObject({ state: 'waiting', attempt: 1, maxAttempts: 4, reason: 'network' })
    expect(r1.retryAt).toBeGreaterThan(Date.now())
    const st2 = fold([
      { type: 'turn.start', text: 'hi' },
      { type: 'step.start', step: 1 },
      retry(1, true),
      retry(2, false, { kind: 'rate_limit', status: 429 }),
      { type: 'message.delta', text: 'Answer' },
      { type: 'message.done', text: 'Answer' },
      { type: 'stream.recovered', attempts: 2 },
      { type: 'done', reason: 'stop' },
    ])
    expect(st2.items.map((i: any) => i.kind)).toEqual(['user', 'retry', 'assistant'])
    expect(st2.items[1]).toMatchObject({ state: 'recovered', attempt: 2, reason: 'rate_limit', status: 429 })
  })

  it('a later step keeps the earlier steps; give-up and stop settle the card', () => {
    const st = fold([
      { type: 'turn.start', text: 'hi' },
      { type: 'step.start', step: 1 },
      { type: 'message.delta', text: 'Reading.' },
      { type: 'tool.call', toolCallId: 't1', name: 'Read', input: {} },
      { type: 'tool.result', toolCallId: 't1', name: 'Read', output: 'x', isError: false },
      { type: 'step.start', step: 2 },
      { type: 'message.delta', text: 'Half' },
      retry(1, true),
      { type: 'error', message: 'Server error (503) (gave up after 1 retry)' },
      { type: 'done', reason: 'error' },
    ])
    expect(st.items.map((i: any) => i.kind)).toEqual(['user', 'assistant', 'tool', 'retry', 'error'])
    expect(st.items[3]).toMatchObject({ state: 'failed' })
    const stopped = fold([{ type: 'turn.start', text: 'hi' }, { type: 'step.start', step: 1 }, retry(1, false), { type: 'done', reason: 'aborted' }])
    expect(stopped.items[1]).toMatchObject({ kind: 'retry', state: 'stopped' })
  })

  it('shows loop guard warnings and the stop', () => {
    const st = fold([
      { type: 'turn.start', text: 'hi' },
      { type: 'loop.detected', tool: 'Grep', count: 3, action: 'warned' },
      { type: 'loop.detected', tool: 'Grep', count: 5, action: 'stopped' },
      { type: 'done', reason: 'loop' },
    ])
    expect(st.items.slice(1)).toMatchObject([
      { kind: 'loop', tool: 'Grep', count: 3, action: 'warned' },
      { kind: 'loop', tool: 'Grep', count: 5, action: 'stopped' },
    ])
    expect(st.busy).toBe(false)
  })
})

describe('applyEvent: experience.recorded (BL-083b)', () => {
  const fold = (events: any[]) => events.reduce((st, e) => applyEvent(st, e), emptyState())
  const rec = { id: 'exp_1', kind: 'rule', title: 'Typecheck before tests', status: 'candidate', runs: 1, ready: false, created: true }

  it('adds one lesson chip after the answer, and ignores empty reports', () => {
    const st = fold([{ type: 'turn.start', text: 'hi' }, { type: 'step.start', step: 1 }, { type: 'message.delta', text: 'done' }, { type: 'experience.recorded', items: [rec] }, { type: 'done', reason: 'stop' }])
    expect(st.items.map((i: any) => i.kind)).toEqual(['user', 'assistant', 'experience'])
    expect((st.items[2] as any).items).toEqual([rec])
    expect((st.items[1] as any).streaming).toBeFalsy()
    const none = fold([{ type: 'turn.start', text: 'hi' }, { type: 'experience.recorded', items: [] }])
    expect(none.items.map((i: any) => i.kind)).toEqual(['user'])
  })
})
