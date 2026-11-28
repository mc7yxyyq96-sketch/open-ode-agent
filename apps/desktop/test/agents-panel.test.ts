import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@ode/client'
import type { SubagentSummary } from '@ode/server'
import { agentRows, agentsBadge, agentsSummary, awaitingChildren, childTranscript, elapsedMs, fmtCost, fmtElapsed, fmtTokens, isActive, isExternalRow, liveKey, shortModel } from '../src/renderer/src/lib/agents'

// BL-027: pure helpers behind the Agents side panel and the child transcript viewer.

const child = (id: string, status: string) => ({ kind: 'tool', id, name: 'Read', input: {}, status }) as any
const task = (tcid: string, agent: Record<string, unknown>): ChatItem =>
  ({ kind: 'tool', id: tcid, name: 'Task', input: { description: 'd', subagent_type: 'explore' }, status: 'running', agent: { description: '', role: 'explore', status: 'running', items: [], ...agent } }) as any
const stored = (over: Partial<SubagentSummary>): SubagentSummary =>
  ({ id: 'c1', role: 'explore', description: 'Map it', model: 'deepseek/deepseek-chat', createdAt: '2026-10-29T10:00:00.000Z', updatedAt: '2026-10-29T10:00:05.000Z', status: 'done', ...over }) as SubagentSummary

describe('agentRows', () => {
  it('lists stored children when nothing is live', () => {
    const rows = agentRows([], [stored({ durationMs: 4200, tokens: 1500, costUSD: 0.002, toolCalls: 3 })])
    expect(rows).toEqual([
      expect.objectContaining({ id: 'c1', role: 'explore', state: 'done', durationMs: 4200, tokens: 1500, costUSD: 0.002, toolCalls: 3, steps: 3, model: 'deepseek/deepseek-chat', startedAt: Date.parse('2026-10-29T10:00:00.000Z') }),
    ])
  })

  it('merges live Task cards over stored data, keeps card order and derives awaiting', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 'u', text: 'go' } as any,
      task('t1', { id: 'c2', role: 'review', description: 'Review', startedAt: 1000, items: [child('a', 'done'), child('b', 'awaiting')] }),
      task('t2', { id: 'c1', role: 'explore', description: 'Explore', startedAt: 1000, items: [child('x', 'done'), child('y', 'running')] }),
      task('t3', { id: 'c3', role: 'test', description: 'Test', status: 'done', toolCalls: 2, durationMs: 900, tokens: 700, items: [] }),
    ]
    const rows = agentRows(items, [stored({ id: 'old', createdAt: '2026-10-29T09:00:00.000Z' }), stored({ id: 'c1', status: 'running', costUSD: 0.01 })])
    expect(rows.map((r) => [r.id, r.state, r.steps])).toEqual([
      ['old', 'done', 0],
      ['c2', 'awaiting', 1],
      ['c1', 'running', 1],
      ['c3', 'done', 2],
    ])
    // stored-only facts fill gaps in the live row
    expect(rows[2]).toMatchObject({ model: 'deepseek/deepseek-chat', costUSD: 0.01, toolCallId: 't2' })
    expect(rows[3]).toMatchObject({ durationMs: 900, tokens: 700 })
    expect(rows.filter(isActive).map((r) => r.id)).toEqual(['c2', 'c1'])
  })
})

