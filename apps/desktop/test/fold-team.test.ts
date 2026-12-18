// @vitest-environment jsdom
import { TASK_TOOL, type AgentClient, type ToolItem } from '@ode/client'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { agentRows, type AgentRow } from '../src/renderer/src/lib/agents'
import { foldTeam, teamProgress, teamRoleOf } from '../src/renderer/src/lib/fold-team'
import { structuralItemsKey } from '../src/renderer/src/lib/stream-memo'
import { FoldTeam } from '../src/renderer/src/ui/FoldTeam'
import { useAppSubAgents } from '../src/renderer/src/ui/app-subagents'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const member = (id: string, state: AgentRow['state'] = 'running'): AgentRow => ({
  id, state, toolCallId: id + '-tool', description: 'Job ' + id, role: 'research', steps: 0,
})
const task = (id: string, calls: ToolItem[] = [], depends_on: string[] = [], done = false): ToolItem => ({
  kind: 'tool', id: id + '-tool', name: TASK_TOOL, input: { id, depends_on }, status: done ? 'done' : 'running',
  agent: { id, description: 'Job ' + id, role: 'research', items: calls, status: done ? 'done' : 'running' },
})
const run: ToolItem = { kind: 'tool', id: 'run', name: 'Bash', input: { command: 'secret' }, status: 'running' }

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
  setLangPref('en')
})
afterEach(() => {
  act(() => root.unmount())
  setLangPref('en')
  vi.useRealTimers()
})

describe('fold team leaf', () => {
  it('counts actual reports for this request, even if a failed Task has no child session', () => {
    const key = 'team-1234567890abcdef-'
    const report = (role: string) => ({ ...task(key + role, [], [], true), output: 'report' })
    const two = [report('analyst'), report('challenger')]
    expect(teamRoleOf(key + 'analyst')).toBe('analyst')
    expect(teamRoleOf('customer-analyst')).toBeUndefined()
    expect(teamProgress([task('normal')], true)).toBeUndefined()
    expect(teamProgress([task(key + 'analyst')], true)).toBe('reading')
    expect(teamProgress(two, true)).toBe('checking')
    expect(teamProgress(two, false)).toBe('incomplete')
    expect(teamProgress([...two, report('verifier')], false)).toBe('reported')
    const denied = { ...report('verifier'), status: 'denied' as const, agent: undefined }
    const progress = teamProgress([...two, denied], false)
    expect(progress).toBe('incomplete')
    act(() => root.render(createElement(FoldTeam, { rows: agentRows(two), progress, onOpen: vi.fn(), onAll: vi.fn() })))
    expect(host.querySelector('.fold-team-all')?.textContent).toBe('Incomplete team analysis')
    expect(teamProgress([...two, denied, { kind: 'user', id: 'next', text: 'next' }], true)).toBeUndefined()
  })

  it('draws only completed dependencies and real child links, never parallelism alone', () => {
    const rows = [member('a'), member('b'), member('c')]
    const items = [task('a'), task('b', [], ['a']), task('c')]
    expect(foldTeam(rows, items).links).toEqual([])
    rows[0].state = 'done'
    items[0] = task('a', [], [], true)
    rows[2].parentAgentId = 'b'
    expect(foldTeam(rows, items).links).toEqual([
      { from: 0, to: 1, kind: 'dependency', active: true },
      { from: 1, to: 2, kind: 'parent', active: true },
    ])
  })

  it('brings an approval into view even if three other agents are already running', () => {
    const rows = [member('a'), member('b'), member('c'), member('d', 'awaiting')]
    expect(foldTeam(rows, []).members.map(({ row }) => row.id)).toEqual(['a', 'b', 'd'])
  })

  it('keeps the working children on stage and all others accessible, opening by id even for duplicate roles', () => {
    const onOpen = vi.fn()
    const onAll = vi.fn()
    const show = (rows: AgentRow[]) => act(() => root.render(createElement(FoldTeam, { rows, onOpen, onAll, selected: 'waiting' })))
    show([])
    expect(host.children).toHaveLength(0)
    show([member('only')])
    expect(host.querySelector('.fold-team-stage')?.getAttribute('data-count')).toBe('1')
    show([member('old', 'done'), member('failed', 'failed'), member('stopped', 'interrupted'), member('working'), member('waiting', 'awaiting')])
    expect(host.querySelectorAll('.fold-team-stage [data-agent-id]')).toHaveLength(3)
    expect(host.querySelectorAll('.fold-team-stack [data-agent-id]')).toHaveLength(2)
    expect(host.querySelector('[aria-current=true]')?.textContent).toContain('Needs approval')
    act(() => setLangPref('zh-CN'))
    expect(host.querySelector('.fold-team-stage [data-agent-id=waiting]')?.textContent).not.toContain('Needs approval')
    for (const b of host.querySelectorAll<HTMLButtonElement>('button')) act(() => b.click())
    expect(onAll).toHaveBeenCalledOnce()
    expect(onOpen.mock.calls.flat().sort()).toEqual(['failed', 'old', 'stopped', 'waiting', 'working'])
  })

  it('shows running tool names without their arguments, omitting stale operations from an awakened helper', () => {
    const items = [task('live', [run])]
    const rows = agentRows(items)
    act(() => root.render(createElement(FoldTeam, { rows, items, onOpen: vi.fn(), onAll: vi.fn() })))
    expect(host.textContent).toContain('Bash')
    expect(host.innerHTML).not.toContain('secret')
    expect(foldTeam([{ ...rows[0], live: 'helper' }], items).members[0].tool).toBeUndefined()
  })
})

