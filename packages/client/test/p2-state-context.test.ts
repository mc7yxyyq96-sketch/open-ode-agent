import { describe, expect, it } from 'vitest'
import type { SessionDetail, WireEvent } from '@ode/server'
import {
  applyEvent,
  createSessionViewStore,
  emptyState,
  hydrateStateFromDetail,
  syncDetailContext,
} from '../src'

function fakeDetail(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    meta: {
      id: 'sess-1',
      cwd: '/tmp/proj',
      model: 'conn:sub/qwen3.8-max',
      createdAt: '2026-11-16T00:00:00Z',
      updatedAt: '2026-11-16T00:01:00Z',
    },
    mode: 'default',
    busy: false,
    messages: [
      { role: 'user', content: 'Inspect server routes' },
      { role: 'assistant', content: 'All routes checked.' },
    ],
    queue: [],
    jobs: [],
    helpers: [],
    vision: true,
    memory: true,
    experience: true,
    learningSettings: { memory: true, experience: true },
    context: { tokens: 14_250, window: 262_144, threshold: 0.85 },
    ...overrides,
  }
}

describe('Phase 2 client state context hydration & pre-start compaction notices', () => {
  it('hydrates cold detail.context via emptyState, hydrateStateFromDetail, syncDetailContext, and createSessionViewStore', () => {
    const seeded = emptyState({ context: { tokens: 4_800, window: 128_000, threshold: 0.85 } })
    expect(seeded.context).toEqual({ tokens: 4_800, window: 128_000, threshold: 0.85 })

    const detail = fakeDetail()
    const hydrated = hydrateStateFromDetail(detail, [
      {
        id: 'conn:sub' as any,
        label: 'Open Ode Agent Subscription',
        models: ['qwen3.8-max'],
        defaultModel: 'qwen3.8-max',
        thinking: ['low', 'medium', 'high'],
        available: true,
      },
    ])
    expect(hydrated.context).toEqual({ tokens: 14_250, window: 262_144, threshold: 0.85 })
    expect(hydrated.items.map((x) => x.kind)).toEqual(['user', 'assistant'])
    expect(hydrated.settings).toMatchObject({
      provider: 'conn:sub',
      model: 'qwen3.8-max',
      providerLabel: 'Open Ode Agent Subscription',
    })

    const store = createSessionViewStore()
    store.open('sess-1', emptyState())
    expect(store.state.context).toBeUndefined()
    // Late detail sync for a different session is ignored
    store.syncDetail('other-sess', { context: { tokens: 999, window: 8_192, threshold: 0.8 } })
    expect(store.state.context).toBeUndefined()
    // Active session sync updates context cleanly
    store.syncDetail('sess-1', detail)
    expect(store.state.context).toEqual({ tokens: 14_250, window: 262_144, threshold: 0.85 })
    // Identical context returns same state reference
    const prevRef = store.state
    expect(syncDetailContext(prevRef, detail)).toBe(prevRef)

    // Historical detail.usage hydrates into emptyState, hydrateStateFromDetail, and syncDetailContext
    const withUsage = fakeDetail({
      usage: { inputTokens: 12_400, outputTokens: 3_100, cacheReadTokens: 8_000, costUSD: 0.084 },
    })
    expect(hydrateStateFromDetail(withUsage).usage).toEqual({
      inputTokens: 12_400,
      outputTokens: 3_100,
      cacheReadTokens: 8_000,
      costUSD: 0.084,
    })
    store.syncDetail('sess-1', withUsage)
    expect(store.state.usage).toEqual({
      inputTokens: 12_400,
      outputTokens: 3_100,
      cacheReadTokens: 8_000,
      costUSD: 0.084,
    })
    // Calling syncDetailContext again with identical context & already-hydrated usage preserves state reference
    const afterUsageRef = store.state
    expect(syncDetailContext(afterUsageRef, withUsage)).toBe(afterUsageRef)
  })

  it('updates state.context on session.updated (model switch) and context.compacted', () => {
    let st = hydrateStateFromDetail(fakeDetail())
    st = applyEvent(st, {
      type: 'session.updated',
      seq: 1,
      mode: 'default',
      model: 'anthropic/claude-opus-4-8',
      memory: true,
      experience: true,
      context: { tokens: 14_250, window: 1_000_000, threshold: 0.85 },
    } as WireEvent)
    expect(st.context).toEqual({ tokens: 14_250, window: 1_000_000, threshold: 0.85 })

    st = applyEvent(st, { type: 'context.compacting', seq: 2, reason: 'manual', tokens: 14_250 } as WireEvent)
    expect(st.busy).toBe(true)
    st = applyEvent(st, {
      type: 'context.compacted',
      seq: 3,
      reason: 'manual',
      beforeTokens: 14_250,
      afterTokens: 3_100,
      messagesCompacted: 2,
      summary: 'Summarized history',
    } as WireEvent)
    expect(st.busy).toBe(false)
    expect(st.context).toEqual({ tokens: 3_100, window: 1_000_000, threshold: 0.85 })
  })

  it('classifies and deduplicates pre-start compaction notices without leaving busy stuck', () => {
    let st = { ...emptyState({ context: { tokens: 5_000, window: 128_000, threshold: 0.85 } }), busy: true }

    // Clicking Compact twice on a short chat deduplicates consecutive "Nothing to compact yet." notices
    st = applyEvent(st, {
      type: 'context.compact_failed',
      seq: 1,
      reason: 'manual',
      message: 'Nothing to compact yet.',
    } as WireEvent)
    expect(st.busy).toBe(false)
    expect(st.items).toHaveLength(1)
    expect(st.items[0]).toMatchObject({
      kind: 'notice',
      text: 'Nothing to compact yet.',
      compaction: { status: 'skipped', reason: 'manual', code: 'nothing_to_compact' },
    })

    const firstId = st.items[0]!.id
    st = applyEvent(st, {
      type: 'context.compact_failed',
      seq: 2,
      reason: 'manual',
      message: 'Nothing to compact yet.',
    } as WireEvent)
    expect(st.items).toHaveLength(1)
    expect(st.items[0]!.id).toBe(firstId)

    // Busy turn refusal is classified as status: 'busy', code: 'turn_busy'
    st = applyEvent(st, {
      type: 'context.compact_failed',
      seq: 3,
      reason: 'auto',
      message: 'Wait for the running turn to finish.',
    } as WireEvent)
    expect(st.items).toHaveLength(2)
    expect(st.items[1]).toMatchObject({
      kind: 'notice',
      text: 'Wait for the running turn to finish.',
      compaction: { status: 'busy', reason: 'auto', code: 'turn_busy' },
    })
  })
})
