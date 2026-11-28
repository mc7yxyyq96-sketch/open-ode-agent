import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { indentWidth, searchFiles } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-ctx-'))
  const w = (f: string, t: string) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t))
  // lines:        1          2               3                4          5          6          7          8          9                10
  w('a.ts', ['line1', 'line2', '  hit one', '\tline4', 'line5', 'line6', 'line7', 'line8', '    hit two', 'line10'].join('\n') + '\n')
  // two hits close together: the lines between belong to the first hit once
  w('b.ts', ['b1', 'hit x', 'b3', 'hit y', 'b5'].join('\n') + '\n')
  w('.env', 'hit secret\nnext line\n')
  return dir
}

describe('BL-106e searchFiles context lines', () => {
  it('attaches before/after lines with indentation, no duplicates between close hits', async () => {
    const dir = project()
    const r = await searchFiles(dir, { query: 'hit', context: 2 })
    expect(r.files.map((f) => f.path)).toEqual(['a.ts', 'b.ts'])
    expect(r.skipped.secret).toBe(1)
    const [h1, h2] = r.files[0]!.lines
    expect(h1).toMatchObject({ line: 3, text: 'hit one', indent: 2 })
    expect(h1!.before).toEqual([
      { line: 1, text: 'line1', indent: 0 },
      { line: 2, text: 'line2', indent: 0 },
    ])
    expect(h1!.after).toEqual([
      { line: 4, text: 'line4', indent: 4 },
      { line: 5, text: 'line5', indent: 0 },
    ])
    expect(h2).toMatchObject({ line: 9, indent: 4 })
    expect(h2!.before!.map((c) => c.line)).toEqual([7, 8])
    expect(h2!.after!.map((c) => c.line)).toEqual([10])
    const b = r.files[1]!.lines
    const all = b.flatMap((l) => [...(l.before ?? []), l, ...(l.after ?? [])].map((x) => x.line))
    expect(all).toEqual([1, 2, 3, 4, 5])
    expect(new Set(all).size).toBe(all.length)
  })

  it('no context fields without the option; clamps the count; drops context of hits over the per-file limit', async () => {
    const dir = project()
    const plain = await searchFiles(dir, { query: 'hit', include: 'a.ts' })
    expect(plain.files[0]!.lines[0]).toEqual({ line: 3, text: 'hit one', pre: 2, ranges: [[0, 3]] })
    const big = await searchFiles(dir, { query: 'line', context: 99, include: 'a.ts' })
    expect(big.files[0]!.lines.length).toBe(8)
    const one = await searchFiles(dir, { query: 'hit', context: 1, maxPerFile: 1, include: 'a.ts' })
    expect(one.files[0]!.count).toBe(2)
    expect(one.files[0]!.lines).toHaveLength(1)
    expect(one.files[0]!.lines[0]!.after!.map((c) => c.line)).toEqual([4])
    expect(one.files[0]!.lines[0]!.before!.map((c) => c.line)).toEqual([2])
  })

  it('indentWidth counts tabs to the next stop of 4', () => {
    expect(indentWidth('x')).toBe(0)
    expect(indentWidth('  x')).toBe(2)
    expect(indentWidth('\tx')).toBe(4)
    expect(indentWidth(' \t x')).toBe(5)
  })

  it('an aborted search stops quietly', async () => {
    const dir = project()
    const ac = new AbortController()
    ac.abort()
    const r = await searchFiles(dir, { query: 'hit', signal: ac.signal })
    expect(r.files).toEqual([])
  })
})

describe('BL-106e GET /api/search/files?ctx=', () => {
  it('passes context through, rejects bad values, and the client can abort', async () => {
    const dir = project()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'search-home-'))
    const s = await startServer({ home, env: {} })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const r = await c.searchFiles(dir, 'hit', { context: 1, include: 'a.ts' })
    expect(r.files[0]!.lines[0]!.before).toEqual([{ line: 2, text: 'line2', indent: 0 }])
    const none = await c.searchFiles(dir, 'hit', { include: 'a.ts' })
    expect(none.files[0]!.lines[0]!.before).toBeUndefined()
    for (const bad of ['6', '-1', '1.5', 'x']) {
      const res = await fetch(`${s.url}/api/search/files?cwd=${encodeURIComponent(dir)}&q=hit&ctx=${bad}`, { headers: { Authorization: `Bearer ${s.token}` } })
      expect(res.status).toBe(400)
    }
    const ac = new AbortController()
    const p = c.searchFiles(dir, 'hit', { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toThrow()
  })
})