describe('formatting', () => {
  it('elapsed is live while active and recorded once finished', () => {
    expect(elapsedMs({ state: 'running', startedAt: 1000 }, 3500)).toBe(2500)
    expect(elapsedMs({ state: 'awaiting', startedAt: 5000 }, 3000)).toBe(0)
    expect(elapsedMs({ state: 'running' }, 3000)).toBeUndefined()
    expect(elapsedMs({ state: 'done', startedAt: 1, durationMs: 42 }, 9e9)).toBe(42)
    expect(fmtElapsed(undefined)).toBe('—')
    expect(fmtElapsed(420)).toBe('0.4s')
    expect(fmtElapsed(12_400)).toBe('12s')
    expect(fmtElapsed(185_000)).toBe('3m 05s')
    expect(fmtElapsed(3_720_000)).toBe('1h 02m')
  })
  it('cost, tokens and model', () => {
    expect(fmtCost(undefined)).toBeUndefined()
    expect(fmtCost(0.00002)).toBe('<$0.0001')
    expect(fmtCost(0.0123)).toBe('$0.0123')
    expect(fmtCost(1.5)).toBe('$1.50')
    expect(fmtTokens(undefined)).toBeUndefined()
    expect(fmtTokens(950)).toBe('950')
    expect(fmtTokens(1530)).toBe('1.5k')
    expect(shortModel('mock/scripted')).toBeUndefined()
    expect(shortModel('deepseek/deepseek-chat')).toBe('deepseek-chat')
    expect(shortModel(undefined)).toBeUndefined()
  })
  it('summary line and tab badge', () => {
    const r = (state: any) => ({ id: state, role: 'x', description: '', state, steps: 0 })
    expect(agentsSummary([r('running'), r('awaiting'), r('done')]).text).toBe('3 agents · 1 running · 1 waiting on you')
    expect(agentsSummary([r('done'), r('done')]).text).toBe('2 agents · all done')
    expect(agentsSummary([r('done'), r('failed'), r('interrupted')]).text).toBe('3 agents · 1 failed · 1 stopped')
    expect(agentsSummary([r('done')]).counts.done).toBe(1)
    expect(agentsBadge([])).toEqual({ n: '', live: false })
    expect(agentsBadge([r('running'), r('done'), r('done')])).toEqual({ n: '1/3', live: true })
    expect(agentsBadge([r('done'), r('done')])).toEqual({ n: '2', live: false })
  })
})

describe('child transcript', () => {
  it('splits off the brief and keeps tool calls and the report', () => {
    const msgs = [
      { role: 'user', content: 'Map the checkout flow' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'k1', toolName: 'Read', input: { file_path: 'a.ts' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'k1', toolName: 'Read', output: { type: 'text', value: 'x' } }] },
      { role: 'assistant', content: [{ type: 'text', text: 'checkout() calls total()' }] },
      { role: 'user', content: 'follow-up' },
    ]
    const { brief, items } = childTranscript(msgs)
    expect(brief).toBe('Map the checkout flow')
    expect(items.map((i) => i.kind)).toEqual(['tool', 'assistant', 'user'])
    expect(items[0]).toMatchObject({ name: 'Read', status: 'done' })
    expect(items[2]).not.toHaveProperty('index')
    expect(childTranscript([]).brief).toBeUndefined()
  })

  it('live refetch key and pending approvals follow the matching Task card', () => {
    const items = [task('t1', { id: 'c1', items: [child('a', 'done'), child('b', 'awaiting')] })]
    expect(liveKey(items, undefined)).toBe('')
    expect(liveKey(items, 'nope')).toBe('')
    const k1 = liveKey(items, 'c1')
    expect(k1).toBe('running:2:1')
    ;(items[0] as any).agent.items[1].status = 'done'
    expect(liveKey(items, 'c1')).not.toBe(k1)
    ;(items[0] as any).agent.items.push(child('c', 'awaiting'))
    expect(awaitingChildren(items, 'c1').map((c) => c.id)).toEqual(['c'])
    expect(awaitingChildren(items, undefined)).toEqual([])
  })
})

describe('external Task rows (BL-094c)', () => {
  it('are awaiting while the run waits for approval, and have no child session to open', () => {
    const items = [
      { kind: 'tool', id: 'T1', name: 'Task', status: 'awaiting', input: { subagent_type: 'external', agent: 'claude', description: 'd', prompt: 'p' }, agent: { id: 'x1', role: 'external', description: 'd', model: 'external/claude', status: 'running', startedAt: 1, items: [] } },
    ] as any
    const [r] = agentRows(items)
    expect(r).toMatchObject({ id: 'x1', toolCallId: 'T1', role: 'external', state: 'awaiting', model: 'external/claude' })
    expect(isExternalRow(r)).toBe(true)
    expect(isExternalRow({ model: 'deepseek/deepseek-chat' })).toBe(false)
    expect(isExternalRow(undefined)).toBe(false)
  })
})
