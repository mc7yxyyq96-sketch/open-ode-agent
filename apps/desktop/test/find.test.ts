import { describe, expect, it } from 'vitest'
import { findLabel, highlightTerms, hitWhere, matchChip, snippetParts, startAt, stepMatch, turnFor } from '../src/renderer/src/lib/find'

describe('search hits and find in session (BL-096c)', () => {
  it('splits a snippet into plain and highlighted parts, tolerating bad ranges', () => {
    expect(snippetParts('use a retry budget now', [[6, 11], [12, 18]])).toEqual([
      { text: 'use a ', hit: false },
      { text: 'retry', hit: true },
      { text: ' ', hit: false },
      { text: 'budget', hit: true },
      { text: ' now', hit: false },
    ])
    expect(snippetParts('abc')).toEqual([{ text: 'abc', hit: false }])
    // overlapping / out-of-range ranges never duplicate or drop text
    const p = snippetParts('abcdef', [[1, 4], [2, 9], [50, 60]])
    expect(p.map((x) => x.text).join('')).toBe('abcdef')
    expect(p.filter((x) => x.hit).map((x) => x.text)).toEqual(['bcd', 'ef'])
  })

  it('labels where a hit came from and how many messages matched', () => {
    expect(hitWhere({ matchedIn: 'message', match: { role: 'tool' } })).toBe('tool')
    expect(hitWhere({ matchedIn: 'message', match: { role: 'user' } })).toBe('you')
    expect(hitWhere({ matchedIn: 'message', match: { role: 'assistant' } })).toBe('agent')
    expect(hitWhere({ matchedIn: 'title' })).toBe('title')
    expect(hitWhere({ matchedIn: 'cwd' })).toBe('folder')
    expect(hitWhere({})).toBeUndefined()
    expect(matchChip(1)).toBeUndefined()
    expect(matchChip(0)).toBeUndefined()
    expect(matchChip(4)).toBe('4 matches')
    expect(matchChip(250)).toBe('99+ matches')
  })

  it('maps a stored message index to its turn and steps through matches', () => {
    expect(turnFor(5, [0, 4, 8])).toBe(4)
    expect(turnFor(4, [0, 4, 8])).toBe(4)
    expect(turnFor(99, [0, 4, 8])).toBe(8)
    // history before the first visible prompt (e.g. after compaction) lands on the first turn
    expect(turnFor(1, [3, 6])).toBe(3)
    expect(turnFor(1, [])).toBeUndefined()
    expect(stepMatch(0, 3, 1)).toBe(1)
    expect(stepMatch(2, 3, 1)).toBe(0)
    expect(stepMatch(0, 3, -1)).toBe(2)
    expect(stepMatch(0, 0, 1)).toBe(0)
    const ms = [{ index: 1 }, { index: 4 }, { index: 9 }]
    expect(startAt(ms)).toBe(0)
    expect(startAt(ms, 4)).toBe(1)
    expect(startAt(ms, 5)).toBe(2)
    expect(startAt(ms, 50)).toBe(2)
    expect(findLabel(1, 7)).toBe('2 of 7')
    expect(findLabel(0, 0)).toBe('No matches')
    expect(findLabel(0, 0, true)).toBe('Searching…')
  })

  it('highlights query terms but not exclusions', () => {
    expect(highlightTerms('retry "rate limit" -flaky')).toEqual(['retry', 'rate limit'])
    expect(highlightTerms('-only')).toEqual([])
  })

})
