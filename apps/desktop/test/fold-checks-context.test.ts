// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import type { SplitCheck, SplitCheckList } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { CheckDock, FoldCheckLeaf, useCheckTeam } from '../src/renderer/src/ui/FoldCheckLeaf'
import { SplitChecksProvider, useSplitChecks } from '../src/renderer/src/ui/SplitChecksContext'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const list = vi.fn<AgentClient['splitChecks']>()
const start = vi.fn<AgentClient['startSplitCheck']>()
const answer = vi.fn<AgentClient['answerSplitCheck']>()
const stop = vi.fn<AgentClient['stopSplitCheck']>()
const open = vi.fn()
const expand = vi.fn<() => Promise<boolean>>()
const client = { splitChecks: list, startSplitCheck: start, answerSplitCheck: answer, stopSplitCheck: stop } as unknown as AgentClient
const input = { toolCallId: 's', branches: ['agent/split-one', 'agent/split-two'], command: 'node --test', maxRepairs: 1 }
const row = (patch: Partial<SplitCheck> = {}): SplitCheck => ({
  ...input, sessionId: 'a', id: 'proof-a', requestId: 'request', active: true, createdAt: 10, updatedAt: 20, files: [], taskIds: ['s:0', 's:1'],
  status: 'awaiting_test', repairs: 0, events: [], exitCode: null, output: '', approvalId: 'test-one', ...patch,
})
const item: ToolItem = { kind: 'tool', name: 'Split', id: 's', input: {}, status: 'done',
  parallel: input.branches.map((branch, i) => ({ id: 's:' + i, description: ['总价', '交期'][i]!, branch, status: 'done', tests: 'passed' })) }
const view = (...checks: SplitCheck[]): SplitCheckList => ({ commands: [input.command], checks })
let host: HTMLElement, root: Root, sid: string
let hub: NonNullable<ReturnType<typeof useSplitChecks>>
function Probe() {
  hub = useSplitChecks()!
  const team = useCheckTeam(sid, [item], false)
  return createElement('main', null, team && createElement(FoldCheckLeaf, { team }), createElement(CheckDock, { children: 'composer' }))
}
const show = (id = 'a', mini = false) => act(async () => {
  sid = id
  root.render(createElement(SplitChecksProvider, { sid, client, current: () => sid, open, expand, mini, unstick: vi.fn(), children: createElement(Probe) }))
})
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  list.mockResolvedValue(view())
  expand.mockResolvedValue(true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  setLangPref('zh-CN')
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  vi.useRealTimers()
})

describe('Fold verification handoffs', () => {
  it('sends only the displayed runtime grants on approval, never on denial or an unknown vision destination', async () => {
    await show()
    answer.mockResolvedValue(row({ status: 'testing', approvalId: undefined }))
    const visual = { entry: 'index.html', vision: { goal: 'line labels' }, stack: { frontend: 'web.mjs', backend: 'api.mjs' } }
    const pair = row({ visual, visualModel: 'local/eyes' })
    await act(async () => {
      await hub.answer(row({ visual }), true)
      await hub.answer(pair, false)
      await hub.answer(pair, true)
      await hub.answer(row({ visual: { entry: visual.entry, stack: visual.stack } }), true)
      await hub.answer(row({ visual: { entry: visual.entry, vision: visual.vision }, visualModel: 'local/eyes' }), true)
      await hub.answer(row({ visual: { entry: visual.entry } }), true)
    })
    expect(answer.mock.calls).toEqual([
      ['a', 'proof-a', 'test-one', false],
      ['a', 'proof-a', 'test-one', true, true, { vision: true, stack: true }],
      ['a', 'proof-a', 'test-one', true, true, { stack: true }],
      ['a', 'proof-a', 'test-one', true, true, { vision: true }],
      ['a', 'proof-a', 'test-one', true, true],
    ])
  })
  it('shows both authors, redirects tool authorization and stops polling once the candidate passes', async () => {
    list.mockResolvedValueOnce(view(row()))
      .mockResolvedValueOnce(view(row({ status: 'awaiting_tool', childSessionId: 'author', branch: input.branches[1], repairs: 1 })))
      .mockResolvedValue(view(row({ status: 'passed', active: false, exitCode: 0, repairs: 1 })))
    await show('a', true)
    expect(host.querySelectorAll('.fc-authors button')).toHaveLength(2)
    expect(host.textContent).toContain('等待测试授权')
    expect(host.textContent).not.toContain('composer')
    await tick(750)
    expect(host.querySelector('[data-engaged=true]')?.textContent).toContain('交期')
    await act(async () => host.querySelector<HTMLButtonElement>('.fc-main')!.click())
    expect(expand).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledWith('author')
    await tick(750)
    expect(host.textContent).toContain('验收通过')
    expect(host.textContent).toContain('composer')
    await tick(5000)
    expect(list).toHaveBeenCalledTimes(3)
  })
  it('pauses animation and poll recovery does not replay a command', async () => {
    list.mockResolvedValueOnce(view(row())).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(view(row()))
    await show()
    await tick(750)
    expect(host.querySelector('.fc-team')?.getAttribute('data-active')).toBe('false')
    expect(host.textContent).toContain('待同步')
    await tick(4500)
    expect(host.textContent).toContain('等待测试授权')
    expect(answer).not.toHaveBeenCalled()
  })
  it('keeps stale controls and late responses out of the next session, including quick A B A switches', async () => {
    let finish!: (value: SplitCheckList) => void
    list.mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(view(row())).mockResolvedValue(view())
    await show()
    const stale = hub
    await show('b')
    expect(hub.checks).toEqual([])
    await show()
    await act(async () => {
      finish(view(row()))
      await stale.stop(row())
      await stale.answer(row(), true)
      stale.openChild(row({ childSessionId: 'old-child' }))
    })
    expect(hub.checks).toEqual([])
    expect(open).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
  })
  it('reuses the verification request ID on uncertain transport and never duplicates approval', async () => {
    await show()
    start.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(row())
    await act(async () => { await expect(hub.start(input)).rejects.toThrow('offline') })
    list.mockResolvedValue(view(row()))
    await act(async () => hub.start(input))
    expect(start.mock.calls[1]![1].requestId).toBe(start.mock.calls[0]![1].requestId)
    answer.mockResolvedValue(row({ status: 'testing', approvalId: undefined }))
    await act(async () => { await Promise.all([hub.answer(row(), true), hub.answer(row(), true)]) })
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith('a', 'proof-a', 'test-one', true)
  })
})
