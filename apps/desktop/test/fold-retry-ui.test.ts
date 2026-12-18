// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentClient, ChatItem } from '@ode/client'
import type { SplitRetry, SplitCheck } from '@ode/server'
import { SplitCard } from '../src/renderer/src/ui/Split'
import { SplitRetryProvider, SplitRetryDock } from '../src/renderer/src/ui/SplitRetryContext'
import type { ToolItem } from '../src/renderer/src/lib/group'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const gate = vi.hoisted(() => ({ checks: [] as SplitCheck[], merged: vi.fn(), refresh: vi.fn(), commands: ['node --test'], loading: false, offline: false }))
vi.mock('../src/renderer/src/ui/SplitChecksContext', () => ({ useSplitChecks: () => gate }))
const original = { id: 's:0', description: '筛选交期', branch: 'agent/split-old', status: 'failed' as const, files: 0, tests: 'not-reported' as const }
const saved: ToolItem = { id: 's', kind: 'tool', name: 'Split', status: 'error',
  input: { tasks: [{ description: original.description, prompt: 'private task' }] },
  output: 'Error: ' + JSON.stringify({ tasks: [original] }) + '\n\njob notification' }
const entry = (status: SplitRetry['status'], id = 'attempt-2'): SplitRetry => ({
  sessionId: 'main', toolCallId: 's', taskId: original.id, status, id, childSessionId: 'approval-' + id,
  requestId: 'req-' + id, createdAt: 2000, updatedAt: 3000,
  task: { ...original, status: status === 'awaiting' || status === 'stopping' ? 'running' : status,
    files: 1, branch: 'agent/split-' + id, diff: 'changes-' + id, report: 'report-' + id },
})
const open = vi.fn()
const start = vi.fn()
const stop = vi.fn()
const merge = vi.fn()
const check = vi.fn()
const stopAgent = vi.fn()
let records: SplitRetry[]
const client = {
  splitRetries: async () => ({ retries: records }),
  startSplitRetry: start, stopSplitRetry: stop,
  splitBranchStates: check, mergeSplitBranch: merge, stopAgent,
} as unknown as AgentClient
let host: HTMLDivElement, root: Root
const button = (id: string) => host.querySelector<HTMLButtonElement>('[data-testid="split-' + id + '"]')
const click = (id: string) => act(async () => button(id)!.click())
const select = (id: string) => act(async () => {
  const pick = host.querySelector('select')!
  pick.value = id
  pick.dispatchEvent(new Event('change', { bubbles: true }))
})
function show(item = saved, items: ChatItem[] = [], blockStart?: 'plan' | 'busy') {
  return act(async () => root.render(createElement(SplitRetryProvider, {
    sid: 'main', current: () => 'main', mini: false, unstick: vi.fn(), expand: async () => true, open, items, blockStart,
    client, children: createElement(SplitCard, { item, client, cwd: '/repo' }),
  })))
}
beforeEach(() => {
  setLangPref('zh-CN')
  setFold(true)
  vi.resetAllMocks()
  records = []
  gate.checks = []
  check.mockImplementation(async (_cwd, branches: string[]) => ({
    into: 'main', states: Object.fromEntries(branches.map(b => [b, b === original.branch ? 'included' : 'pending'])),
  }))
  start.mockImplementation(async () => { records = [entry('awaiting')]; return records[0] })
  stop.mockImplementation(async () => { records = [entry('stopping')]; return records[0] })
  merge.mockImplementation(async () => ({ into: 'main', sha: 'a0b1c2d' }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
})

describe('Fold / per-task retry', () => {
  it('replays a partial failure without a false green badge, and Escape cancels the selected action', async () => {
    await show()
    expect(host.textContent).toContain('没有待合并的改动')
    expect(button('included')).toBeNull()
    expect(button('merge')).toBeNull()
    expect(host.textContent).not.toContain('private task')
    await click('rerun')
    expect(document.activeElement?.textContent).toBe('取消')
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(button('confirm-retry')).toBeNull()
    expect(document.activeElement).toBe(button('rerun'))
    expect(start).not.toHaveBeenCalled()
  })
  it('submits only a reference, navigates to the matching approval and stops only that retry', async () => {
    await show()
    await click('rerun')
    await click('confirm-retry')
    expect(start).toHaveBeenCalledWith('main', { toolCallId: 's', taskId: 's:0', requestId: expect.any(String) })
    expect(button('open-child')!.textContent).toContain('查看授权请求')
    expect(host.querySelector('select')!.disabled).toBe(true)
    expect(button('merge')).toBeNull()
    await click('open-child')
    expect(open).toHaveBeenCalledWith('approval-attempt-2')
    await click('stop-retry')
    await click('confirm-stop')
    expect(stop).toHaveBeenCalledWith('main', 'attempt-2')
    expect(stopAgent).not.toHaveBeenCalled()
    expect(button('stop-retry')).toBeNull()
  })
  it('binds the selected version to its own diff, branch, merge result and transcript after reload', async () => {
    records = [entry('done'), entry('done', 'attempt-1')]
    gate.checks = [{
      sessionId: 'main', toolCallId: 's', taskIds: [original.id], id: 'check-1', requestId: 'checked',
      branches: ['agent/split-attempt-1'], status: 'passed', active: false, exitCode: 0, repairs: 0, maxRepairs: 0,
      command: 'node --test', candidate: 'abcdef012345', createdAt: 4000, updatedAt: 5000, files: [], events: [], output: '',
    }]
    await show()
    expect(button('branch')!.textContent).toContain('attempt-2')
    expect(button('merge')).toBeNull()
    expect(button('check')).toBeNull()
    await select('attempt-1')
    expect(button('diff')!.textContent).toContain('changes-attempt-1')
    await click('open-child')
    expect(open).toHaveBeenCalledWith('approval-attempt-1')
    await click('merge')
    expect(merge.mock.calls[0]!.slice(0, 2)).toEqual(['/repo', 'agent/split-attempt-1'])
    expect(button('merged')).not.toBeNull()
    expect(merge.mock.calls[0]![2]).toMatchObject({ checkId: 'check-1' })
    await select('')
    expect(button('branch')!.textContent).toBe(original.branch)
    expect(button('open-child')).toBeNull()
    await select('attempt-2')
    expect(button('merged')).toBeNull()
    expect(button('merge')).toBeNull()
    expect(button('verify')?.disabled).toBe(false)
    expect(start).not.toHaveBeenCalled()
  })
  it('updates both original live controls immediately and targets the correct sub-agent', async () => {
    const tasks = [0, 1].map(i => ({ ...original, id: 's:' + i, status: 'running' as const }))
    const tools = tasks.map((task, i): ChatItem => ({ kind: 'tool', id: task.id, name: 'Task', status: 'running', input: {},
      agent: { status: 'running', id: 'agent-' + i, items: [], role: 'build', description: task.description } }))
    const input = { ...saved, status: 'running' as const, parallel: tasks }
    await show(input, tools.slice(0, 1))
    await show(input, tools)
    const buttons = host.querySelectorAll<HTMLButtonElement>('[data-testid="split-stop-retry"]')
    expect(buttons).toHaveLength(2)
    await act(async () => buttons[1]!.click())
    await click('confirm-stop')
    expect(stopAgent).toHaveBeenCalledWith('main', 'agent-1')
    expect(stopAgent).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  })
  it('keeps an interrupted, uncommitted checkout visible even when HEAD includes the branch tip', async () => {
    const r = entry('interrupted')
    r.task = { ...r.task, path: '/tmp/worktree', cleaned: false, error: 'Retry interrupted when the server stopped.' }
    check.mockResolvedValue({ into: 'main', states: { [r.task.branch!]: 'included' } })
    records = [r]
    await show()
    expect(button('recovery-path')!.textContent).toContain('/tmp/worktree')
    expect(host.textContent).toContain('服务中断')
    for (const id of ['included', 'merge', 'discard']) expect(button(id)).toBeNull()
    expect(button('rerun')?.disabled).toBe(false)
  })
  it('does not allow a retry during the parent turn or plan mode', async () => {
    await show(saved, [], 'busy')
    expect(button('rerun')!.disabled).toBe(true)
    await show(saved, [], 'plan')
    expect(button('rerun')!.disabled).toBe(true)
    await show()
    expect(button('rerun')!.disabled).toBe(false)
  })
  it('keeps branch mutations unavailable on a failed Git check', async () => {
    records = [entry('done')]
    check.mockRejectedValue(new Error('no connection'))
    await show()
    expect(button('merge')).toBeNull()
    expect(button('verify')!.disabled).toBe(true)
    expect(button('discard')!.disabled).toBe(true)
    expect(merge).not.toHaveBeenCalled()
  })
  it('the read-only dock locates a request without granting it', async () => {
    const main = document.createElement('div')
    main.className = 'main'
    main.innerHTML = '<section class="transcript"><div class="approval"></div></section>'
    host.after(main)
    const locate = vi.fn()
    main.querySelector<HTMLElement>('.approval')!.scrollIntoView = locate
    await act(async () => root.render(createElement(SplitRetryDock, { busy: true, pending: 'approval' })))
    expect(host.querySelector('textarea')).toBeNull()
    button('readonly')!.querySelector('button')!.click()
    expect(locate).toHaveBeenCalledWith({ block: 'center' })
    main.remove()
  })
})
