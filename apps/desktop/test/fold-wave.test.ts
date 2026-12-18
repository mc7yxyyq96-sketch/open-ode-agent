// @vitest-environment jsdom
import type { AgentClient, ChatItem, ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import type { SplitCheck, SplitRetry } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { displayResult, displayTarget } from '../src/renderer/src/lib/fold-canvas'
import { activeWave, handoffState } from '../src/renderer/src/lib/split-waves'
import { splitTasks } from '../src/renderer/src/lib/split-retries'
import { SplitBrief, SplitCard } from '../src/renderer/src/ui/Split'
import { FoldWaveLeaf } from '../src/renderer/src/ui/FoldWaveLeaf'
import { FoldMini } from '../src/renderer/src/ui/FoldWorkspace'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const gate = vi.hoisted(() => ({ checks: [] as SplitCheck[], commands: ['node --test'], start: vi.fn(), loading: false, offline: false }))
const retries = vi.hoisted(() => ({
  sid: 'main', records: [] as SplitRetry[], loading: false, offline: false, goToTask: vi.fn(), liveChild: vi.fn(),
}))
vi.mock('../src/renderer/src/ui/SplitChecksContext', () => ({ useSplitChecks: () => gate }))
vi.mock('../src/renderer/src/ui/SplitRetryContext', () => ({ useSplitRetries: () => retries }))
const base = (index: number, wave = 1): SplitTaskState => ({
  id: 's:' + index, description: ['总价', '交期', '报价单', '导出'][index]!, wave, branch: 'agent/split-' + index,
  prompt: 'PRIVATE BRIEF', path: '/tmp/private/worktree', status: 'done', tests: 'not-reported', files: 1, cleaned: true,
})
const a = { ...base(0), reserve: ['报价单', '重复计算'], retired: ['重复计算'] }
const b = base(1)
const c = { ...base(2, 2), from: [a.id, b.id], decision: '复用两份成果。', tips: ['a'.repeat(40), 'b'.repeat(40)] }
const d = { ...base(3, 3), from: [c.id], review: 'complete' as const, reviewNote: '分工结束。' }
const tasks = [a, b, c, d]
const branches = tasks.map(t => t.branch!)
const item: ToolItem = {
  id: 's', name: 'Split', kind: 'tool', input: { adaptive: true, tasks: [a, b], reserve: a.reserve },
  status: 'done', parallel: [a, b], output: JSON.stringify({ adaptive: true, tasks }) + '\nBackground jobs',
}
const git = vi.fn()
const client = { splitBranchStates: git } as unknown as AgentClient
const onOpen = vi.fn()
let root: Root, host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  setFold(true)
  setLangPref('zh-CN')
  vi.resetAllMocks()
  retries.records = []
  gate.checks = []
  git.mockResolvedValue({ into: 'main', states: Object.fromEntries(branches.map(k => [k, 'pending'])) })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  localStorage.clear()
})
const query = (id: string) => host.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]')
const render = (tool = item) => act(async () => root.render(createElement(SplitCard, { item: tool, client, cwd: '/repo' })))
const card = (id: string) => host.querySelector<HTMLElement>('[data-split-task="' + id + '"]')!

