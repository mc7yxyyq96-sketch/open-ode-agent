import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { contextRows, loadRecents, MAX_RECENT, pushRecent, recentBadges, removeRecent, saveRecents, searchContextPref, searchKey, setSearchContextPref, toRecent } from '../src/renderer/src/lib/search'

const mem = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}
const hit = (line: number, indent: number, before: [number, string, number][] = [], after: [number, string, number][] = []) => ({
  line,
  text: `hit${line}`,
  pre: indent,
  ranges: [[0, 3]] as [number, number][],
  indent,
  before: before.map(([line, text, indent]) => ({ line, text, indent })),
  after: after.map(([line, text, indent]) => ({ line, text, indent })),
})

describe('BL-106e context rows', () => {
  it('orders hits and context, shares lines once, marks gaps and makes indentation relative', () => {
    const rows = contextRows([
      hit(3, 4, [[1, 'a', 2], [2, 'b', 4]], [[4, 'c', 6], [5, 'd', 4]]),
      hit(6, 4, [[5, 'd', 4]], [[7, 'e', 2]]),
      hit(20, 8, [[19, 'f', 8]], []),
    ])
    expect(rows.map((r) => `${r.kind}:${r.line}`)).toEqual(['ctx:1', 'ctx:2', 'hit:3', 'ctx:4', 'ctx:5', 'hit:6', 'ctx:7', 'gap:8', 'ctx:19', 'hit:20'])
    expect(rows.find((r) => r.kind === 'gap')).toMatchObject({ skipped: 11 })
    // least-indented line (2) becomes 0
    expect(rows.filter((r) => r.kind !== 'gap').map((r) => (r as { indent: number }).indent)).toEqual([0, 2, 2, 4, 2, 2, 0, 6, 6])
    expect(contextRows([hit(1, 40)], 12)[0]).toMatchObject({ indent: 0 })
    expect(contextRows([hit(1, 0, [], [[2, 'deep', 40]])])[1]).toMatchObject({ indent: 12 })
    expect(contextRows([])).toEqual([])
  })

  it('context is part of the search key and the pref survives restarts', () => {
    expect(searchKey('/a', { q: 'x', context: 2 })).not.toBe(searchKey('/a', { q: 'x' }))
    expect(searchKey('/a', { q: 'x', context: 0 })).toBe(searchKey('/a', { q: 'x' }))
    const s = mem()
    expect(searchContextPref(s)).toBe(0)
    setSearchContextPref(3, s)
    expect(searchContextPref(s)).toBe(3)
    s.setItem('agent.search.context', '42')
    expect(searchContextPref(s)).toBe(0)
    expect(searchContextPref(undefined)).toBe(0)
  })
})

describe('BL-106e recent searches', () => {
  it('newest first, deduped, typing-extensions collapse, capped', () => {
    let l = pushRecent([], { q: 'cart' })
    l = pushRecent(l, { q: 'cartTotal' })
    expect(l.map((r) => r.q)).toEqual(['cartTotal'])
    l = pushRecent(l, { q: 'price', regex: true, include: ' src/** ', exclude: '' })
    expect(l[0]).toEqual({ q: 'price', regex: true, include: 'src/**' })
    l = pushRecent(l, { q: 'cartTotal' })
    expect(l.map((r) => r.q)).toEqual(['cartTotal', 'price'])
    // same text, different options: both kept; an extension with other options doesn't replace
    l = pushRecent(l, { q: 'cartTotal', caseSensitive: true })
    l = pushRecent(l, { q: 'cartTotalX' })
    expect(l.map((r) => r.q)).toEqual(['cartTotalX', 'cartTotal', 'cartTotal', 'price'])
    expect(pushRecent(l, { q: '  ' })).toBe(l)
    for (let i = 0; i < 20; i++) l = pushRecent(l, { q: `q${i}-` })
    expect(l).toHaveLength(MAX_RECENT)
    expect(removeRecent([{ q: 'a' }, { q: 'a', regex: true }], { q: 'a', regex: true })).toEqual([{ q: 'a' }])
    expect(toRecent({ q: 'x', context: 2, regex: false })).toEqual({ q: 'x' })
    expect(recentBadges({ q: 'x', caseSensitive: true, wholeWord: true, regex: true, include: 'src/**', exclude: 'test/**' })).toEqual(['Aa', 'ab', '.*', '+src/**', '−test/**'])
  })

  it('stored per folder, bad data ignored, empty list forgets the folder, folders capped', () => {
    const s = mem()
    expect(loadRecents('/a', s)).toEqual([])
    saveRecents('/a', [{ q: 'one' }], s)
    saveRecents('/b', [{ q: 'two' }], s)
    expect(loadRecents('/a', s)).toEqual([{ q: 'one' }])
    expect(loadRecents('/b', s)).toEqual([{ q: 'two' }])
    saveRecents('/a', [], s)
    expect(JSON.parse(s.m.get('agent.search.recent.v1')!)).toEqual({ '/b': [{ q: 'two' }] })
    for (let i = 0; i < 40; i++) saveRecents(`/f${i}`, [{ q: 'x' }], s)
    const all = JSON.parse(s.m.get('agent.search.recent.v1')!)
    expect(Object.keys(all)).toHaveLength(30)
    expect(Object.keys(all)[0]).toBe('/f39')
    s.setItem('agent.search.recent.v1', '{nope')
    expect(loadRecents('/a', s)).toEqual([])
    s.setItem('agent.search.recent.v1', JSON.stringify({ '/a': [{ q: '' }, null, { q: 'ok' }] }))
    expect(loadRecents('/a', s)).toEqual([{ q: 'ok' }])
  })

  it('the panel wires context, abort, recents and Alt+L', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/renderer/src/ui/Search.tsx'), 'utf8')
    expect(src).toMatch(/signal: ac\.signal/)
    expect(src).toMatch(/ac\.abort\(\)/)
    expect(src).toMatch(/contextRows\(f\.lines\)/)
    expect(src).toMatch(/pushRecent\(/)
    expect(src).toMatch(/key\.toLowerCase\(\) === 'l'/)
  })
})
