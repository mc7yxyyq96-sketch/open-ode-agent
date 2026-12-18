// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import type { SplitCheck } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { SplitCard } from '../src/renderer/src/ui/Split'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const gate = vi.hoisted(() => ({
  checks: [] as SplitCheck[], commands: ['node --test', 'npm test'], loading: false, offline: false,
  start: vi.fn(), answer: vi.fn(), stop: vi.fn(), openChild: vi.fn(), merged: vi.fn(), refresh: vi.fn(),
}))
vi.mock('../src/renderer/src/ui/SplitChecksContext', () => ({ useSplitChecks: () => gate }))
const tasks = ['alpha', 'beta'].map((description, i) => ({
  id: 's:' + i, description, branch: 'agent/split-' + description,
  status: 'done' as const, tests: i ? 'failed' as const : 'passed' as const,
  files: 1, cleaned: true, changes: [{ path: 'same.ts', status: 'modified' as const }],
}))
const branches = tasks.map(t => t.branch)
const tool: ToolItem = { id: 's', kind: 'tool', name: 'Split', input: {}, status: 'done', parallel: tasks }
const git = vi.fn()
const merge = vi.fn()
const mergeAll = vi.fn()
const client = { splitBranchStates: git, mergeSplitBranch: merge, mergeSplitOrdered: mergeAll } as unknown as AgentClient
const record = (overrides: Partial<SplitCheck> = {}): SplitCheck => ({
  id: 'review', sessionId: 'session', toolCallId: tool.id, taskIds: tasks.map(t => t.id),
  command: 'node --test', requestId: 'request', maxRepairs: 1, branches, createdAt: 1000, updatedAt: 1500,
  status: 'passed', active: false, exitCode: 0, repairs: 0, files: ['same.ts'], events: [],
  candidate: '1234567890abcdef', output: 'tests', diff: '+export const price = 1', ...overrides,
})

let host: HTMLElement, root: Root
const query = (key: string) => host.querySelector<HTMLButtonElement>('[data-testid=split-' + key + ']')
const click = (key: string) => act(async () => query(key)!.click())
const show = (item: ToolItem = tool) => act(async () => {
  root.render(createElement(SplitCard, { client, item, cwd: '/tmp/demo' }))
})
const choose = (key: string, value: string) => act(async () => {
  const control = query(key)!
  control.value = value
  control.dispatchEvent(new Event('change', { bubbles: true }))
})
beforeEach(() => {
  setFold(true)
  setLangPref('zh-CN')
  host = document.createElement('div')
  root = createRoot(host)
  vi.resetAllMocks()
  gate.checks = []
  gate.loading = gate.offline = false
  git.mockResolvedValue({ into: 'main', states: Object.fromEntries(branches.map(name => [name, 'pending'])) })
  const one = (branch: string) => ({ branch, into: 'main', sha: 'abc' })
  merge.mockImplementation(async (_cwd, branch) => one(branch))
  mergeAll.mockImplementation(async (_cwd, selected: string[]) => ({ merged: selected.map(one), remaining: [] }))
})
afterEach(() => {
  act(() => root.unmount())
  setLangPref('en')
  setFold(true)
})

