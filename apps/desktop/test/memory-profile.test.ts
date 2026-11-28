
import { afterEach, describe, expect, it } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { profileState, reviewOrder, reviewSummary } from '../src/renderer/src/lib/memory-profile'

afterEach(() => setLangPref('en'))
const fact = (id: string, pending: boolean) => ({ memory: { id, text: id, scope: 'user' as const, source: 'agent' as const, createdAt: '2026-11-08T00:00:00Z' }, pending })

describe('BL-352b profile + review helpers', () => {
  it('tracks unsaved changes and the length limit', () => {
    expect(profileState('Name: Yu', 'Name: Yu  ', 10)).toEqual({ dirty: false, over: false, count: 8 })
    expect(profileState('Name: Yu', 'Name: Yu Ze', 10)).toEqual({ dirty: true, over: true, count: 11 })
  })


  it('summarises and orders the review list', () => {
    expect(reviewSummary(0, 0)).toBe('')
    expect(reviewSummary(0, 3)).toBe('All 3 reviewed')
    expect(reviewSummary(1, 3)).toBe('1 to review · 3 learned')
    expect(reviewOrder([fact('a', false), fact('b', true), fact('c', false), fact('d', true)]).map((f) => f.memory.id)).toEqual(['b', 'd', 'a', 'c'])
  })

})
