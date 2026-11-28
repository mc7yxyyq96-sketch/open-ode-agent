import { describe, expect, it } from 'vitest'
import type { DiffLine } from '@ode/client'
import { normalizeLang } from '../src/renderer/src/lib/highlight'
import { sameWindow, VIRTUAL_MIN, visibleWindow } from '../src/renderer/src/lib/virtual'
import { createWorkClient, handleWork, type WorkerLike, type WorkRequest, type WorkResponse } from '../src/renderer/src/lib/work'
import { pairedRanges } from '../src/renderer/src/lib/worddiff'

describe('visibleWindow (BL-011)', () => {
  const base = { count: 2000, rowHeight: 20, viewport: 400, offset: 6, overscan: 10, step: 8 }
  it('renders only the viewport plus overscan, with spacers for the rest', () => {
    const w = visibleWindow({ ...base, scrollTop: 0 })
    expect(w.start).toBe(0)
    expect(w.end).toBe(21 + 8 + 10)
    expect(w.top).toBe(0)
    expect(w.top + (w.end - w.start) * 20 + w.bottom).toBe(2000 * 20)
  })
  it('covers the visible rows anywhere in the list and keeps total height constant', () => {
    for (const scrollTop of [0, 5, 123, 4000, 19_999, 39_600, 40_000]) {
      const w = visibleWindow({ ...base, scrollTop })
      const firstVisible = Math.floor(Math.max(0, scrollTop - 6) / 20)
      const lastVisible = Math.min(1999, Math.floor((scrollTop - 6 + 400) / 20))
      expect(w.start).toBeLessThanOrEqual(firstVisible)
      expect(w.end).toBeGreaterThan(lastVisible)
      expect(w.end - w.start).toBeLessThan(60)
      expect(w.top + (w.end - w.start) * 20 + w.bottom).toBe(40_000)
    }
  })
  it('snaps to steps so small scrolls keep the same window (no re-render)', () => {
    const a = visibleWindow({ ...base, scrollTop: 1000 })
    const b = visibleWindow({ ...base, scrollTop: 1000 + 20 * 3 })
    expect(sameWindow(a, b)).toBe(true)
    const c = visibleWindow({ ...base, scrollTop: 1000 + 20 * 9 })
    expect(sameWindow(a, c)).toBe(false)
  })
  it('handles empty lists, short lists and zero heights', () => {
    expect(visibleWindow({ ...base, count: 0, scrollTop: 0 })).toEqual({ start: 0, end: 0, top: 0, bottom: 0 })
    expect(visibleWindow({ ...base, count: 5, scrollTop: 0 })).toMatchObject({ start: 0, end: 5, bottom: 0 })
    expect(visibleWindow({ ...base, rowHeight: 0, scrollTop: 0 })).toMatchObject({ start: 0, end: 2000 })
    expect(VIRTUAL_MIN).toBeGreaterThan(50)
  })
})

/** A fake worker that answers via handleWork, optionally out of order or by crashing. */
function fakeWorker(opts: { reverse?: boolean; crashAfter?: number } = {}) {
  const sent: WorkRequest[] = []
  const w: WorkerLike & { flush(): Promise<void> } = {
    onmessage: null,
    onerror: null,
    postMessage(m) {
      sent.push(m)
      if (opts.crashAfter !== undefined && sent.length > opts.crashAfter) queueMicrotask(() => w.onerror?.(new Error('boom')))
    },
    async flush() {
      const batch = sent.splice(0)
      if (opts.reverse) batch.reverse()
      for (const r of batch) w.onmessage?.({ data: await handleWork(r) })
    },
  }
  return w
}

const diff = (n: number): DiffLine[] => [
  ...Array.from({ length: n }, (_, i) => ({ n: String(i + 1), sign: '-' as const, text: `const v${i} = old(${i})` })),
  ...Array.from({ length: n }, (_, i) => ({ n: String(i + 1), sign: '+' as const, text: `const v${i} = await fresh(${i})` })),
]

describe('highlight work client (BL-011)', () => {
  it('matches replies by id even when they arrive out of order', async () => {
    const w = fakeWorker({ reverse: true })
    const c = createWorkClient(() => w)
    const a = c.run({ kind: 'pairs', lines: diff(2) })
    const b = c.run({ kind: 'pairs', lines: diff(5) })
    expect(c.pending()).toBe(2)
    await w.flush()
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.ok && ra.pairs!.length).toBe(4)
    expect(rb.ok && rb.pairs!.length).toBe(10)
    expect(c.usingWorker).toBe(true)
  })
  it('falls back in-thread when the worker crashes, for pending and later jobs', async () => {
    const w = fakeWorker({ crashAfter: 0 })
    const fallbackCalls: number[] = []
    const fallback = async (r: WorkRequest): Promise<WorkResponse> => (fallbackCalls.push(r.id), handleWork(r))
    const c = createWorkClient(() => w, fallback)
    const r1 = await c.run({ kind: 'pairs', lines: diff(3) })
    expect(r1.ok).toBe(true)
    expect(c.usingWorker).toBe(false)
    await c.run({ kind: 'pairs', lines: diff(1) })
    expect(fallbackCalls).toHaveLength(2)
  })
  it('runs in-thread when no worker can be spawned', async () => {
    const none = createWorkClient(undefined)
    expect(none.usingWorker).toBe(false)
    expect((await none.run({ kind: 'pairs', lines: diff(1) })).ok).toBe(true)
    const throws = createWorkClient(() => {
      throw new Error('no workers here')
    })
    expect((await throws.run({ kind: 'pairs', lines: diff(1) })).ok).toBe(true)
    expect(throws.usingWorker).toBe(false)
  })
  it('pairs in the worker exactly like the in-thread word diff', async () => {
    const lines = diff(40)
    const r = await handleWork({ id: 1, kind: 'pairs', lines })
    expect(r.ok && new Map(r.pairs)).toEqual(pairedRanges(lines))
  })
  it('tokenizes TypeScript with Shiki and reports errors instead of throwing', async () => {
    const r = await handleWork({ id: 7, kind: 'tokens', code: 'const a = `x${1}`\n// done', lang: normalizeLang('ts')! })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.id).toBe(7)
    expect(r.tokens).toHaveLength(2)
    expect(r.tokens!.flat().map((t) => t.content).join('')).toBe('const a = `x${1}`// done')
    expect(r.tokens![0]!.some((t) => t.color)).toBe(true)
    const bad = await handleWork({ id: 8, kind: 'tokens', code: 'x', lang: 'nope' })
    expect(bad).toMatchObject({ id: 8, ok: false })
  })
  it('a 2,000-line diff pairs in well under the harness budget', async () => {
    const t = performance.now()
    const r = await handleWork({ id: 9, kind: 'pairs', lines: diff(1000) })
    expect(r.ok && r.pairs!.length).toBe(2000)
    expect(performance.now() - t).toBeLessThan(5000)
  })
})
