import { describe, expect, it } from 'vitest'
import { emptySearch, findOpts, flatRows, handOff, peekTargetFor, regexError, rowKey, searchKey, searchSummary, segments, skippedNote, splitPath, stepRow } from '../src/renderer/src/lib/search'

const file = (path: string, lines: [number, string, [number, number][], number?][]) => ({ path, count: lines.length, lines: lines.map(([line, text, ranges, pre]) => ({ line, text, ranges, pre: pre ?? 0 })) })

describe('BL-106d search panel helpers', () => {
  it('empty state, key and quick regex check', () => {
    expect(emptySearch()).toMatchObject({ query: { q: '' }, filters: false, collapsed: [] })
    expect(emptySearch({ include: 'src/**' }).filters).toBe(true)
    const q = { q: 'x', regex: true }
    expect(searchKey('/a', q)).toBe(searchKey('/a', { q: 'x', regex: true, include: '  ' }))
    expect(searchKey('/a', q)).not.toBe(searchKey('/b', q))
    expect(searchKey('/a', q)).not.toBe(searchKey('/a', { q: 'x' }))
    expect(regexError({ q: 'a(b', regex: true })).toBeTruthy()
    expect(regexError({ q: 'a(b' })).toBeUndefined()
    expect(regexError({ q: '(?i)cart\\w+', regex: true })).toBeUndefined()
    expect(regexError({ q: '', regex: true })).toBeUndefined()
  })
  it('segments highlight hits, clamp and merge overlaps', () => {
    expect(segments('total = cartTotal(x)', [[8, 17]])).toEqual([{ t: 'total = ' }, { t: 'cartTotal', hit: true }, { t: '(x)' }])
    expect(segments('abcdef', [[3, 5], [0, 2], [1, 4]])).toEqual([{ t: 'ab', hit: true }, { t: 'cd', hit: true }, { t: 'e', hit: true }, { t: 'f' }])
    expect(segments('abc', [[2, 99]])).toEqual([{ t: 'ab' }, { t: 'c', hit: true }])
    expect(segments('abc', [])).toEqual([{ t: 'abc' }])
    expect(segments('', [])).toEqual([{ t: '' }])
  })
  it('summary and skipped note', () => {
    expect(searchSummary({ total: 0, files: [], truncated: false })).toBe('No results')
    expect(searchSummary({ total: 1, files: [file('a', [])], truncated: false })).toBe('1 result in 1 file')
    expect(searchSummary({ total: 14, files: [file('a', []), file('b', [])], truncated: true })).toBe('14 results in 2 files · stopped at the limit, narrow the search')
    expect(skippedNote(undefined)).toBe('')
    expect(skippedNote({ secret: 0, denied: 0 })).toBe('')
    expect(skippedNote({ secret: 1, denied: 2 })).toBe('3 files with matches not shown: 1 secret-looking (.env, keys), 2 covered by a Read deny rule')
    expect(skippedNote({ secret: 0, denied: 1 })).toBe('1 file with matches not shown: 1 covered by a Read deny rule')
    expect(splitPath('src/a/price.ts')).toEqual({ dir: 'src/a/', base: 'price.ts' })
    expect(splitPath('README.md')).toEqual({ dir: '', base: 'README.md' })
  })
  it('keyboard rows skip collapsed files and clamp', () => {
    const files = [file('a.ts', [[1, 'x', [[0, 1]]], [4, 'x', [[0, 1]]]]), file('b.ts', [[2, 'x', [[0, 1]]]])]
    const rows = flatRows(files, [])
    expect(rows.map((r) => r.key)).toEqual(['f:a.ts', 'l:a.ts:1', 'l:a.ts:4', 'f:b.ts', 'l:b.ts:2'])
    expect(flatRows(files, ['a.ts']).map((r) => r.key)).toEqual(['f:a.ts', 'f:b.ts', 'l:b.ts:2'])
    expect(stepRow(rows, undefined, 1)).toBe('l:a.ts:1')
    expect(stepRow(rows, undefined, -1)).toBe('l:b.ts:2')
    expect(stepRow(rows, 'l:a.ts:4', 1)).toBe('f:b.ts')
    expect(stepRow(rows, 'f:a.ts', -1)).toBe('f:a.ts')
    expect(stepRow(rows, 'l:b.ts:2', 1)).toBe('l:b.ts:2')
    expect(stepRow(rows, 'gone', 1)).toBe('l:a.ts:1')
    expect(stepRow([], undefined, 1)).toBeUndefined()
    expect(rowKey('a', 3)).toBe('l:a:3')
  })
  it('peek target opens at the hit with marks, find prefill and the Search back chip', () => {
    const f = file('src/cart.ts', [[3, 'cartTotal(items)', [[0, 9]], 4], [9, 'return cartTotal(x)', [[7, 16]]]])
    const q = { q: 'cartTotal', wholeWord: true }
    expect(peekTargetFor(f, f.lines[1], q)).toEqual({ path: 'src/cart.ts', line: 9, col: 8, marks: [3, 9], markLabel: 'match', from: { kind: 'search' }, find: { q: 'cartTotal', opts: { wholeWord: true } } })
    // indentation trimmed by the server (pre) is added back to the column
    expect(peekTargetFor(f, f.lines[0], q)).toMatchObject({ line: 3, col: 5 })
    // a file row opens at its first hit
    expect(peekTargetFor(f, undefined, q)).toMatchObject({ line: 3 })
    const one = file('a', [[1, 'x', [[0, 1]]]])
    expect(peekTargetFor(one, one.lines[0], { q: 'x' })).not.toHaveProperty('marks')
    expect(findOpts({ q: 'x', regex: true, caseSensitive: true })).toEqual({ regex: true, caseSensitive: true })
  })
  it('hand-off from the peek find bar keeps include/exclude, takes the text and options', () => {
    const prev = { q: 'old', include: 'src/**', regex: true }
    expect(handOff('cartTotal', { caseSensitive: true }, prev)).toEqual({ q: 'cartTotal', include: 'src/**', regex: false, caseSensitive: true, wholeWord: false })
    expect(handOff('a\nb', undefined).q).toBe('a')
    expect(handOff('x'.repeat(900), undefined).q).toHaveLength(500)
  })
})
