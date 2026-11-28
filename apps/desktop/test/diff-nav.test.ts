import { describe, expect, it } from 'vitest'
import {
  changeBlocks,
  currentBlock,
  jumpScrollTop,
  mapClickScrollTop,
  minimapMarks,
  minimapThumb,
  navKey,
  navLabel,
  rowAt,
  showNav,
  splitNavRows,
  stepBlock,
  unifiedNavRows,
  type ChangeBlock,
} from '../src/renderer/src/lib/diff-nav'

const L = (sign: string, n = '') => ({ sign, n })

describe('BL-103 change blocks', () => {
  it('groups contiguous unified changes; a removal before its replacement is one mod block', () => {
    const rows = unifiedNavRows([L(' ', '1'), L('-', '2'), L('+', '2'), L(' ', '3'), L('…'), L('+', '9'), L('+', '10'), L(' ', '11'), L('-', '12')])
    const b = changeBlocks(rows)
    expect(b).toEqual([
      { start: 1, end: 3, kind: 'mod', adds: 1, dels: 1, line: '2' },
      { start: 5, end: 7, kind: 'add', adds: 2, dels: 0, line: '9' },
      { start: 8, end: 9, kind: 'del', adds: 0, dels: 1, line: '12' },
    ])
  })

  it('a fold gap splits blocks and never counts as a change', () => {
    const b = changeBlocks(unifiedNavRows([L('+', '1'), L('…'), L('+', '5')]))
    expect(b.map((x) => [x.start, x.end])).toEqual([
      [0, 1],
      [2, 3],
    ])
    expect(changeBlocks(unifiedNavRows([L(' ', '1'), L('…')]))).toEqual([])
  })

  it('split rows: changed on either side, prefers the new line number', () => {
    const rows = splitNavRows([
      { left: L(' ', '1'), right: L(' ', '1') },
      { left: L('-', '2'), right: L('+', '2') },
      { left: L('-', '3') },
      { gap: 4 },
      { right: L('+', '40') },
    ])
    expect(rows[1]).toEqual({ del: true, add: true, n: '2' })
    expect(rows[2]).toEqual({ del: true, add: false, n: '3' })
    expect(rows[3]).toEqual({ gap: true })
    const b = changeBlocks(rows)
    expect(b).toHaveLength(2)
    expect(b[0]).toMatchObject({ start: 1, end: 3, kind: 'mod', adds: 1, dels: 2 })
    expect(b[1]).toMatchObject({ start: 4, kind: 'add', line: '40' })
  })
})

describe('BL-103 geometry', () => {
  it('rowAt binary-searches row tops', () => {
    const tops = [0, 20, 40, 60, 90]
    expect(rowAt(tops, -5)).toBe(0)
    expect(rowAt(tops, 0)).toBe(0)
    expect(rowAt(tops, 39)).toBe(1)
    expect(rowAt(tops, 40)).toBe(2)
    expect(rowAt(tops, 89)).toBe(3)
    expect(rowAt(tops, 5000)).toBe(4)
    expect(rowAt([], 10)).toBe(0)
  })

  it('jumpScrollTop keeps context rows above the change and clamps', () => {
    expect(jumpScrollTop(400, 20, 1000)).toBe(340)
    expect(jumpScrollTop(30, 20, 1000)).toBe(0)
    expect(jumpScrollTop(2000, 20, 1000)).toBe(1000)
    expect(jumpScrollTop(400, 20, 1000, 0)).toBe(400)
    expect(jumpScrollTop(400, 20, -5)).toBe(0)
  })

  it('minimap thumb and click targets', () => {
    expect(minimapThumb(0, 500, 400)).toEqual({ top: 0, height: 1 })
    expect(minimapThumb(250, 250, 1000)).toEqual({ top: 0.25, height: 0.25 })
    expect(mapClickScrollTop(0.5, 200, 1000)).toBe(400)
    expect(mapClickScrollTop(0, 200, 1000)).toBe(0)
    expect(mapClickScrollTop(1, 200, 1000)).toBe(800)
  })
})

const blk = (start: number, end: number, kind: ChangeBlock['kind'] = 'add'): ChangeBlock => ({ start, end, kind, adds: 1, dels: 0 })

