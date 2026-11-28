import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState } from '../src/state'
import type { ToolItem } from '../src/state'
import type { WireEvent } from '@ode/server'

let seq = 0
const call = (id: string, name = 'Split'): WireEvent => ({ seq: ++seq, type: 'tool.call', toolCallId: id, name, input: {} })
const progress = (id: string, status: 'queued' | 'running' | 'done'): WireEvent => ({ seq: ++seq, type: 'split.task', toolCallId: 's', task: { id, description: id, status, tests: 'not-reported' } })
describe('Split progress in client state', () => {
  it('upserts task states without moving cards or duplicating them', () => {
    let state = applyEvent(emptyState(), call('s'))
    for (const event of [progress('one', 'queued'), progress('two', 'queued'), progress('one', 'running'), progress('one', 'done')]) state = applyEvent(state, event)
    expect((state.items[0] as ToolItem).parallel?.map((task) => [task.id, task.status])).toEqual([['one', 'done'], ['two', 'queued']])
  })
  it('keeps each synthetic child Task separately addressable for approvals', () => {
    let state = applyEvent(emptyState(), call('s'))
    state = applyEvent(state, call('s:0', 'Task'))
    state = applyEvent(state, { seq: ++seq, type: 'subagent.start', toolCallId: 's:0', agentId: 'child', role: 'build', description: 'child', model: 'mock/scripted' })
    state = applyEvent(state, { seq: ++seq, type: 'tool.call', toolCallId: 'write', name: 'Write', input: {}, agent: { id: 'child', toolCallId: 's:0', role: 'build' } })
    expect(state.items).toHaveLength(2)
    expect((state.items[1] as ToolItem).agent?.items[0]?.id).toBe('write')
  })
  it('retains final task snapshots after the outer Split result arrives', () => {
    let state = applyEvent(applyEvent(emptyState(), call('s')), progress('one', 'done'))
    state = applyEvent(state, { seq: ++seq, type: 'tool.result', toolCallId: 's', name: 'Split', output: '{"tasks":[]}', isError: false })
    expect((state.items[0] as ToolItem).parallel?.[0]?.status).toBe('done')
  })
})
