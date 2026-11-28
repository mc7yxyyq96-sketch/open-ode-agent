import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@ode/client'
import { forkOrigin, forkPoints, forkTooltip } from '../src/renderer/src/lib/fork'

const u = (id: string, index?: number, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id, text: id, index, ...extra })
const a = (id: string, text = 'answer', streaming = false): ChatItem => ({ kind: 'assistant', id, text, streaming })
const t = (id: string): ChatItem => ({ kind: 'tool', id, name: 'Read', input: {}, status: 'done' }) as ChatItem

describe('forkPoints', () => {
  it('puts a branch point on the last answer of each turn', () => {
    const items = [u('u1', 0), a('a1'), t('t1'), a('a2'), u('u2', 6), a('a3'), u('u3', 9), t('t2'), a('a4')]
    const m = forkPoints(items, false)
    expect([...m]).toEqual([
      ['a2', 6],
      ['a3', 9],
      ['a4', null],
    ])
  })
  it('skips the end while busy, streaming or empty answers, and unsent/blocked user items', () => {
    expect([...forkPoints([u('u1', 0), a('a1'), u('u2', 2), a('a2', 'partial', true)], true)]).toEqual([['a1', 2]])
    expect([...forkPoints([u('u1', 0), a('a1'), u('u2', 2)], true)]).toEqual([['a1', 2]])
    expect([...forkPoints([u('u1', 0), a('a1', '  ')], false)]).toEqual([])
    expect([...forkPoints([u('u1', 0), a('a1'), u('x', undefined, { blocked: 'no' }), a('a2')], false)]).toEqual([['a2', null]])
    expect(forkPoints([], false).size).toBe(0)
  })
})

describe('forkOrigin', () => {
  const at = '2026-10-29T14:00:00.000Z'
  it('is undefined for regular sessions', () => {
    expect(forkOrigin({}, [])).toBeUndefined()
    expect(forkTooltip({})).toBeUndefined()
  })
  it('describes a fork before a message, preferring the live title', () => {
    const o = forkOrigin({ forkedFrom: { id: 's1', index: 6, title: 'Old', at, prompt: 'Now   plan a casual\ngreeting style' } }, [{ id: 's1', title: 'Greeting work' }])
    expect(o).toEqual({ id: 's1', title: 'Greeting work', exists: true, where: 'before “Now plan a casual greeting style”', quote: 'Now plan a casual greeting style', at })
  })
  it('handles full copies, the first message, deleted sources and long text', () => {
    expect(forkOrigin({ forkedFrom: { id: 's1', index: 8, title: 'T', at } }, [{ id: 's1', title: 'T' }])!.where).toBe('after the last answer')
    expect(forkOrigin({ forkedFrom: { id: 's1', index: 0, title: 'T', at, prompt: 'hi' } }, [])!.where).toBe('before the first message “hi”')
    const gone = forkOrigin({ forkedFrom: { id: 'zz', index: 2, title: 'x'.repeat(100), at, prompt: 'p'.repeat(100) } }, [])!
    expect(gone.exists).toBe(false)
    expect(gone.title).toHaveLength(60)
    expect(gone.title.endsWith('…')).toBe(true)
    expect(gone.where.length).toBeLessThan(60)
    expect(forkOrigin({ forkedFrom: { id: 'zz', index: 1, at } }, [])!.title).toBe('Untitled session')
    expect(forkTooltip({ forkedFrom: { id: 'zz', index: 1, title: 'Greeting work', at } })).toBe('Fork of “Greeting work”')
  })
})
