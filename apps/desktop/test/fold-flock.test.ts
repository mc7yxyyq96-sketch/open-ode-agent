import { applyEvent, emptyState, historyToItems, type ChatItem, type ToolItem } from '@ode/client'
import { describe, expect, it } from 'vitest'
import { dynamicTeamCalls, teamCalls } from '../../../packages/core/src/engine/team-turn'
import { foldFlocks } from '../src/renderer/src/lib/fold-flock'
import { foldSources, readersOf } from '../src/renderer/src/lib/fold-sources'
import { structuralItemsKey } from '../src/renderer/src/lib/stream-memo'
import { teamRoleOf } from '../src/renderer/src/lib/fold-team'

const brief = 'Compare the bids.'
const tasks = [
  { title: 'Costs', instruction: 'Compare the prices with tax.' },
  { title: 'Delivery', instruction: 'Check delivery dates.' },
  { title: 'Warranty', instruction: 'Check the warranty terms.' },
]
const user: ChatItem = { kind: 'user', id: 'u', text: brief }
const read: ToolItem = { kind: 'tool', id: 'r', name: 'Read', input: { file_path: 'bid.md' }, status: 'running' }

// Use the engine's actual role IDs, display titles and dependency graph.
function dispatch(count = 2) {
  const plan = { toolName: 'PlanTeam', input: { tasks: tasks.slice(0, count) } }
  return dynamicTeamCalls([plan], brief, 4)!
}
function queued({ toolCallId, toolName, input }: ReturnType<typeof teamCalls>[number]): ToolItem {
  return { kind: 'tool', id: toolCallId, name: toolName, input, status: 'running' }
}
function start(call: ToolItem, items: ToolItem[] = []): ToolItem {
  const { description, subagent_type: role } = call.input
  return { ...call, agent: { id: 'child-' + call.id, description, role, status: 'running', model: 'mock/' + role, items } }
}
function finish(call: ToolItem): ToolItem {
  return { ...call, status: 'done', output: 'Report', agent: { ...start(call).agent!, status: 'done', summary: 'Report' } }
}

