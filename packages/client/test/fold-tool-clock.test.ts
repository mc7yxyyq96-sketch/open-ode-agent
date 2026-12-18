import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState, type ToolItem } from '../src'

const call = { type: 'tool.call', seq: 1, toolCallId: 't', name: 'Bash', input: {} } as const
const result = { type: 'tool.result', seq: 4, toolCallId: 't', name: 'Bash', output: '', isError: false } as const
const permission = { type: 'permission.request', seq: 2, toolCallId: 't', name: 'Bash', input: {}, reason: 'exec', requestId: 'r' } as const

describe('server-side tool timing', () => {
  it('excludes the approval wait even when the client replays everything at once', () => {
    const started = applyEvent(emptyState(), { ...call, toolEventAt: 20 })
    const waiting = applyEvent(started, permission)
    const run = applyEvent(waiting, { type: 'permission.result', seq: 3, toolCallId: 't', requestId: 'r', decision: 'approve', toolEventAt: 12000 })
    const finished = applyEvent(run, { ...result, toolEventAt: 12500, isError: true })
    expect(finished.items[0]).toMatchObject({ status: 'error', durationMs: 500 })
    expect(applyEvent(finished, { ...result, toolEventAt: 13000 })).toBe(finished)
    const denied = applyEvent(waiting, { type: 'permission.result', seq: 3, toolCallId: 't', requestId: 'r', decision: 'deny', toolEventAt: 12000 })
    expect(applyEvent(denied, { ...result, toolEventAt: 12300 }).items[0]).not.toHaveProperty('durationMs')
  })
  it('does not invent time for older, incomplete or backwards clocks', () => {
    for (const [start, end] of [[undefined, undefined], [undefined, 50], [50, undefined], [55, 50]]) {
      const st = applyEvent(emptyState(), { ...call, toolEventAt: start })
      expect(applyEvent(st, { ...result, toolEventAt: end }).items[0]).not.toHaveProperty('durationMs')
    }
  })
  it('keeps each concurrent call on its own clock', () => {
    let st = applyEvent(emptyState(), { ...call, toolEventAt: 100 })
    st = applyEvent(st, { ...call, seq: 2, toolCallId: 'second', toolEventAt: 200 })
    st = applyEvent(st, { ...result, seq: 3, toolCallId: 'second', toolEventAt: 224 })
    st = applyEvent(st, { ...result, toolEventAt: 500 })
    expect(st.items.map(t => (t as ToolItem).durationMs)).toEqual([400, 24])
  })
})
