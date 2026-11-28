import { describe, expect, it } from 'vitest'
import { chunkLines, fmtSize, headerRef, linkOutput, markLabelFor, marksFor, normPath, parseRefText, pushPeek, rankFiles, refLabel, splitQuery, stepMark, type Seg } from '../src/renderer/src/lib/file-refs'

const refs = (lines: Seg[][]) => lines.flatMap((l) => l.filter((s) => s.ref).map((s) => [s.text, refLabel(s.ref!)]))
const joined = (lines: Seg[][]) => lines.map((l) => l.map((s) => s.text).join('')).join('\n')

describe('linkOutput', () => {
  it('links Grep path:line:content rows and keeps the text intact', () => {
    const out = 'src/price.ts:15:export function applyDiscount(total: number) {\nsrc/checkout.ts:5:  const t = applyDiscount(sum)'
    const l = linkOutput(out)
    expect(joined(l)).toBe(out)
    expect(refs(l)).toEqual([
      ['src/price.ts:15', 'src/price.ts:15'],
      ['src/checkout.ts:5', 'src/checkout.ts:5'],
    ])
  })

  it('links FindReferences groups: header + numbered rows', () => {
    const out = ['3 references to applyDiscount in 2 files', '', 'src/price.ts', '     15:17 │ export function applyDiscount(', '', 'src/checkout.ts', '      5:13 │   const t = applyDiscount(sum)   ← here'].join('\n')
    const l = linkOutput(out)
    expect(refs(l)).toEqual([
      ['src/price.ts', 'src/price.ts'],
      ['15:17', 'src/price.ts:15:17'],
      ['src/checkout.ts', 'src/checkout.ts'],
      ['5:13', 'src/checkout.ts:5:13'],
    ])
    expect(marksFor(l, 'src/price.ts')).toEqual([15])
  })

  it('links Diagnostics problem rows and source excerpts', () => {
    const out = ['2 errors in 1 file', 'src/cart.ts', '  7:3  error TS2322 Type string is not assignable to number', '  000007│ total = "0"'].join('\n')
    const l = linkOutput(out)
    expect(refs(l)).toEqual([
      ['src/cart.ts', 'src/cart.ts'],
      ['7:3', 'src/cart.ts:7:3'],
      ['000007', 'src/cart.ts:7'],
    ])
  })

  it('links Read rows using the input file and CodeOutline ranges', () => {
    const r = linkOutput('     1\timport x\n     2\tconst y = 1', { file: '/w/src/a.ts', cwd: '/w' })
    expect(refs(r)).toEqual([
      ['1', 'src/a.ts:1'],
      ['2', 'src/a.ts:2'],
    ])
    const o = linkOutput('  12-30│ function applyDiscount', { file: 'src/price.ts' })
    expect(o[0]!.find((s) => s.ref)!.ref).toEqual({ path: 'src/price.ts', line: 12, endLine: 30 })
  })

  it('CodeSymbol header sets the file for the following rows; RepoMap headers with notes', () => {
    const l = linkOutput('src/price.ts:12-30 · function applyDiscount\n  12│ export function applyDiscount() {\n\nsrc/cart.ts (3 of 9 declarations)\n   7│ class Cart')
    expect(refs(l)).toEqual([
      ['src/price.ts:12-30', 'src/price.ts:12'],
      ['12', 'src/price.ts:12'],
      ['src/cart.ts', 'src/cart.ts'],
      ['7', 'src/cart.ts:7'],
    ])
  })

  it('keeps other files on a numbered row (CodeCalls possible calls)', () => {
    const l = linkOutput('src/a.ts:3\n  10│ foo() — also see lib/b.ts:4')
    expect(refs(l).map((r) => r[1])).toEqual(['src/a.ts:3', 'src/a.ts:10', 'lib/b.ts:4'])
  })

  it('does not link URLs, prose or numbers without a file', () => {
    const l = linkOutput('see https://example.com/app.js:12 and Node.js, e.g. version 1.2.3\n  12│ no file yet')
    expect(refs(l)).toEqual([])
  })

  it('makes absolute paths in the workspace relative and links a.ts:3 without a folder', () => {
    const l = linkOutput('/home/u/p/src/a.ts:3:1 boom, also util.py:9', { cwd: '/home/u/p' })
    expect(refs(l).map((r) => r[1])).toEqual(['src/a.ts:3:1', 'util.py:9'])
  })

  it('links compiler output written as path(line,col)', () => {
    const l = linkOutput('src/cart.ts(7,3): error TS2322: nope\nmake: *** [all] Error 2')
    expect(refs(l)).toEqual([['src/cart.ts(7,3)', 'src/cart.ts:7:3']])
  })
})

