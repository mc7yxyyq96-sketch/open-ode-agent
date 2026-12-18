// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, ToolItem } from '@ode/client'
import type { SplitRetry } from '@ode/server'
import { setLangPref } from '../src/renderer/src/i18n'
import { FoldLeaf, FoldMini } from '../src/renderer/src/ui/FoldWorkspace'
import type { AgentRow } from '../src/renderer/src/lib/agents'

const { context } = vi.hoisted(() => ({
  context: { records: [] as SplitRetry[], offline: false, openChild: vi.fn(), goToTask: vi.fn() },
}))
vi.mock('../src/renderer/src/ui/SplitRetryContext', () => ({ useSplitRetries: () => context }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLElement
const noop = () => {}
const onOpen = vi.fn()
const tasks = ['Price', 'Delivery'].map((description, i) => ({
  id: 's:' + i, description, status: i ? 'failed' as const : 'done' as const, tests: 'not-reported' as const,
}))
const row: AgentRow = { toolCallId: 's:0', id: 'a', description: 'Price', state: 'done', role: 'build', steps: 0 }
const team = { rows: [row], onOpen, onAll: noop, busy: false }
const shelf = { sid: 'parent', sessions: [], sources: [], todos: [], onSession: noop, onSource: noop, onRemove: noop,
  onReview: noop, onWorktree: noop, onRefresh: noop, onPlan: noop, onSearch: noop, onFindFile: noop }
const split: ToolItem = { kind: 'tool', name: 'Split', id: 's', status: 'error', input: {}, parallel: tasks }
const retry = (status: SplitRetry['status']): SplitRetry => ({
  sessionId: 'parent', toolCallId: 's', taskId: 's:1', childSessionId: 'child', id: 'attempt',
  requestId: 'request', status, task: { ...tasks[1]!, report: 'private report' }, createdAt: 1, updatedAt: 2,
})
const leaf = (items: ChatItem[] = [split], rows = team.rows) => act(() => root.render(createElement(FoldLeaf, {
  ...team, rows, items, shelf, files: [], onGit: noop, onFolder: noop, onHistory: noop, onNew: noop,
})))
const mini = (sid = 'parent', items: ChatItem[] = [split]) => act(() => root.render(createElement(FoldMini, {
  ...team, title: 'Parallel review', sid, items, waiting: false, onRestore: noop,
})))
const members = () => [...host.querySelectorAll<HTMLButtonElement>('.fr-member')]
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  setLangPref('en')
  context.offline = false
  context.records = [retry('running')]
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  vi.clearAllMocks()
})

