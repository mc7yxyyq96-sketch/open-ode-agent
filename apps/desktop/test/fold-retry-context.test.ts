// @vitest-environment jsdom
import type { AgentClient, ChatItem } from '@ode/client'
import type { SplitRetry, SplitRetryList } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SplitRetryProvider, useSplitRetries } from '../src/renderer/src/ui/SplitRetryContext'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const list = vi.fn<AgentClient['splitRetries']>()
const start = vi.fn<AgentClient['startSplitRetry']>()
const stop = vi.fn<AgentClient['stopSplitRetry']>()
const stopAgent = vi.fn<AgentClient['stopAgent']>()
const client = { splitRetries: list, startSplitRetry: start, stopSplitRetry: stop, stopAgent } as unknown as AgentClient
const expand = vi.fn<() => Promise<boolean>>()
const open = vi.fn<(sid: string) => void>()
const unstick = vi.fn()
let host: HTMLElement, root: Root, current: string
let hub: NonNullable<ReturnType<typeof useSplitRetries>>
function Probe() {
  hub = useSplitRetries()!
  return null
}
function show(sid = 'a', mini = false, items: ChatItem[] = []) {
  current = sid
  return act(async () => root.render(createElement(SplitRetryProvider, {
    sid, mini, items, client, current: () => current, expand, open, unstick, children: createElement(Probe),
  })))
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
function later<T>() {
  let resolve!: (r: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { resolve, promise }
}
const retry = (status: SplitRetry['status'], i = 0, sid = 'a'): SplitRetry => ({
  id: 'attempt-' + i, requestId: 'request-' + i, sessionId: sid, taskId: 's:' + i, toolCallId: 's',
  childSessionId: 'child-' + i, status, createdAt: i + 1, updatedAt: i + 2,
  task: { id: 's:' + i, description: 'job ' + i, status: status === 'awaiting' || status === 'stopping' ? 'running' : status, tests: 'not-reported' },
})
const worker = (id: string, child: string, status: 'running' | 'done' = 'running'): ChatItem => ({
  kind: 'tool', name: 'Task', id, input: {}, status, agent: { id: child, status, role: 'build', description: id, items: [] },
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  list.mockResolvedValue({ retries: [] })
  expand.mockResolvedValue(true)
  stopAgent.mockResolvedValue({ stopped: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('session-bound Split retry controller', () => {
  it('drops stale lists and callbacks even after switching A → B → A and filters unrelated attempts', async () => {
    const first = later<SplitRetryList>()
    const valid = retry('done')
    list.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ retries: [retry('running', 0, 'b')] })
      .mockResolvedValueOnce({ retries: [valid, retry('running', 1, 'b'), { ...retry('running'), taskId: 'mismatched' }] })
    await show()
    const stale = hub
    expect(stale.loading).toBe(true)
    await show('b')
    expect(hub.records.map(r => r.sessionId)).toEqual(['b'])
    await show()
    await act(async () => {
      first.resolve({ retries: [retry('running')] })
      await stale.start('s', 's:0')
      await stale.stop(retry('running'))
      stale.openChild(retry('awaiting'))
    })
    await tick(5000)
    expect(hub.records).toEqual([valid])
    expect(list.mock.calls.map(args => args[0])).toEqual(['a', 'b', 'a'])
    expect(start).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('keeps one poll for live siblings, recovers after a failed poll and stops polling at terminal states', async () => {
    const active = [retry('queued'), retry('awaiting', 1)]
    const done = [retry('interrupted'), retry('done', 1)]
    list.mockResolvedValueOnce({ retries: active }).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ retries: [retry('stopping'), retry('running', 1)] }).mockResolvedValue({ retries: done })
    await show()
    await tick(1000)
    expect(hub.offline).toBe(true)
    expect(hub.records).toEqual(active)
    await tick(3999)
    expect(list).toHaveBeenCalledTimes(2)
    await tick(1)
    expect(hub.offline).toBe(false)
    expect(hub.records.map(r => r.status)).toEqual(['stopping', 'running'])
    await tick(1000)
    await tick(10000)
    expect(list).toHaveBeenCalledTimes(4)
    expect(hub.records).toEqual(done)
  })

  it('refreshes on window focus, rejects an older in-flight refresh and retries a failed initial load', async () => {
    const delayed = later<SplitRetryList>()
    list.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({ retries: [retry('done')] })
    await show()
    expect(hub.offline).toBe(true)
    await act(async () => { hub.refresh() })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await act(async () => delayed.resolve({ retries: [retry('running')] }))
    await tick(3000)
    expect(list).toHaveBeenCalledTimes(3)
    expect(hub.records).toEqual([retry('done')])
    expect(hub.offline).toBe(false)
  })

  it('coalesces duplicate starts and stops, sending only the requested task or attempt', async () => {
    const posted = later<SplitRetry>()
    const stopped = later<SplitRetry>()
    const row = retry('running', 1)
    start.mockReturnValueOnce(posted.promise)
    stop.mockReturnValueOnce(stopped.promise)
    await show()
    list.mockResolvedValue({ retries: [row, retry('done')] })
    await act(async () => {
      const pending = hub.start('s', row.taskId)
      await hub.start('s', row.taskId)
      row.requestId = start.mock.calls[0]![1].requestId
      posted.resolve(row)
      await pending
    })
    expect(start).toHaveBeenCalledExactlyOnceWith('a', { toolCallId: 's', taskId: 's:1', requestId: expect.any(String) })
    list.mockResolvedValue({ retries: [retry('interrupted', 1), retry('done')] })
    await act(async () => {
      await hub.stop(retry('done'))
      await hub.stop(retry('running', 0, 'b'))
      const pending = hub.stop(row)
      await hub.stop(row)
      stopped.resolve(retry('stopping', 1))
      await pending
    })
    expect(stop).toHaveBeenCalledExactlyOnceWith('a', row.id)
    expect(hub.records.map(r => r.status)).toEqual(['interrupted', 'done'])
    expect(stopAgent).not.toHaveBeenCalled()
  })

  it('reuses the nonce after an uncertain acknowledgement, retiring it after rejection or a reconciled list', async () => {
    await show()
    start.mockRejectedValueOnce(new TypeError('disconnected'))
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 409 }))
      .mockRejectedValueOnce(new Error('lost response'))
      .mockImplementationOnce(async (_sid, body) => ({ ...retry('queued', 1), ...body }))
    const click = () => hub.start('s', 's:1')
    await act(async () => { await expect(click()).rejects.toThrow('disconnected') })
    await act(async () => { await expect(click()).rejects.toThrow('busy') })
    const nonce = (i: number) => start.mock.calls[i]![1].requestId
    expect(nonce(1)).toBe(nonce(0))
    list.mockImplementationOnce(async () => ({ retries: [{ ...retry('failed', 1), requestId: nonce(2) }] }))
    await act(async () => { await expect(click()).rejects.toThrow('lost response') })
    expect(hub.records[0]?.status).toBe('failed')
    expect(nonce(2)).not.toBe(nonce(1))
    await act(click)
    expect(nonce(3)).not.toBe(nonce(2))
  })

  it('does not regress a completed receipt when a slower start acknowledgement arrives', async () => {
    const posted = later<SplitRetry>()
    const reconcile = later<SplitRetryList>()
    start.mockReturnValueOnce(posted.promise)
    await show()
    const request = hub.start('s', 's:0')
    const receipt = { ...retry('done'), requestId: start.mock.calls[0]![1].requestId, updatedAt: 20 }
    list.mockResolvedValueOnce({ retries: [receipt] }).mockReturnValueOnce(reconcile.promise)
    await act(async () => { hub.refresh() })
    await act(async () => {
      posted.resolve({ ...retry('queued'), requestId: receipt.requestId })
      await request
    })
    expect(hub.records).toEqual([receipt])
    await act(async () => reconcile.resolve({ retries: [receipt] }))
    await tick(2000)
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('never installs a late mutation result or refreshes the wrong session', async () => {
    const pending = later<SplitRetry>()
    start.mockReturnValueOnce(pending.promise)
    await show()
    const request = hub.start('s', 's:1')
    await show('b')
    await act(async () => { pending.resolve(retry('running', 1)); await request })
    await tick(2000)
    expect(list).toHaveBeenCalledTimes(2)
    expect(hub.sid).toBe('b')
    expect(hub.records).toEqual([])
  })

  it('stops only the original live worker whose current ID still matches the task', async () => {
    await show('a', false, [worker('s:0', 'old'), worker('s:1', 'sibling')])
    const old = hub
    await show('a', false, [worker('s:0', 'new'), worker('s:1', 'sibling', 'done')])
    expect(hub.liveChild('s:0')).toBe('new')
    expect(hub.liveChild('s:1')).toBeUndefined()
    await old.stopChild('s:0', 'old')
    await hub.stopChild('s:1', 'sibling')
    await hub.stopChild('s:0', 'new')
    expect(stopAgent).toHaveBeenCalledExactlyOnceWith('a', 'new')
    expect(stop).not.toHaveBeenCalled()
  })

  it('coalesces duplicate requests to stop a live original worker while allowing a sibling to stop independently', async () => {
    const first = later<{ stopped: boolean }>()
    stopAgent.mockReturnValueOnce(first.promise)
    await show('a', false, [worker('s:0', 'writer'), worker('s:1', 'sibling')])
    const pending = hub.stopChild('s:0', 'writer')
    const duplicate = hub.stopChild('s:0', 'writer')
    await hub.stopChild('s:1', 'sibling')
    first.resolve({ stopped: true })
    await Promise.all([pending, duplicate])
    expect(stopAgent.mock.calls).toEqual([['a', 'writer'], ['a', 'sibling']])
  })

  it('does not let a stale back callback reopen an old parent after leaving and returning to a retry session', async () => {
    list.mockResolvedValueOnce({ retries: [], parent: { sessionId: 'old', toolCallId: 's', taskId: 's:0' } })
    await show('child')
    const stale = hub
    await show('other')
    list.mockResolvedValueOnce({ retries: [], parent: { sessionId: 'new', toolCallId: 's', taskId: 's:0' } })
    await show('child')
    stale.back()
    expect(open).not.toHaveBeenCalled()
    hub.back()
    expect(open).toHaveBeenCalledExactlyOnceWith('new')
  })

  it('checks scope again before leaving compact mode for a retry transcript', async () => {
    const delayed = later<boolean>()
    expand.mockResolvedValueOnce(false).mockReturnValueOnce(delayed.promise)
    const row = retry('awaiting')
    await show('a', true)
    await act(async () => {
      hub.openChild({ ...row, childSessionId: undefined })
      hub.openChild(row)
    })
    expect(open).not.toHaveBeenCalled()
    hub.openChild(row)
    await show('b', true)
    await act(async () => delayed.resolve(true))
    expect(open).not.toHaveBeenCalled()
    await act(async () => { hub.openChild(retry('awaiting', 1, 'b')) })
    expect(expand).toHaveBeenCalledTimes(3)
    expect(open).toHaveBeenCalledExactlyOnceWith('child-1')
  })

  it('returns from an approval to the exact parent card, not a similarly named sibling', async () => {
    const target = retry('done', 1)
    list.mockResolvedValueOnce({ retries: [], parent: { sessionId: 'a', toolCallId: 's', taskId: target.taskId } })
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    await show('child-1')
    hub.back()
    expect(open).toHaveBeenCalledExactlyOnceWith('a')
    const main = document.createElement('main')
    main.className = 'main'
    main.innerHTML = '<section class="split-card" data-split-call="other"><button data-split-task="s:1"></button></section>' +
      '<section class="split-card" data-split-call="s"><button data-split-task="s:0"></button><button data-split-task="s:1"></button></section>'
    host.append(main)
    const button = main.querySelectorAll('button')[2]!
    button.scrollIntoView = vi.fn()
    await show()
    await tick(32)
    expect(unstick).toHaveBeenCalledOnce()
    expect(button.scrollIntoView).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(button)
  })
})
