import { describe, expect, it } from 'vitest'
import { foldContext, type ChatItem, type DiffLine } from '@ode/client'
import { changedPaths, nextSelection, quoteOf, reviewPoints, rowsIn } from '../src/renderer/src/lib/review'
import { splitRows } from '../src/renderer/src/lib/worddiff'

const u = (id: string, index?: number, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id, text: id, index, ...extra })
const a = (id: string, text = 'answer', streaming = false): ChatItem => ({ kind: 'assistant', id, text, streaming })
const tool = (id: string, name: string, file: string, status = 'done', isError = false): ChatItem => ({ kind: 'tool', id, name, input: { file_path: file }, status, isError }) as ChatItem

describe('reviewPoints', () => {
  it('marks the last answer of each finished turn that edited files, with the distinct file count', () => {
    const items = [
      u('u1', 0),
      a('a0'),
      tool('t1', 'Edit', '/p/a.ts'),
      tool('t2', 'Write', '/p/b.ts'),
      tool('t3', 'Edit', '/p/a.ts'),
      a('a1'),
      u('u2', 5),
      tool('t4', 'Read', '/p/a.ts'),
      a('a2'),
      u('u3', 8),
      tool('t5', 'Edit', '/p/c.ts'),
      a('a3'),
    ]
    expect([...reviewPoints(items, false)]).toEqual([
      ['a1', { index: 0, files: 2 }],
      ['a3', { index: 8, files: 1 }],
    ])
  })
  it('skips the running turn, failed/denied edits, and keeps steered messages inside their turn', () => {
    const items = [u('u1', 0), tool('t1', 'Edit', '/p/a.ts', 'error'), tool('t2', 'Edit', '/p/b.ts', 'denied'), a('a1'), u('u2', 3), tool('t3', 'Edit', '/p/a.ts'), u('s', 5, { steered: true }), a('a2')]
    expect([...reviewPoints(items, true)]).toEqual([])
    expect([...reviewPoints(items, false)]).toEqual([['a2', { index: 3, files: 1 }]])
    expect([...reviewPoints([u('u1', 0), tool('t', 'Edit', '/x', 'done', true), a('a')], false)]).toEqual([])
  })
})

describe('changedPaths (BL-072d)', () => {
  it('lists every file a rename or move touched, both sides of a move', () => {
    const out = "Moved src/cart.ts → src/shop/cart.ts; updated 3 import edits in 2 files (tsserver)\n\nsrc/cart.ts → src/shop/cart.ts (moved, 2 edits)\n   1 - import { a } from './price'\n   1 + import { a } from '../price'\n\nsrc/main.ts (1 edit)\n   1 - x\n   1 + y\n\nsrc/old.ts (deleted)\n\nsrc/n.md (new file, 0 lines)"
    expect(changedPaths('MoveFile', { from: 'src/cart.ts' }, out)).toEqual(['src/cart.ts', 'src/shop/cart.ts', 'src/main.ts', 'src/old.ts', 'src/n.md'])
    expect(changedPaths('MoveFile', { from: 'src/u' }, 'Moved src/u → src/t (folder, 2 files); no imports to update (tsserver)\n\n(moved 2 files with the folder)')).toEqual(['src/u'])
    expect(changedPaths('Edit', { file_path: '/p/a.ts' }, 'ok')).toEqual(['/p/a.ts'])
    const items = [u('u1', 0), { kind: 'tool', id: 't', name: 'MoveFile', input: { from: 'src/cart.ts' }, output: out, status: 'done' } as ChatItem, a('a1')]
    expect([...reviewPoints(items, false)]).toEqual([['a1', { index: 0, files: 5 }]])
  })
})

const lines: DiffLine[] = Array.from({ length: 30 }, (_, i) => ({ n: String(i + 1), sign: ' ', text: `l${i + 1}` }))
lines.splice(15, 0, { n: '16', sign: '-', text: 'old' })

describe('selection helpers', () => {
  it('maps a source-line span onto the folded rows that show it', () => {
    const rows = foldContext(lines)
    const sel = rowsIn(rows, 14, 17)
    expect([...sel].map((i) => rows[i]!.src)).toEqual([14, 15, 16, 17])
    // reversed spans work too, and hidden lines simply have no row
    expect(rowsIn(rows, 2, 0).size).toBe(0)
  })
  it('click starts, shift-click extends, clicking the single selected line clears', () => {
    const s = nextSelection(null, 4, false)
    expect(s).toEqual({ a: 4, b: 4 })
    expect(nextSelection(s, 9, true)).toEqual({ a: 4, b: 9 })
    expect(nextSelection(s, 4, false)).toBeNull()
    expect(nextSelection({ a: 4, b: 9 }, 2, false)).toEqual({ a: 2, b: 2 })
    expect(nextSelection(null, 7, true)).toEqual({ a: 7, b: 7 })
    expect(quoteOf(lines, 16, 15).map((l) => l.text)).toEqual(['old', 'l16'])
  })
  it('split rows keep the fold line so folds stay expandable side by side', () => {
    const rows = splitRows(foldContext(lines))
    const gaps = rows.filter((r) => r.gap !== undefined)
    expect(gaps.length).toBe(2)
    expect((gaps[0]!.gapLine as DiffLine & { fold?: { id: number } }).fold?.id).toBe(0)
  })
})
