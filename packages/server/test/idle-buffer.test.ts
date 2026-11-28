import { describe, expect, it } from 'vitest'
import { IDLE_FIELD_MAX, trimIdleBuffer } from '../src/idle-buffer'

const ev = (e: Record<string, unknown>, seq: number) => ({ ...e, seq }) as any

describe('BL-303c: idle replay buffer trim', () => {
  it('shortens huge string fields in tool.call inputs, keeps the head and a note', () => {
    const big = 'x'.repeat(2_000_000)
    const buf = [ev({ type: 'turn.start', text: 'go' }, 1), ev({ type: 'tool.call', toolCallId: 't1', name: 'Write', input: { file_path: 'a.txt', content: big, nested: { edits: [{ new_string: big }] } } }, 2)]
    const out = trimIdleBuffer(buf)
    expect(out).not.toBe(buf)
    expect(out[0]).toBe(buf[0])
    const input = (out[1] as any).input
    expect(input.file_path).toBe('a.txt')
    expect(input.content.length).toBeLessThan(IDLE_FIELD_MAX)
    expect(input.content.startsWith('xxxx')).toBe(true)
    expect(input.content).toMatch(/more characters not kept for replay/)
    expect(input.nested.edits[0].new_string.length).toBeLessThan(IDLE_FIELD_MAX)
    expect((out[1] as any).seq).toBe(2)
    expect(JSON.stringify(out).length).toBeLessThan(20_000)
    // the original event objects are not mutated
    expect((buf[1] as any).input.content.length).toBe(2_000_000)
  })

  it('returns the same array when nothing is too big; never touches permission requests', () => {
    const small = [ev({ type: 'tool.call', toolCallId: 't', name: 'Read', input: { file_path: 'a' } }, 1)]
    expect(trimIdleBuffer(small)).toBe(small)
    const ask = [ev({ type: 'permission.request', requestId: 'r', tool: 'Write', input: { content: 'y'.repeat(IDLE_FIELD_MAX + 10) } }, 1)]
    expect(trimIdleBuffer(ask)).toBe(ask)
  })
})