describe('parseRefText', () => {
  it('reads the common shapes', () => {
    expect(parseRefText('src/a.ts:12')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseRefText('src/a.ts:12:4')).toEqual({ path: 'src/a.ts', line: 12, col: 4 })
    expect(parseRefText('src/a.ts:12-20')).toEqual({ path: 'src/a.ts', line: 12, endLine: 20 })
    expect(parseRefText('src/a.ts#L12-L20')).toEqual({ path: 'src/a.ts', line: 12, endLine: 20 })
    expect(parseRefText('src/a.ts (line 9)')).toEqual({ path: 'src/a.ts', line: 9 })
    expect(parseRefText('price.ts:15')).toEqual({ path: 'price.ts', line: 15 })
    expect(parseRefText('./src/a.ts')).toEqual({ path: 'src/a.ts' })
  })
  it('leaves ordinary code alone', () => {
    for (const s of ['applyDiscount', 'foo.bar', 'a.b.c()', 'Node.js', 'x = 1', 'https://x.dev/a.ts', 'cart.total', '1.5']) expect(parseRefText(s), s).toBeUndefined()
  })
})

describe('helpers', () => {
  it('normPath / headerRef', () => {
    expect(normPath('C:\\w\\src\\a.ts', 'C:\\w')).toBe('src/a.ts')
    expect(normPath('/w', '/w')).toBe('.')
    expect(headerRef('Found 3 matches')).toBeUndefined()
    expect(headerRef('src/a.ts (2)')!.ref.path).toBe('src/a.ts')
  })
  it('go-to-file ranking prefers file names and recents', () => {
    const files = ['src/cart.ts', 'src/checkout.ts', 'test/cart.test.ts', 'docs/carts/readme.md']
    expect(rankFiles(files, 'cart')[0]!.path).toBe('src/cart.ts')
    expect(rankFiles(files, 'chk').map((r) => r.path)).toContain('src/checkout.ts')
    expect(rankFiles(files, '', ['src/checkout.ts'])[0]!.path).toBe('src/checkout.ts')
    expect(rankFiles(files, 'zzz')).toEqual([])
    const hit = rankFiles(files, 'cart')[0]!
    expect(hit.hits.map((i) => hit.path[i]).join('')).toBe('cart')
    expect(splitQuery('cart:7')).toEqual({ q: 'cart', line: 7 })
    expect(splitQuery(' cart ')).toEqual({ q: 'cart' })
  })
  it('history and marks', () => {
    let h = pushPeek({ stack: [], at: -1 }, { path: 'a.ts', line: 1 })
    h = pushPeek(h, { path: 'b.ts', line: 2 })
    expect(h.at).toBe(1)
    h = pushPeek(h, { path: 'b.ts', line: 2 })
    expect(h.stack).toHaveLength(2)
    expect(h.stack[1]!.nonce).toBe(1)
    h = pushPeek({ ...h, at: 0 }, { path: 'c.ts' })
    expect(h.stack.map((s) => s.path)).toEqual(['a.ts', 'c.ts'])
    const t = { path: 'a.ts', line: 5, marks: [2, 5, 9] }
    expect(stepMark(t, 1).line).toBe(9)
    expect(stepMark(stepMark(t, 1), 1).line).toBe(2)
    expect(stepMark(t, -1).line).toBe(2)
    expect(stepMark({ path: 'a.ts', line: 1, marks: [2, 5] }, -1).line).toBe(5)
    expect(markLabelFor('FindReferences')).toBe('reference')
    expect(markLabelFor('Read')).toBe('location')
  })
  it('chunks and sizes', () => {
    expect(chunkLines(450)).toEqual([
      { from: 0, to: 200 },
      { from: 200, to: 400 },
      { from: 400, to: 450 },
    ])
    expect(fmtSize(900)).toBe('900 B')
    expect(fmtSize(1300)).toBe('1.3 KB')
    expect(fmtSize(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})

describe('BL-071c CodeCalls indirect / override rows', () => {
  it('links "Passed as a value" rows and "Overridden in" declarations', () => {
    const out = [
      'No calls to fmt found — fmt (function) · src/a.ts:1.',
      '',
      'Passed as a value (1; callbacks, handlers, bound methods — called indirectly from there):',
      '  src/b.ts:3 in all│ xs.map(fmt)   ‹argument›',
      '',
      'Overridden in: Sub.fmt src/c.ts:9, Other.fmt src/d.ts:2 — calls on those instances go there instead.',
    ].join('\n')
    const refs = linkOutput(out, { cwd: '/ws' }).flat().filter((s) => s.ref).map((s) => `${s.ref!.path}:${s.ref!.line ?? ''}`)
    expect(refs).toEqual(expect.arrayContaining(['src/b.ts:3', 'src/c.ts:9', 'src/d.ts:2']))
  })
})
