// INV-6b: the chat state counts the running turn's own model calls (from its turn.start), for the live spend chip.
import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState } from '../src'

describe('turn usage (INV-6b)', () => {
  it('starts at zero on turn.start, adds every model call (sub-agents too) and keeps the last turn after done', () => {
    let st = applyEvent(emptyState(), { type: 'usage', inputTokens: 900, outputTokens: 10, seq: 1 })
    expect(st.turn).toBeUndefined()
    st = applyEvent(st, { type: 'turn.start', text: 'hi', seq: 2 })
    expect(st.turn).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0, calls: 0 })
    st = applyEvent(st, { type: 'usage', inputTokens: 1000, outputTokens: 200, cacheReadTokens: 800, costUSD: 0.002, seq: 3 })
    st = applyEvent(st, { type: 'usage', inputTokens: 500, outputTokens: 50, agent: { id: 'a1', toolCallId: 'tc1', role: 'explore' }, seq: 4 } as never)
    expect(st.turn).toEqual({ inputTokens: 1500, outputTokens: 250, cacheReadTokens: 800, costUSD: 0.002, calls: 2 })
    expect(st.usage.inputTokens).toBe(2400)
    st = applyEvent(st, { type: 'done', seq: 5 } as never)
    expect(st.turn?.calls).toBe(2)
    st = applyEvent(st, { type: 'turn.start', text: 'again', seq: 6 })
    expect(st.turn?.calls).toBe(0)
    expect(st.usage.inputTokens).toBe(2400)
  })
})
