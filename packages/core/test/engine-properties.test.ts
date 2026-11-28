// BL-340a: property / stress tests for the pieces the loop split moved out (tool-call pairing in compaction, bounded caches)
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { contextMessages, safeCompactionIndex, type CompactionRecord } from '../src/context/compact'
import { BoundedMap } from '../src/provider/bounded-map'
import { clearServerProbes, clearThinkingKnobMemory, MAX_CACHED_SERVERS, probeServer, thinkingKnobMemory } from '../src/provider/self-hosted'
import { priorTasksFrom, planNodeOf } from '../src/engine/plan-helpers'
import { noteReasoning, safeJson, storedReasoning } from '../src/engine/helpers'

/** small seeded PRNG (mulberry32) so a failure is reproducible from its seed */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** a random valid conversation: user, assistant text, or assistant with 1..4 tool calls followed by exactly those results */
function history(seed: number, n: number): ModelMessage[] {
  const r = rng(seed)
  const out: ModelMessage[] = []
  let c = 0
  while (out.length < n) {
    const k = r()
    if (k < 0.3) out.push({ role: 'user', content: `u${out.length}` })
    else if (k < 0.5) out.push({ role: 'assistant', content: `a${out.length}` })
    else {
      const calls = 1 + Math.floor(r() * 4)
      const ids = Array.from({ length: calls }, () => `call_${c++}`)
      out.push({ role: 'assistant', content: ids.map((id) => ({ type: 'tool-call' as const, toolCallId: id, toolName: 'Read', input: {} })) })
      for (const id of ids) out.push({ role: 'tool', content: [{ type: 'tool-result' as const, toolCallId: id, toolName: 'Read', output: { type: 'text' as const, value: 'ok' } }] })
    }
  }
  return out
}

const ids = (ms: ModelMessage[], type: 'tool-call' | 'tool-result') => ms.flatMap((m) => (Array.isArray(m.content) ? (m.content as any[]).filter((p) => p.type === type).map((p) => p.toolCallId as string) : []))

describe('compaction keeps tool calls and results paired (property)', () => {
  it('no tail starts with a tool result and every result in the tail has its call in the tail', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const ms = history(seed, 5 + (seed % 40))
      for (let i = 0; i <= ms.length; i++) {
        const cut = safeCompactionIndex(ms, i)
        expect(cut).toBeGreaterThanOrEqual(0)
        expect(cut).toBeLessThanOrEqual(ms.length)
        const tail = ms.slice(cut)
        if (tail.length) expect(tail[0].role).not.toBe('tool')
        const calls = new Set(ids(tail, 'tool-call'))
        for (const rid of ids(tail, 'tool-result')) expect(calls.has(rid), `seed ${seed} index ${i}: orphan ${rid}`).toBe(true)
      }
    }
  })

  it('contextMessages after any stored compaction index has no orphan results and starts with the summary', () => {
    for (let seed = 100; seed < 130; seed++) {
      const ms = history(seed, 30)
      for (let i = 1; i < ms.length; i += 3) {
        const rec: CompactionRecord = { index: i, summary: 's', message: 'summary', reason: 'auto', beforeTokens: 1, afterTokens: 1, at: '' }
        const ctx = contextMessages(ms, [rec])
        expect(ctx[0]).toEqual({ role: 'user', content: 'summary' })
        const calls = new Set(ids(ctx, 'tool-call'))
        for (const rid of ids(ctx, 'tool-result')) expect(calls.has(rid)).toBe(true)
      }
    }
  })

  it('an index past the end or below zero is clamped', () => {
    const ms = history(7, 12)
    expect(safeCompactionIndex(ms, 999)).toBeLessThanOrEqual(ms.length)
    expect(safeCompactionIndex(ms, -5)).toBe(0)
    expect(safeCompactionIndex([], 3)).toBe(0)
  })
})

