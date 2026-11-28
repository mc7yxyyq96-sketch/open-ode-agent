import { parseDiff } from '@ode/client'
import { afterEach, describe, expect, it } from 'vitest'
import { simpleDiff } from '@ode/core'
import { _resetLocale } from '../src/renderer/src/i18n'
import { changeBlocks, navLabel, unifiedNavRows } from '../src/renderer/src/lib/diff-nav'
import { gapCount, gapLabel } from '../src/renderer/src/lib/diff-gap'
import { splitRows } from '../src/renderer/src/lib/worddiff'

afterEach(() => _resetLocale({ pref: 'en' }))

const file = (n: number, f: (i: number) => string = (i) => `const v${i} = ${i}`) => Array.from({ length: n }, (_, i) => f(i)).join('\n') + '\n'

describe('BL-103b tool-card hunks', () => {
  const a = file(120)
  const b = file(120, (i) => ([14, 63, 101].includes(i) ? `const v${i} = round(${i})` : `const v${i} = ${i}`))
  const preview = `src/ledger.ts\n${simpleDiff(a, b)}`

  it('the client parses core gap rows as … rows; the file label stays', () => {
    const { file: f, lines } = parseDiff(preview)
    expect(f).toBe('src/ledger.ts')
    const gaps = lines.filter((l) => l.sign === '…')
    expect(gaps.map((g) => g.text)).toEqual(['… 44 unchanged lines', '… 33 unchanged lines'])
    expect(lines.filter((l) => l.sign === '+').map((l) => l.n)).toEqual(['15', '64', '102'])
    expect(lines.length).toBe(3 * 6 + 2)
  })

  it('change navigation sees one block per hunk (was one big block)', () => {
    const { lines } = parseDiff(preview)
    const blocks = changeBlocks(unifiedNavRows(lines))
    expect(blocks).toHaveLength(3)
    expect(navLabel(0, blocks.length)).toMatch(/1 of 3/)
  })

  it('split view keeps the gap rows between paired halves', () => {
    const { lines } = parseDiff(preview)
    const rows = splitRows(lines)
    expect(rows.filter((r: any) => r.gap)).toHaveLength(2)
  })

  it('gap labels: counts, translation, bare ellipsis and git context pass through', () => {
    expect(gapCount('… 44 unchanged lines')).toBe(44)
    expect(gapCount('12 unchanged lines')).toBe(12)
    expect(gapCount('… 1 unchanged line')).toBe(1)
    expect(gapCount('@@ function total()')).toBeUndefined()
    expect(gapLabel('… 44 unchanged lines')).toBe('44 unchanged lines')
    expect(gapLabel('… 1 unchanged line')).toBe('1 unchanged line')
    expect(gapLabel('…')).toBe('⋯')
    expect(gapLabel('@@ function total()')).toBe('@@ function total()')
    _resetLocale({ pref: 'zh-CN' })
    expect(gapLabel('… 44 unchanged lines')).toBe('44 行未改动')
    expect(gapLabel('7 unchanged lines')).toBe('7 行未改动')
  })
})