describe('BL-103 current / next / previous', () => {
  const blocks = [blk(10, 12), blk(40, 41), blk(80, 85)]

  it('current is the last block starting at or above the anchor', () => {
    expect(currentBlock(blocks, 0)).toBe(-1)
    expect(currentBlock(blocks, 10)).toBe(0)
    expect(currentBlock(blocks, 39)).toBe(0)
    expect(currentBlock(blocks, 40)).toBe(1)
    expect(currentBlock(blocks, 500)).toBe(2)
    expect(currentBlock([], 5)).toBe(-1)
  })

  it('a pin (last jump target) wins so tail blocks that cannot reach the top still count', () => {
    expect(currentBlock(blocks, 45, 2)).toBe(2)
    expect(currentBlock(blocks, 45, 7)).toBe(1) // stale pin ignored
  })

  it('next / previous from the anchor', () => {
    expect(stepBlock(blocks, 0, 1)).toBe(0)
    expect(stepBlock(blocks, 10, 1)).toBe(1)
    expect(stepBlock(blocks, 85, 1)).toBe(-1)
    expect(stepBlock(blocks, 40, -1)).toBe(0)
    expect(stepBlock(blocks, 50, -1)).toBe(1)
    expect(stepBlock(blocks, 10, -1)).toBe(-1)
    expect(stepBlock([], 0, 1)).toBe(-1)
  })

  it('next / previous from a pin, stopping at the ends', () => {
    expect(stepBlock(blocks, 45, 1, 1)).toBe(2)
    expect(stepBlock(blocks, 45, 1, 2)).toBe(-1)
    expect(stepBlock(blocks, 45, -1, 2)).toBe(1)
    expect(stepBlock(blocks, 45, -1, 0)).toBe(-1)
  })
})

describe('BL-103 minimap marks', () => {
  it('positions marks as fractions with a minimum height', () => {
    const m = minimapMarks([blk(0, 50), blk(500, 501, 'del')], 1000)
    expect(m).toEqual([
      { top: 0, height: 0.05, kind: 'add', block: 0 },
      { top: 0.5, height: 0.008, kind: 'del', block: 1 },
    ])
  })

  it('merges overlapping marks, mixing kinds into mod', () => {
    const m = minimapMarks([blk(100, 101), blk(102, 103, 'del'), blk(900, 901)], 1000, 0.01)
    expect(m).toHaveLength(2)
    expect(m[0]).toMatchObject({ top: 0.1, kind: 'mod', block: 0 })
    expect(m[0]!.height).toBeCloseTo(0.012)
    expect(m[1]).toMatchObject({ block: 2 })
  })

  it('never extends past the bottom; empty diff has no marks', () => {
    const m = minimapMarks([blk(998, 999), blk(999, 1000)], 1000, 0.05)
    expect(m).toHaveLength(1)
    expect(m[0]!.top + m[0]!.height).toBeLessThanOrEqual(1)
    expect(minimapMarks([blk(0, 1)], 0)).toEqual([])
  })
})

describe('BL-103 label, keys, visibility', () => {
  it('navLabel', () => {
    expect(navLabel(-1, 0)).toBe('No changes')
    expect(navLabel(-1, 1)).toBe('1 change')
    expect(navLabel(-1, 8)).toBe('8 changes')
    expect(navLabel(2, 8)).toBe('3 of 8')
  })

  it('navKey: n / ] forward, p / [ / N back, modifiers ignored', () => {
    expect(navKey({ key: 'n' })).toBe(1)
    expect(navKey({ key: ']' })).toBe(1)
    expect(navKey({ key: 'p' })).toBe(-1)
    expect(navKey({ key: '[' })).toBe(-1)
    expect(navKey({ key: 'N', shiftKey: true })).toBe(-1)
    expect(navKey({ key: 'n', ctrlKey: true })).toBe(0)
    expect(navKey({ key: 'n', metaKey: true })).toBe(0)
    expect(navKey({ key: ']', altKey: true })).toBe(0)
    expect(navKey({ key: 'j' })).toBe(0)
  })

  it('shows only when the diff scrolls and has a change', () => {
    expect(showNav(3, true)).toBe(true)
    expect(showNav(0, true)).toBe(false)
    expect(showNav(3, false)).toBe(false)
  })
})