describe('dynamic fold collaboration', () => {
  it('refreshes the transcript on an approval request even when the number of tools is unchanged', () => {
    const [first, ...other] = dispatch().map(queued)
    const before = [user, start(first!, [read]), ...other]
    const after = [user, start(first!, [{ ...read, status: 'awaiting' }]), ...other]
    expect(structuralItemsKey(after)).not.toEqual(structuralItemsKey(before))
    expect(foldFlocks(before, true)).toHaveLength(1)
    expect(foldFlocks(after, true)).toEqual([])
  })

  it.each([2, 3])('reopens %i actual reader assignments and the verifier using persisted Task results', (count) => {
    const calls = dispatch(count)
    const results = calls.map(({ toolCallId, toolName, input }) => ({
      type: 'tool-result', toolCallId, toolName,
      output: { type: 'text', value: 'Reported\n\n[' + input.subagent_type + ' agent · done · 1 tool call · 1.2k tokens · 2.4s · session child-' + toolCallId + ']' },
    }))
    const reopen = (n: number) => historyToItems([
      { role: 'user', content: brief },
      { role: 'assistant', content: calls.map(({ toolCallId, toolName, input }) => ({ type: 'tool-call', toolCallId, toolName, input })) },
      { role: 'tool', content: results.slice(0, n) },
    ]).items
    const items = reopen(results.length)
    const [flock] = foldFlocks(items, false)
    expect(flock).toMatchObject({ latest: true, incomplete: false, reports: count, reviewer: { state: 'done' } })
    expect(flock!.readers.map((r) => r.call.agent?.description)).toEqual(tasks.slice(0, count).map((t) => t.title))
    const stored = calls.slice(0, count).map(({ toolCallId }) => ({ id: 'child-' + toolCallId, toolCallId, readPaths: ['bid.md'] }))
    const files = foldSources(items, '/workspace', stored)
    expect(files).toHaveLength(1)
    expect(readersOf(files[0]!).sort()).toEqual(stored.map((r) => r.id).sort())

    // historyToItems labels a bare tool-call "done". It is not a receipt.
    expect(foldFlocks(reopen(count), false)[0]).toMatchObject({ reports: count, incomplete: true, reviewer: { state: 'interrupted' } })
    expect(foldFlocks(reopen(1), false)[0]).toMatchObject({ reports: 1, incomplete: true })
  })

  it('distinguishes queued, running, pause requested and paused children, keeping the second analyst distinct', () => {
    const [a, b, c, review] = dispatch(3).map(queued)
    const first = start(a!, [{ ...read, id: 'g', name: 'Grep' }, read])
    expect(teamRoleOf(c!.input.id)).toBe('analyst')
    const target = { toolCallId: c!.id, agentId: 'child-' + c!.id }
    const before = { ...emptyState(), busy: true, items: [first, b!, c!, review!] }
    let live = applyEvent(before, {
      type: 'subagent.start', seq: 1, ...target, role: c!.input.subagent_type,
      description: c!.input.description, model: 'mock/analyst', control: 'running',
    })
    expect(foldFlocks(live.items, live.busy)[0]).toMatchObject({
      readers: [{ state: 'running', tool: 'Read' }, { state: 'waiting' }, { state: 'running', call: { agent: { model: 'mock/analyst' } } }],
      reviewer: { state: 'waiting' }, reports: 0, incomplete: false,
    })
    for (const control of ['requested', 'paused', 'running'] as const) {
      live = applyEvent(live, { type: 'subagent.control', seq: live.lastSeq + 1, ...target, control })
      expect(foldFlocks(live.items, live.busy)[0]!.readers.map((r) => r.state)).toEqual(['running', 'waiting', control])
    }
    const reviewing = [finish(first), finish(b!), finish(c!), start(review!)]
    expect(foldFlocks(reviewing, true)[0]).toMatchObject({ reports: 3, incomplete: false, reviewer: { state: 'running' } })
  })

  it('requires both a child report and its Task receipt before counting a handoff', () => {
    const calls = dispatch().map(queued).map(finish)
    const first = calls[0]!
    const view = () => foldFlocks(calls, true)[0]!
    first.status = 'running'
    first.output = undefined
    expect(view()).toMatchObject({ reports: 1, incomplete: false })
    first.status = 'done'
    first.output = '  '
    expect(view()).toMatchObject({ reports: 1, incomplete: true })
    first.output = 'stats only'
    first.agent!.summary = '  '
    expect(view()).toMatchObject({ reports: 1, incomplete: true })
    first.agent = undefined
    expect(view()).toMatchObject({ reports: 1, incomplete: true })
  })

  it('does not count failed or rejected reports, or claim a skipped verification succeeded', () => {
    const calls = dispatch().map(queued)
    const a = finish(calls[0]!)
    a.agent!.status = 'failed'
    const b = { ...calls[1]!, status: 'error' as const, isError: true, output: 'Plan rejected: invalid task' }
    const review = { ...calls[2]!, status: 'error' as const, isError: true, output: 'Skipped: failed dependency' }
    expect(foldFlocks([a, b, review], false)[0]).toMatchObject({
      readers: [{ state: 'failed' }, { state: 'failed' }], reviewer: { state: 'skipped' }, reports: 0, incomplete: true,
    })
  })

  it('leaves both parent and child permission prompts in their normal Task cards', () => {
    const calls = dispatch().map(queued)
    const reader = calls[0]!
    expect(foldFlocks([{ ...reader, status: 'awaiting' }, ...calls.slice(1)], true)).toEqual([])
    const awaiting = start(reader, [{ ...read, status: 'awaiting' }])
    expect(foldFlocks([awaiting, ...calls.slice(1)], true)).toEqual([])
  })

  it('rejects unrelated, partial, reordered, fragmented or malformed dispatches', () => {
    const calls = dispatch().map(queued)
    const a = calls[0]!, b = calls[1]!, v = calls[2]!
    const withInput = (call: ToolItem, extra: object) => ({ ...call, input: { ...call.input, ...extra } })
    const invalid: ChatItem[][] = [
      teamCalls('brief', brief).map(queued), [a, b], [b, a, v], [a, read, b, v], [a, user, b, v],
      [a, { ...b, id: a.id }, v], [a, { ...b, name: 'Read' }, v],
      [a, withInput(b, { worktree: 'isolated' }), v], [a, withInput(b, { isolation: true }), v],
      [a, withInput(b, { subagent_type: 'analyst' }), v], [a, withInput(b, { description: null }), v],
      [a, withInput(b, { depends_on: [a.input.id] }), v],
      [a, b, withInput(v, { depends_on: [a.input.id, a.input.id] })],
      [a, b, withInput(v, { depends_on: [a.input.id] })],
    ]
    for (const items of invalid) expect(foldFlocks(items, true)).toEqual([])
  })

  it('never reanimates old tasks on new turns or automatic continuation, but steering stays in the same turn', () => {
    const calls = dispatch().map(queued)
    const old = [user, start(calls[0]!, [read]), ...calls.slice(1)]
    const next: ChatItem = { ...user, id: 'u2', text: 'Next request' }
    const auto: ChatItem = { kind: 'auto-continue', id: 'auto', helpers: ['h-2'] }
    expect(foldFlocks([...old, { ...next, steered: true }], true)[0]).toMatchObject({ latest: true, incomplete: false })
    expect(foldFlocks(old, false)[0]).toMatchObject({ latest: true, incomplete: true })
    for (const turn of [next, auto]) {
      const [previous, active] = foldFlocks([...old, turn, ...dispatch(3).map(queued)], true)
      expect(previous).toMatchObject({ latest: false, incomplete: true, reviewer: { state: 'interrupted' } })
      expect(previous!.readers[0]!.tool).toBeUndefined()
      expect(active).toMatchObject({ latest: true, incomplete: false, reviewer: { state: 'waiting' } })
    }
  })
})
