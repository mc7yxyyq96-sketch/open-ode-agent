// DR-g2f: our own line diff (renderer lib/line-diff.ts) — minimal against a plain LCS table on random texts, the
// rows fold unchanged stretches with line numbers, the changed part of a paired line is marked, and a 10 000-line
// text diffs fast whether it has a few edits, many, or is rewritten. Pure, no I/O.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedSpan, diffLines, diffRows, splitLines, type LineDiff } from '../src/renderer/src/lib/line-diff'

const lcs = (a: string[], b: string[]) => {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!)
  return t[0]![0]!
}
/** rebuild both texts from the runs: proves the runs cover every line once and in order */
const rebuild = (d: LineDiff) => {
  let a = ''
  let b = ''
  let ia = 0
  let ib = 0
  for (const r of d.runs) {
    if (r.k !== 'add') expect(r.a).toBe(ia)
    if (r.k !== 'del') expect(r.b).toBe(ib)
    for (let x = 0; x < r.n; x++) {
      if (r.k !== 'add') a += d.a[ia++]
      if (r.k !== 'del') b += d.b[ib++]
    }
    if (r.k === 'same') for (let x = 0; x < r.n; x++) expect(d.a[r.a + x]).toBe(d.b[r.b + x])
  }
  return [a, b]
}
let seed = 7
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n)
const randText = (n: number, alpha: number) => Array.from({ length: n }, () => `行${rnd(alpha)}\n`).join('')
const big = (n: number) => Array.from({ length: n }, (_, i) => `第 ${i + 1} 行：沈砚提灯走过书院回廊，雨声${i % 7}。\n`).join('')
const time = (fn: () => void) => {
  const t = performance.now()
  fn()
  return performance.now() - t
}

describe('DR-g2f line diff', () => {
  it('splits keeping line breaks; the last line may have none', () => {
    expect(splitLines('')).toEqual([])
    expect(splitLines('a\nb')).toEqual(['a\n', 'b'])
    expect(splitLines('a\r\nb\n')).toEqual(['a\r\n', 'b\n'])
  })

  it('is a minimal diff (same line count as a plain LCS) and rebuilds both texts, on 400 random pairs', () => {
    for (let n = 0; n < 400; n++) {
      const x = randText(rnd(30), 1 + rnd(8))
      const y = rnd(2) ? randText(rnd(30), 1 + rnd(8)) : x.replace(/行3/g, '行9').replace(/^行1\n/m, '')
      const d = diffLines(x, y)
      expect(rebuild(d)).toEqual([x, y])
      const common = lcs(splitLines(x), splitLines(y))
      expect(d.removed, `${JSON.stringify(x)} → ${JSON.stringify(y)}`).toBe(splitLines(x).length - common)
      expect(d.added).toBe(splitLines(y).length - common)
    }
  })

  it('still rebuilds both texts when the edit budget is tiny (anchors, then delete-all / add-all)', () => {
    for (let n = 0; n < 200; n++) {
      const x = randText(rnd(60), 2 + rnd(40))
      const y = randText(rnd(60), 2 + rnd(40))
      const d = diffLines(x, y, { maxD: 2 })
      expect(rebuild(d)).toEqual([x, y])
      expect(splitLines(x).length - d.removed).toBe(splitLines(y).length - d.added)
    }
  })

  it('a missing last line break is a change of that line, not a phantom empty line', () => {
    const d = diffLines('甲\n乙', '甲\n乙\n')
    expect([d.removed, d.added, d.blocks]).toEqual([1, 1, 1])
    const rows = diffRows(d)
    expect(rows.filter((r) => r.t === 'line' && r.k !== 'same').map((r) => r.t === 'line' && [r.k, r.text, r.eol])).toEqual([
      ['del', '乙', false],
      ['add', '乙', true],
    ])
  })

  it('rows: unchanged stretches fold with line numbers on both sides; a fold opens when asked', () => {
    const old = big(100)
    const lines = splitLines(old)
    lines[49] = '第 50 行：沈砚放下灯。\n'
    lines.splice(80, 0, '新加的一行\n')
    const d = diffLines(old, lines.join(''))
    expect([d.removed, d.added, d.blocks]).toEqual([1, 2, 2])
    const rows = diffRows(d, 3)
    const folds = rows.filter((r) => r.t === 'fold')
    expect(folds.map((f) => f.t === 'fold' && [f.a, f.b, f.n])).toEqual([
      [1, 1, 46],
      [54, 54, 24],
      [84, 85, 17],
    ])
    expect(rows.filter((r) => r.t === 'line').length).toBe(3 + 1 + 1 + 3 + 3 + 1 + 3)
    const changed = rows.find((r) => r.t === 'line' && r.k === 'add')
    expect(changed).toMatchObject({ t: 'line', k: 'add', b: 50, block: 0, text: '第 50 行：沈砚放下灯。' })
    expect(rows.find((r) => r.t === 'line' && r.k === 'del')).toMatchObject({ a: 50, mark: [9, 21] })
    const opened = diffRows(d, 3, new Set([0]))
    expect(opened.filter((r) => r.t === 'fold')).toHaveLength(2)
    expect(opened[0]).toMatchObject({ t: 'line', k: 'same', a: 1, b: 1 })
    expect(diffRows(diffLines(old, old)).map((r) => r.t)).toEqual(['fold'])
  })

  it('marks only the changed middle of a paired line, never half a surrogate pair', () => {
    expect(changedSpan('沈砚提灯走近', '沈砚执伞走近')).toEqual([
      [2, 4],
      [2, 4],
    ])
    expect(changedSpan('a😀b', 'a😁b')).toEqual([
      [1, 3],
      [1, 3],
    ])
    expect(changedSpan('abc', 'xyz')).toBeUndefined()
  })

  it('10 000 lines: a few edits, 300 scattered edits, and a full rewrite all diff quickly', () => {
    const old = big(10_000)
    const few = splitLines(old)
    few[10] = '改了第 11 行\n'
    few.splice(5000, 3)
    few.push('结尾加一行\n')
    const many = splitLines(old)
    for (let i = 0; i < 300; i++) many[(i * 33 + 7) % many.length] = `改动 ${i}\n`
    const rewrite = Array.from({ length: 10_000 }, (_, i) => `重写的第 ${i} 行\n`).join('')
    const out: Record<string, number> = {}
    let d = diffLines(old, few.join(''))
    out.few = time(() => (d = diffLines(old, few.join(''))))
    expect([d.removed, d.added, d.blocks]).toEqual([4, 2, 3])
    out.many = time(() => (d = diffLines(old, many.join(''))))
    expect([d.removed, d.added, d.blocks]).toEqual([300, 300, 300])
    out.rewrite = time(() => (d = diffLines(old, rewrite)))
    expect([d.removed, d.added]).toEqual([10_000, 10_000])
    out.rows = time(() => diffRows(diffLines(old, many.join(''))))
    for (const [k, ms] of Object.entries(out)) expect(ms, k).toBeLessThan(1500) // generous for a busy CI box; typical is a few ms
  })

  it('is renderer-safe: no Node import and no value import from @ode/core', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/lib/line-diff.ts'), 'utf8')
    expect(src).not.toMatch(/from\s+'node:|require\(|from\s+'@agent\/core'/)
  })
})