describe('BoundedMap', () => {
  it('never holds more than max, drops the least recently used, and a read refreshes', () => {
    const m = new BoundedMap<number, number>(3)
    m.set(1, 1).set(2, 2).set(3, 3)
    expect(m.get(1)).toBe(1)
    m.set(4, 4)
    expect([...m.keys()]).toEqual([3, 1, 4])
    m.set(3, 33)
    expect([...m.keys()]).toEqual([1, 4, 3])
    expect(m.get(99)).toBeUndefined()
  })

  it('random stress: size never exceeds max', () => {
    const r = rng(42)
    const m = new BoundedMap<number, number>(17)
    for (let i = 0; i < 20_000; i++) {
      const k = Math.floor(r() * 200)
      if (r() < 0.7) m.set(k, i)
      else m.get(k)
      expect(m.size).toBeLessThanOrEqual(17)
    }
  })

  it('rejects a bad max', () => {
    expect(() => new BoundedMap(0)).toThrow(RangeError)
    expect(() => new BoundedMap(1.5)).toThrow(RangeError)
  })
})

describe('self-hosted process caches are bounded (audit 2026-11-05)', () => {
  it('probe cache and thinking-switch memory stop at MAX_CACHED_SERVERS', async () => {
    clearServerProbes()
    clearThinkingKnobMemory()
    const f = (async () => new Response('{}', { status: 404 })) as typeof fetch
    for (let i = 0; i < MAX_CACHED_SERVERS + 30; i++) await probeServer({ baseURL: `http://10.0.0.${i % 250}:${8000 + i}/v1` }, `m${i}`, { fetch: f })
    // the oldest servers were dropped: probing one again must hit the network again
    let hits = 0
    const counting = (async () => (hits++, new Response('{}', { status: 404 }))) as typeof fetch
    await probeServer({ baseURL: 'http://10.0.0.0:8000/v1' }, 'm0', { fetch: counting })
    expect(hits).toBeGreaterThan(0)
    // the newest is still cached
    hits = 0
    const last = MAX_CACHED_SERVERS + 29
    await probeServer({ baseURL: `http://10.0.0.${last % 250}:${8000 + last}/v1` }, `m${last}`, { fetch: counting })
    expect(hits).toBe(0)
    clearServerProbes()
    expect(thinkingKnobMemory('nothing')).toEqual({ refused: [], ignored: false })
  })
})

describe('engine helpers (moved out of loop.ts without behavior change)', () => {
  it('safeJson returns undefined for bad JSON', () => {
    expect(safeJson('{"a":1}')).toEqual({ a: 1 })
    expect(safeJson('{nope')).toBeUndefined()
  })

  it('reasoning blocks: one plain part without metadata, one per signed block otherwise', () => {
    const blocks: Array<{ id: string; text: string; meta?: any }> = []
    noteReasoning(blocks, 'a', 'think ', undefined)
    noteReasoning(blocks, 'a', 'more', undefined)
    expect(storedReasoning(blocks, 'think more')).toEqual([{ type: 'reasoning', text: 'think more' }])
    noteReasoning(blocks, 'b', '', { anthropic: { redactedData: 'xx' } })
    const parts = storedReasoning(blocks, 'think more')
    expect(parts).toHaveLength(2)
    expect(parts[1]).toMatchObject({ text: '', providerOptions: { anthropic: { redactedData: 'xx' } } })
    expect(storedReasoning([], '')).toEqual([])
  })

  it('planNodeOf reads id and depends_on, ignoring junk', () => {
    expect(planNodeOf({ toolCallId: 't1', input: { id: ' a ', depends_on: [' b', 3, 'c'] } })).toEqual({ key: 't1', id: 'a', dependsOn: ['b', 'c'] })
    expect(planNodeOf({ toolCallId: 't2', input: null })).toEqual({ key: 't2', dependsOn: [] })
  })

  it('priorTasksFrom: latest result per plan id; errors count as failed; calls without an id are ignored', () => {
    const msgs: ModelMessage[] = [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'Task', input: { id: 'build', subagent_type: 'coder', description: 'd' } }, { type: 'tool-call', toolCallId: 'c2', toolName: 'Task', input: { prompt: 'x' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'Task', output: { type: 'text', value: 'Error: boom' } }, { type: 'tool-result', toolCallId: 'c2', toolName: 'Task', output: { type: 'text', value: 'fine' } }] },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c3', toolName: 'Task', input: JSON.stringify({ id: 'build', subagent_type: 'coder' }) }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c3', toolName: 'Task', output: { type: 'text', value: 'built' } }] },
    ]
    const m = priorTasksFrom(msgs)
    expect([...m.keys()]).toEqual(['build'])
    expect(m.get('build')).toMatchObject({ status: 'done', report: 'built', role: 'coder' })
  })
})