describe('Independent verification in the Fold task group', () => {
  it('requires a check for both failed and successful self-reports and starts only the requested combination', async () => {
    await show()
    expect(host.textContent).toContain('测试：失败（子任务报告）')
    expect(query('merge')).toBeNull()
    expect(query('merge-all')).toBeNull()
    await click('verify-all')
    expect(query('check-repairs')!.value).toBe('0')
    expect(query('check-command')!.value).toBe('node --test')
    expect(gate.start).not.toHaveBeenCalled()
    await choose('check-command', 'npm test')
    await choose('check-repairs', '2')
    await click('check-start')
    expect(gate.start).toHaveBeenCalledWith({ toolCallId: 's', branches, command: 'npm test', maxRepairs: 2 })
    expect(gate.answer).not.toHaveBeenCalled()
    expect(mergeAll).not.toHaveBeenCalled()
  })

  it('allows cancel and never starts tests on form open', async () => {
    setFold(false)
    setLangPref('en')
    await show()
    await click('verify')
    expect(query('check')!.textContent).toContain('Independent verification')
    await click('check-cancel')
    expect(query('check')).toBeNull()
    expect(gate.start).not.toHaveBeenCalled()
    await click('verify')
    await click('check-start')
    expect(gate.start.mock.calls[0]![0].branches).toEqual([branches[0]])
  })

  it('shows approval again after reload and pins the answer to the displayed request', async () => {
    const approval = record({ status: 'awaiting_test', active: true, approvalId: 'approval', exitCode: null })
    gate.checks = [approval]
    await show()
    expect(query('check')!.dataset.status).toBe('awaiting_test')
    expect(query('check')!.textContent).toContain('可能访问本机资源')
    expect(query('check-diff')!.textContent).toContain('export const')
    expect(query('verify')?.disabled).toBe(true)
    expect(query('discard')?.disabled).toBe(true)
    expect(query('merge-all')).toBeNull()
    await click('check-approve')
    expect(gate.answer).toHaveBeenCalledWith(approval, true)
    const second = { ...approval, approvalId: 'next', repairs: 1 }
    gate.checks = [second]
    await show()
    expect(query('check-output')!.textContent).toContain('上次测试输出')
    await click('check-deny')
    expect(gate.answer).toHaveBeenLastCalledWith(second, false)
    expect(gate.answer).toHaveBeenCalledTimes(2)
  })

  it('keeps an active repair visible while other choices change and routes to the repair child', async () => {
    const working = record({
      status: 'awaiting_tool', active: true, childSessionId: 'worker', repairs: 1,
      events: [{ at: 1000, attempt: 1, status: 'conflict', files: ['same.ts'] },
        { at: 1400, attempt: 1, status: 'repairing', branch: branches[1], message: 'Compiler diagnostic' }],
    })
    gate.checks = [working]
    await show()
    expect(query('check-events')!.textContent).toContain('发现代码冲突')
    expect(query('check-events')!.textContent).toContain('Compiler diagnostic')
    expect(query('check-approve')).toBeNull()
    await click('check-child')
    await click('check-stop')
    expect(gate.openChild).toHaveBeenCalledWith(working)
    expect(gate.stop).toHaveBeenCalledWith(working)
  })

  it('never applies old, untrusted, unrelated, expired or mismatched receipts', async () => {
    for (const check of [
      record({ status: 'failed' }), record({ status: 'stale' }), record({ status: 'conflict' }),
      record({ exitCode: 1 }), record({ exitCode: null }), record({ candidate: undefined }),
      record({ taskIds: ['other', 's:1'] }), record({ branches: branches.slice().reverse() }),
      record({ toolCallId: 'wrong' }), record({ id: 'active', active: true, status: 'testing' }),
    ]) {
      gate.checks = [check]
      await show()
      expect(query('merge-all')).toBeNull()
      expect(query('merge')).toBeNull()
      expect(query('check')?.dataset.status).not.toBe('passed')
    }
    gate.checks = [record(), record({ id: 'new', createdAt: 2000, exitCode: 1, status: 'failed' })]
    await show()
    expect(query('merge-all')).toBeNull()
    expect(query('check')!.dataset.status).toBe('failed')
    await click('check-again')
    expect(query('check-command')).not.toBeNull()
    expect(mergeAll).not.toHaveBeenCalled()
  })

  it('retains the handoff history, including coordinator and author transcripts, after stopping', async () => {
    const stopped = record({
      active: false, status: 'stopped', exitCode: 1, error: 'This operation was aborted',
      events: [
        { at: 1100, attempt: 0, status: 'testing', exitCode: 1, message: 'Failed' },
        { at: 1200, attempt: 1, status: 'coordinating', childSessionId: 'lead' },
        { at: 1300, attempt: 1, status: 'repairing', childSessionId: 'author' },
        { at: 1400, attempt: 1, status: 'awaiting_tool', childSessionId: 'author' },
        { at: 1500, attempt: 1, status: 'stopped', message: 'This operation was aborted' },
      ],
    })
    gate.checks = [stopped]
    await show()
    expect(query('check')!.textContent).not.toContain('This operation was aborted')
    expect(query('check-events')!.textContent).toContain('Failed')
    expect(query('check')!.querySelector('[role=alert]')).toBeNull()
    const links = host.querySelectorAll<HTMLButtonElement>('[data-testid=split-check-event-child]')
    expect([...links].map(el => el.textContent)).toEqual(['协调记录', '返工记录'])
    await act(async () => links[1]!.click())
    expect(gate.openChild).toHaveBeenCalledWith({ ...stopped, childSessionId: 'author' })
  })

  it('expires the earlier pass when a different group starts and refuses a concurrent check', async () => {
    const later = record({ id: 'other', createdAt: 1234, toolCallId: 'task2', status: 'preparing', active: true })
    gate.checks = [record(), later]
    await show()
    expect(query('check')?.dataset.status).toBe('stale')
    expect(query('merge-all')).toBeNull()
    expect(query('verify-all')?.disabled).toBe(true)
    expect(query('check-again')?.disabled).toBe(true)
    gate.checks = [{ ...later, active: false, status: 'failed' }, record()]
    await show()
    expect(query('merge-all')).toBeNull()
    expect(query('check-again')?.disabled).toBe(false)
  })

  it('distinguishes conflicts from test output and translates test refusals', async () => {
    gate.checks = [record({
      status: 'conflict', exitCode: null,
      output: 'Resolve the conflicting files on the isolated candidate before testing.',
    })]
    await show()
    expect(query('check-output')).toBeNull()
    expect(query('check')!.textContent).toContain('解决冲突')
    gate.checks = [record({ status: 'failed', exitCode: null, output: 'Test command not approved.' })]
    await show()
    expect(query('check-output')!.textContent).toContain('本次测试未获授权')
  })

  it('cannot reuse a valid combined receipt for a single branch', async () => {
    gate.checks = [record()]
    await show()
    expect(query('merge-all')?.disabled).toBe(false)
    await click('verify')
    expect(query('merge')).toBeNull()
    expect(query('merge-all')).toBeNull()
    await click('verify-all')
    await click('merge-all')
    expect(merge).not.toHaveBeenCalled()
    expect(mergeAll).toHaveBeenCalledWith('/tmp/demo', branches, { checkId: 'review' })
    expect(gate.merged).toHaveBeenCalledWith('review')
    expect(host.querySelectorAll('[data-testid=split-merged]')).toHaveLength(2)
  })

  it('sends a matching proof id for a single branch and invalidates it after a rejected merge', async () => {
    gate.checks = [record({ taskIds: ['s:0'], branches: [branches[0]!] })]
    merge.mockRejectedValue(new Error('tip changed'))
    await show()
    expect(query('merge-all')).toBeNull()
    await click('merge')
    expect(merge).toHaveBeenCalledWith('/tmp/demo', branches[0], expect.objectContaining({ checkId: 'review' }))
    expect(query('check')!.dataset.status).toBe('stale')
    expect(query('merge')).toBeNull()
    expect(gate.refresh).toHaveBeenCalled()
    expect(gate.merged).not.toHaveBeenCalled()
  })

  it('does not show unsafe output as markup or allow offline approval, start, or merge', async () => {
    gate.offline = true
    gate.checks = [record({ output: '<script>unsafe()</script>', diff: '<script>x</script>' })]
    await show()
    expect(host.querySelector('script')).toBeNull()
    expect(query('check-output')!.textContent).toContain('<script>unsafe()')
    expect(query('merge-all')).toBeNull()
    expect(query('verify-all')?.disabled).toBe(true)
    expect(query('discard')?.disabled).toBe(true)
    gate.checks = [record({ status: 'awaiting_test', active: true, approvalId: 'approval' })]
    await show()
    expect(query('check-approve')?.disabled).toBe(true)
    expect(query('check-deny')?.disabled).toBe(true)
    expect(gate.answer).not.toHaveBeenCalled()
  })
})