describe('autonomous coding rounds', () => {
  it('updates the approval and activity counts without showing hidden prompts or checkout paths', () => {
    const approval: ToolItem = { ...item, status: 'awaiting', output: undefined, parallel: undefined }
    act(() => root.render(createElement(SplitBrief, { item: approval })))
    expect(query('wave-brief')!.textContent).toContain('最多 3 轮')
    expect(host.innerHTML).not.toMatch(/PRIVATE|private/)
    expect(displayTarget(approval, [])).toBe('自主开发 · 2 项任务')
    expect(displayTarget(item, [])).toBe('自主开发 · 4 项任务')
    expect(displayResult(item)).toContain('04 · 导出')
    expect(displayResult(item)).not.toMatch(/PRIVATE|private/)
    expect(displayResult(approval)).toBe('')
  })

  it('restores a complete receipt over partial live rows and retains all three rounds', async () => {
    await render()
    expect(host.querySelectorAll('[data-testid=wave-heading]')).toHaveLength(3)
    expect(host.querySelectorAll('[data-split-task]')).toHaveLength(4)
    expect(host.textContent).toContain('取消预备任务 · 重复计算')
    expect(host.textContent).not.toContain('待定')
    expect(host.innerHTML).not.toMatch(/PRIVATE|private/)
    const handoff = query('wave-handoff')!
    const parent = handoff.querySelector('button')!
    expect(parent.title).toContain('aaaaaaaa')
    await act(async () => parent.click())
    expect(retries.goToTask).toHaveBeenCalledWith({ sessionId: 'main', toolCallId: 's', taskId: a.id })
    expect(card(a.id).querySelector('[data-testid=split-rerun]')).toBeTruthy()
    for (const row of [c, d]) {
      expect(card(row.id).querySelector('[data-testid=split-rerun]')).toBeNull()
      expect(card(row.id).querySelector('[data-testid=split-verify]')).toBeNull()
    }
    await act(async () => query('split-verify-all')!.click())
    await act(async () => query('split-check-start')!.click())
    expect(gate.start).toHaveBeenCalledWith({ toolCallId: 's', branches, command: 'node --test', maxRepairs: 0 })
  })

  it('blocks inherited code after a retry and unlocks it when the original is reselected', async () => {
    retries.records = [{
      id: 'retry', sessionId: 'main', toolCallId: 's', requestId: 'retry', taskId: a.id, status: 'done', createdAt: 1, updatedAt: 1,
      task: { ...a, branch: 'agent/split-retry' },
    }]
    git.mockResolvedValue({ into: 'main', states: Object.fromEntries([...branches, 'agent/split-retry'].map(k => [k, 'pending'])) })
    await render()
    expect(query('wave-upstream')?.textContent).toContain('总价')
    expect(query('split-verify-all')!.disabled).toBe(true)
    expect(card(b.id).querySelector<HTMLButtonElement>('[data-testid=split-verify]')!.disabled).toBe(false)
    const select = query('split-attempts')!
    await act(async () => {
      select.value = ''
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(query('wave-upstream')).toBeNull()
    expect(query('split-verify-all')!.disabled).toBe(false)
  })

  it('allows existing included ancestors and catches a missing grandparent', async () => {
    const states = Object.fromEntries(branches.map(k => [k, 'included' as const]))
    git.mockResolvedValue({ into: 'main', states: { ...states, [d.branch!]: 'pending' } })
    await render()
    expect(query('wave-upstream')).toBeNull()
    await act(async () => query('split-verify')!.click())
    await act(async () => query('split-check-start')!.click())
    expect(gate.start.mock.calls[0]![0].branches).toEqual([d.branch])
    const lineage = handoffState(tasks, tasks, [d.branch!], { into: 'main', states: { ...states, [a.branch!]: 'missing' } })
    expect(lineage.blocked).toContain(d.branch)
    expect(lineage.missing).toContain(a.id)
  })

  it('does not treat zero-change inherited work as a new deliverable', async () => {
    await render({ ...item, output: undefined, parallel: [a, b, { ...c, files: 0 }] })
    expect(card(c.id).textContent).toContain('没有待合并的改动')
    await act(async () => query('split-verify-all')!.click())
    await act(async () => query('split-check-start')!.click())
    expect(gate.start.mock.calls[0]![0].branches).toEqual([a.branch, b.branch])
  })

  it('uses the current round, links only real parents and opens the correct child', async () => {
    const items: ChatItem[] = [{ ...item, status: 'running', output: undefined, parallel: [a, b, { ...c, status: 'running' }] }]
    const rows = [{ id: 'child', toolCallId: c.id, role: 'build', description: c.description, steps: 1, state: 'awaiting' as const }]
    await act(async () => root.render(createElement(FoldWaveLeaf, { team: activeWave(items)!, items, onOpen, rows })))
    expect(query('fold-wave')?.dataset.round).toBe('2')
    expect(host.querySelectorAll('.sw-archive button')).toHaveLength(2)
    expect(host.querySelectorAll('.fc-flow path')).toHaveLength(2)
    expect(host.textContent).toContain('等待授权')
    await act(async () => host.querySelector<HTMLButtonElement>('.sw-current button')!.click())
    expect(onOpen).toHaveBeenCalledWith('child')
    await act(async () => host.querySelector<HTMLButtonElement>('.sw-archive button')!.click())
    expect(retries.goToTask).toHaveBeenCalledWith({ sessionId: 'main', toolCallId: 's', taskId: a.id })
    expect(activeWave([...items, { kind: 'user', id: 'u', text: 'new request' }])).toBeUndefined()
  })

  it('shows reassessment in the mini window and stops it on interruption', async () => {
    setLangPref('en')
    const current: ToolItem = { ...item, status: 'running', output: undefined, parallel: [{ ...a, review: 'planning' }, b] }
    await act(async () => root.render(createElement(FoldMini, { rows: [], items: [current], busy: true, waiting: false,
      title: 'Project', sid: 'main', onOpen, onAll: vi.fn(), onRestore: vi.fn() })))
    expect(query('fold-wave')!.textContent).toContain('Coordinator')
    const stopped: ToolItem = { ...current, status: 'error', output: 'Error: Stopped' }
    expect(activeWave([stopped])!.planning).toBe(false)
    expect(splitTasks(stopped)[0]!.review).toBe('blocked')
    await render(stopped)
    expect(host.textContent).toContain('Planning stopped')
    expect(host.textContent).not.toContain('Scheduling ended')
  })
})