describe('retry workers in the open and compact leaf', () => {
  it('keeps siblings in Split order, links the original transcript and opens only the live retry for approval', () => {
    leaf()
    expect(members().map(el => el.querySelector('bdi')!.textContent)).toEqual(['Price', 'Delivery'])
    expect(members().map(el => el.querySelector('.fold-worker')!.getAttribute('data-pose'))).toEqual(['done', 'writing'])
    expect(host.innerHTML).not.toContain('private report')
    act(() => members()[0]!.click())
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('a')
    const pending = retry('awaiting')
    context.records = [pending, retry('failed')]
    leaf()
    expect(members()[1]!.textContent).toContain('Needs you')
    act(() => members()[1]!.click())
    expect(context.openChild).toHaveBeenCalledExactlyOnceWith(pending)
    act(() => host.querySelector<HTMLButtonElement>('.fr-open')!.click())
    expect(context.goToTask).toHaveBeenCalledExactlyOnceWith(pending)
  })

  it('replays result-only tasks in compact mode and updates the matching retry after interruption', () => {
    const items = [{ ...split, parallel: undefined, output: JSON.stringify({ tasks }) }]
    setLangPref('zh-CN')
    context.records = [retry('stopping')]
    mini('parent', items)
    expect(members()[1]!.textContent).toContain('正在停止')
    const stopped = retry('interrupted')
    context.records = [stopped]
    mini('parent', items)
    expect(members()[1]!.textContent).toContain('已中断')
    expect(members()[1]!.querySelector('.fold-worker')!.getAttribute('data-pose')).toBe('paused')
    act(() => host.querySelector<HTMLButtonElement>('.fr-open')!.click())
    expect(context.goToTask).toHaveBeenCalledExactlyOnceWith(stopped)
    mini('unrelated', items)
    expect(members()).toHaveLength(0)
  })

  it('does not displace an active team, independent new turn, missing task or newer Split', () => {
    leaf([split], [{ ...row, state: 'awaiting' }])
    expect(members()).toHaveLength(0)
    expect(host.querySelector('.fold-team')).toBeTruthy()
    leaf([split, { kind: 'user', id: 'next', text: 'Another task' }])
    expect(members()).toHaveLength(0)
    leaf([split, { ...split, id: 'another' }])
    expect(members()).toHaveLength(0)
    context.records = [{ ...retry('done'), taskId: 'unrelated' }]
    mini()
    expect(members()).toHaveLength(0)
  })

  it('never displays a test failure as a successful retry or uses a worker session before it is known', () => {
    const queued = { ...retry('queued'), childSessionId: undefined }
    context.records = [queued]
    mini()
    act(() => members()[1]!.click())
    expect(context.openChild).not.toHaveBeenCalled()
    expect(context.goToTask).toHaveBeenCalledExactlyOnceWith(queued)
    context.records = [{ ...retry('done'), task: { ...tasks[1]!, status: 'done', tests: 'failed' } }]
    leaf()
    expect(members()[1]!.textContent).toContain('Tests failed')
    expect(members()[1]!.querySelector('.fold-worker')!.getAttribute('data-pose')).toBe('failed')
  })

  it('pauses stale live workers until the retry records are available again', () => {
    const pending = retry('awaiting')
    context.records = [pending]
    context.offline = true
    mini()
    expect(members()[0]!.textContent).toContain('Done')
    expect(members()[1]!.textContent).toContain('Out of sync')
    expect(members()[1]!.querySelector('.fold-worker')!.getAttribute('data-pose')).toBe('paused')
    act(() => members()[1]!.click())
    expect(context.goToTask).toHaveBeenCalledExactlyOnceWith(pending)
    expect(context.openChild).not.toHaveBeenCalled()
    context.offline = false
    mini()
    expect(members()[1]!.textContent).toContain('Needs you')
  })

  it('prioritizes an approval over another retry that is still writing', () => {
    const pending = retry('awaiting')
    const writing = { ...retry('running'), id: 'other', taskId: 's:0', task: tasks[0]!, childSessionId: 'second' }
    context.records = [writing, pending]
    mini()
    expect(members().map(el => el.querySelector('.fold-worker')!.getAttribute('data-pose'))).toEqual(['writing', 'waiting'])
    act(() => members()[0]!.click())
    expect(context.openChild).toHaveBeenCalledExactlyOnceWith(writing)
    act(() => host.querySelector<HTMLButtonElement>('.fr-open')!.click())
    expect(context.goToTask).toHaveBeenCalledExactlyOnceWith(pending)
  })

  it('locates a sibling in the chat when replay has no sub-agent transcript', () => {
    leaf([{ ...split, parallel: undefined, output: 'Error: ' + JSON.stringify({ tasks }) }], [])
    act(() => members()[0]!.click())
    expect(context.goToTask).toHaveBeenCalledExactlyOnceWith({ sessionId: 'parent', toolCallId: 's', taskId: 's:0' })
    expect(context.openChild).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('keeps a retry transcript read-only without covering live tools or permissions', () => {
    const onHistory = vi.fn()
    const onCollapse = vi.fn()
    const props = {
      ...team, items: [split], retryTranscript: true, shelf: { ...shelf, cwd: '/private/parent' },
      files: [{ id: 'f', name: 'draft.csv' }], onAttach: noop, onGit: noop, onFolder: noop,
      onHistory, onCollapse, onNew: noop, onConnect: noop,
    }
    act(() => root.render(createElement(FoldLeaf, props)))
    expect(host.querySelector('.fr-heading')?.textContent).toBe('Retry log')
    expect(host.querySelector('.fr-readonly')?.textContent).toBe('Read-only transcript')
    expect(host.querySelector('.fold-pocket, .fold-shelf, .fold-team, .fold-retry, input[type="file"]')).toBeNull()
    const controls = [...host.querySelectorAll<HTMLButtonElement>('.fold-leaf-head button')]
    expect(controls).toHaveLength(2)
    act(() => controls.forEach(button => button.click()))
    expect(onHistory).toHaveBeenCalledOnce()
    expect(onCollapse).toHaveBeenCalledOnce()
    act(() => setLangPref('zh-CN'))
    for (const status of ['running', 'awaiting'] as const) {
      const tool: ToolItem = { id: 't', kind: 'tool', name: 'Bash', status, input: { command: 'pnpm test' } }
      act(() => root.render(createElement(FoldLeaf, { ...props, busy: true, tool })))
      expect(host.querySelector('.fr-heading')?.textContent).toBe('重试记录')
      expect(host.querySelector('.fold-live')).toBeTruthy()
      expect(host.querySelector('.fr-readonly')).toBeNull()
    }
  })
})