function harness(client: unknown) {
  const setPanel = vi.fn()
  let current: ReturnType<typeof useAppSubAgents>
  function Harness({ sid, items }: { sid: string; items: ToolItem[] }) {
    current = useAppSubAgents({ sid, items, structKey: structuralItemsKey(items), client: client as AgentClient, fold: true, busy: false, panel: null, setPanel })
    return null
  }
  return {
    show: (sid: string, items: ToolItem[] = []) => act(async () => root.render(createElement(Harness, { sid, items }))),
    state: () => current,
    setPanel,
  }
}

describe('fold sub-agent state', () => {
  it('discovers, refreshes and retires a helper without opening the Agents panel or reading any transcript', async () => {
    vi.useFakeTimers()
    const agents = vi.fn().mockResolvedValueOnce([{ ...member('live'), status: 'running', live: 'helper' }]).mockResolvedValue([])
    const client = { agents, agentTranscript: vi.fn() }
    const view = harness(client)
    await view.show('session')
    expect(view.state().rowsAgents[0].id).toBe('live')
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
    expect(view.state().rowsAgents).toHaveLength(0)
    expect(agents).toHaveBeenCalledTimes(2)
    expect(view.setPanel).not.toHaveBeenCalled()
    expect(client.agentTranscript).not.toHaveBeenCalled()
  })

  it('refreshes nested approvals even with no change in completed tool count', async () => {
    const view = harness({ agents: async () => [] })
    await view.show('a', [task('child', [run])])
    expect(view.state().rowsAgents[0].state).toBe('running')
    await view.show('a', [task('child', [{ ...run, status: 'awaiting' }])])
    expect(view.state().rowsAgents[0].state).toBe('awaiting')
    expect(view.setPanel).not.toHaveBeenCalled()
  })

  it('ignores delayed lists, transcript responses and stale callbacks after switching sessions, even on return', async () => {
    let resolveList!: (data: unknown[]) => void
    let resolveTx!: (data: unknown) => void
    const agents = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveList = resolve })).mockResolvedValue([])
    const agentTranscript = vi.fn(() => new Promise((resolve) => { resolveTx = resolve }))
    const view = harness({ agents, agentTranscript })
    await view.show('a', [task('child')])
    act(() => { view.state().openAgent('child'); view.state().loadTranscript('child') })
    const stale = view.state().childTalk!
    await view.show('b')
    expect(view.state().agentSel).toBeNull()
    expect(view.state().rowsAgents).toEqual([])
    await view.show('a')
    await act(async () => {
      stale.onSent()
      resolveList([{ ...member('old'), status: 'running' }])
      resolveTx({ messages: [] })
    })
    expect(agents).toHaveBeenCalledTimes(3)
    expect(agentTranscript).toHaveBeenCalledTimes(1)
    expect(view.state().rowsAgents).toEqual([])
    expect(view.state().agentTx).toBeUndefined()
  })
})
