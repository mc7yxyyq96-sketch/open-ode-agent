import { describe, expect, it } from 'vitest'
import { deliveryForKey, previewText, queueView } from '../src/renderer/src/lib/queue'

const key = (o: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }>) => ({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, ...o })
const item = (id: string, kind: 'queue' | 'steer', text = id) => ({ id, kind, text, at: 0 })

describe('composer delivery keys', () => {
  it('Enter sends when idle; while busy Enter queues and mod+Enter steers', () => {
    expect(deliveryForKey(key({}), false)).toBe('send')
    expect(deliveryForKey(key({ ctrlKey: true }), false)).toBe('send')
    expect(deliveryForKey(key({}), true)).toBe('queue')
    expect(deliveryForKey(key({ metaKey: true }), true)).toBe('steer')
    expect(deliveryForKey(key({ ctrlKey: true }), true)).toBe('steer')
  })
  it('Shift+Enter, IME composition and other keys never send', () => {
    expect(deliveryForKey(key({ shiftKey: true }), true)).toBeNull()
    expect(deliveryForKey(key({ isComposing: true }), false)).toBeNull()
    expect(deliveryForKey(key({ key: 'a' }), true)).toBeNull()
  })
})

describe('queue panel view', () => {
  it('splits steering from queued and titles the panel', () => {
    const v = queueView([item('a', 'queue'), item('b', 'steer'), item('c', 'queue')], true)
    expect(v.steers.map((i) => i.id)).toEqual(['b'])
    expect(v.queued.map((i) => i.id)).toEqual(['a', 'c'])
    expect(v.paused).toBe(false)
    expect(v.title).toBe('1 steering message · 2 queued')
    expect(v.hint).toMatch(/next step/)
    expect(queueView([item('a', 'queue')], true).hint).toMatch(/finishes/)
  })
  it('is paused when idle with items left (a stopped turn)', () => {
    const v = queueView([item('a', 'queue')], false)
    expect(v.paused).toBe(true)
    expect(v.title).toBe('Queue paused · 1 queued')
    expect(queueView([], false).paused).toBe(false)
  })
  it('previews one line', () => {
    expect(previewText('a\n\n  b   c')).toBe('a b c')
    expect(previewText('x'.repeat(200), 10)).toBe('x'.repeat(9) + '…')
  })
})
