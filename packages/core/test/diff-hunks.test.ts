import { describe, expect, it } from 'vitest'
import { lineOps, simpleDiff, unchangedGap } from '../src/tools/util'
import { editTool } from '../src/tools/edit'

const file = (n: number, f: (i: number) => string = (i) => `line ${i + 1}`) => Array.from({ length: n }, (_, i) => f(i)).join('\n') + '\n'

describe('BL-103b multi-hunk simpleDiff', () => {
  it('shows far-apart changes as separate hunks with a gap row between them', () => {
    const a = file(40)
    const b = file(40, (i) => (i === 4 ? 'FIVE' : i === 29 ? 'THIRTY' : `line ${i + 1}`))
    expect(simpleDiff(a, b).split('\n')).toEqual([
      '   3   line 3',
      '   4   line 4',
      '   5 - line 5',
      '   5 + FIVE',
      '   6   line 6',
      '   7   line 7',
      '… 20 unchanged lines',
      '  28   line 28',
      '  29   line 29',
      '  30 - line 30',
      '  30 + THIRTY',
      '  31   line 31',
      '  32   line 32',
    ])
  })

  it('merges hunks that are 2·context + 1 lines apart or closer; context 0 keeps only changed rows', () => {
    const a = file(20)
    const b = file(20, (i) => (i === 4 || i === 9 ? `X${i}` : `line ${i + 1}`))
    expect(simpleDiff(a, b)).not.toContain('unchanged')
    const c = file(20, (i) => (i === 4 || i === 10 ? `X${i}` : `line ${i + 1}`))
    expect(simpleDiff(a, c)).toContain('… 1 unchanged line')
    expect(simpleDiff(a, b, 0).split('\n')).toEqual(['   5 - line 5', '   5 + X4', '… 4 unchanged lines', '  10 - line 10', '  10 + X9'])
  })

  it('numbers removals by the old file and additions/context by the new one', () => {
    const a = file(12)
    const b = 'inserted\n' + file(12).replace('line 9\n', '')
    expect(simpleDiff(a, b).split('\n')).toEqual([
      '   1 + inserted',
      '   2   line 1',
      '   3   line 2',
      '… 4 unchanged lines',
      '   8   line 7',
      '   9   line 8',
      '   9 - line 9',
      '  10   line 10',
      '  11   line 11',
    ])
  })

  it('puts the removals of a change run before its additions', () => {
    const d = simpleDiff('a\nb\nc\nd\n', 'a\nB\nx\nC\nd\n').split('\n')
    expect(d.map((l) => l.slice(5, 6))).toEqual([' ', '-', '-', '+', '+', '+', ' '])
  })

  it('new, emptied and identical files', () => {
    expect(simpleDiff('', 'a\nb\n').split('\n')).toEqual(['   1 + a', '   2 + b'])
    expect(simpleDiff('a\nb\n', '').split('\n')).toEqual(['   1 - a', '   2 - b'])
    expect(simpleDiff('a\nb\n', 'a\nb\n')).toBe('')
    expect(unchangedGap(1)).toBe('… 1 unchanged line')
  })

  it('lineOps reproduces both sides (randomized) and keeps equal lines equal', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    for (let t = 0; t < 500; t++) {
      const r = () => Array.from({ length: Math.floor(rnd() * 14) }, () => 'abcd'[Math.floor(rnd() * 4)]!)
      const x = r()
      const y = r()
      const ops = lineOps(x, y)!
      expect(ops.filter((o) => o.op !== '+').map((o) => x[o.a])).toEqual(x)
      expect(ops.filter((o) => o.op !== '-').map((o) => (o.op === '=' ? x[o.a] : y[o.b]))).toEqual(y)
      for (const o of ops) if (o.op === '=') expect(x[o.a]).toBe(y[o.b])
    }
  })

  it('falls back to one replaced block past the edit limit, and stays fast on big files', () => {
    expect(lineOps(['a', 'b', 'c'], ['x', 'y', 'z'], 2)).toBeUndefined()
    const big = Array.from({ length: 20000 }, (_, i) => `row ${i}`)
    const t0 = Date.now()
    const d = simpleDiff(big.join('\n'), big.map((l, i) => (i % 2000 === 0 ? l + '!' : l)).join('\n'))
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(d.split('\n').filter((l) => l.startsWith('…'))).toHaveLength(9)
    const rewrite = simpleDiff(big.join('\n'), big.map((l) => `new ${l}`).join('\n'))
    expect(rewrite.split('\n')).toHaveLength(40000)
    expect(rewrite).not.toContain('unchanged')
  })

  it('a replace_all Edit preview shows each replaced line, not the stretch between them', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl103b-'))
    try {
      fs.writeFileSync(path.join(dir, 'a.ts'), file(60, (i) => (i === 2 || i === 50 ? `use(rate) // ${i}` : `x${i}`)))
      const ctx = { cwd: dir } as any
      const prev = await editTool.preview!({ file_path: 'a.ts', old_string: 'rate', new_string: 'taxRate', replace_all: true }, ctx)
      expect(prev).toContain('… 43 unchanged lines')
      expect(prev!.split('\n').filter((l) => / [-+] /.test(l.slice(4, 7)))).toHaveLength(4)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
