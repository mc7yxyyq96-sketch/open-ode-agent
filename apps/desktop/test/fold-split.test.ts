// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import type { AgentRow } from '../src/renderer/src/lib/agents'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { foldTeam } from '../src/renderer/src/lib/fold-team'
import { displayTarget } from '../src/renderer/src/lib/fold-canvas'
import { SplitBrief, SplitCard } from '../src/renderer/src/ui/Split'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const children = ['tax', 'shipping'].map((name, i) => ({
  id: 'run:' + i, description: name, branch: 'agent/split-' + name,
  status: 'done' as const, tests: 'passed' as const, files: 1, cleaned: true,
  changes: [{ path: 'total.ts', status: 'modified' as const }],
}))
const tool: ToolItem = {
  id: 'run', name: 'Split', kind: 'tool', status: 'done', parallel: children,
  input: { tasks: children.map(c => ({ description: c.description, prompt: 'Test ' + c.description })) },
}
const status = vi.fn<AgentClient['splitBranchStates']>()
const client = { splitBranchStates: status } as unknown as AgentClient
let root: Root, host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
  setFold(true)
  setLangPref('zh-CN')
  status.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  setLangPref('en')
  setFold(true)
  localStorage.clear()
})
const render = async (cwd = '/project') => act(async () => root.render(createElement(SplitCard, { item: tool, client, cwd })))
const count = (name: string) => host.querySelectorAll('[data-testid="' + name + '"]').length
const refresh = async () => act(async () => host.querySelector<HTMLButtonElement>('.split-refresh')!.click())
const [a, b] = children.map(c => c.branch) as [string, string]
it('previews the tasks and explains HEAD isolation without turning the request into an approval', () => {
  act(() => root.render(createElement(SplitBrief, { item: tool })))
  expect(displayTarget(tool, [])).toBe('并行编程 · 2 项任务')
  expect(host.textContent).toContain('未提交的更改留在当前目录')
  expect(host.querySelectorAll('li details')).toHaveLength(2)
  expect(host.querySelector('li pre')?.textContent).toBe('Test tax')
  expect(host.querySelector('button')).toBeNull()
})
it('moves out-of-order workers into the task order without reordering unrelated agents', () => {
  const rows: AgentRow[] = ['run:1', 'another', 'run:0'].map(id => ({ id, toolCallId: id, role: 'build', description: id, steps: 0, state: 'running' }))
  const view = foldTeam(rows, [tool])
  expect(view.members.map(m => m.row.id)).toEqual(['run:0', 'another', 'run:1'])
  expect(view.links).toEqual([])
  expect(rows[0]!.id).toBe('run:1')
})
it('distinguishes overlapping paths from actual conflicts and rechecks HEAD without duplicate merge offers', async () => {
  status.mockResolvedValueOnce({ into: 'main', states: { [a]: 'pending', [b]: 'pending' } })
  await render()
  expect(status).toHaveBeenCalledWith('/project', [a, b])
  expect(host.querySelectorAll('.split-cross')).toHaveLength(2)
  expect(host.querySelector('.split-shared')).toBeTruthy()
  expect(count('split-conflict')).toBe(0)
  expect(count('split-merge-all')).toBe(1)
  status.mockResolvedValueOnce({ into: 'main', states: { [a]: 'included', [b]: 'missing' } })
  await refresh()
  expect(host.querySelector('.split-shared')).toBeNull()
  expect(count('split-merge')).toBe(0)
  expect(count('split-discard')).toBe(1)
  expect(count('split-merged')).toBe(0)
  expect(count('split-included')).toBe(1)
  expect(host.textContent).toContain('本地分支不存在')
  status.mockResolvedValueOnce({ into: a, states: { [a]: 'current', [b]: 'pending' } })
  await refresh()
  expect(count('split-merge')).toBe(1)
  expect(count('split-discard')).toBe(1)
  expect(host.textContent).toContain('当前正在使用此分支')
})
it('ignores a late reply for a different repository and enables retry on failure', async () => {
  let finish!: (value: Awaited<ReturnType<AgentClient['splitBranchStates']>>) => void
  status.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render('/one')
  expect(host.querySelector<HTMLButtonElement>('[data-testid=split-merge]')!.disabled).toBe(true)
  status.mockRejectedValueOnce(new Error('offline'))
  await render('/two')
  await act(async () => finish({ into: 'other', states: { [a]: 'included', [b]: 'included' } }))
  expect(count('split-included')).toBe(0)
  expect(host.textContent).toContain('暂时无法核实')
  status.mockResolvedValueOnce({ into: 'here', states: { [a]: 'included', [b]: 'included' } })
  await refresh()
  expect(count('split-included')).toBe(2)
  expect(host.textContent).not.toContain('暂时无法核实')
})
