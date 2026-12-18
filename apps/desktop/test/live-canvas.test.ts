// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { LiveRequest, LiveResponse, LiveTarget, LiveView } from '@ode/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { livePoint, screens, startPreview, targetBox } from '../src/renderer/src/lib/live-canvas'
import { LiveCanvas } from '../src/renderer/src/ui/LiveCanvas'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const file = 'demo/index.html'
const target: LiveTarget = { selector: '#book', tag: 'button', label: '预订', x: 40, y: 50, width: 100, height: 30 }
const view: LiveView = {
  ...screens.desktop, kind: 'view', token: 'a'.repeat(64), entry: file, digest: 'b'.repeat(64),
  files: [file, 'demo/style.css'], jpeg: '/9j/AA==', title: '订票',
}
const updated: LiveView = { ...view, digest: 'c'.repeat(64), jpeg: '/9j/BA==' }
const livePreview = vi.fn<(sid: string, request: LiveRequest, signal?: AbortSignal) => Promise<LiveResponse>>()
const client = { livePreview } as unknown as AgentClient
const onEntry = vi.fn(), onDraft = vi.fn()
const calls = () => livePreview.mock.calls.map(([, req]) => req)
const render = (sid = 'one', busy = false, entry?: string) =>
  act(async () => root.render(h(LiveCanvas, { client, sid, onEntry, onDraft, busy, entry })))
const element = (key: string) => host.querySelector<HTMLElement>('[data-testid="live-' + key + '"]')!
const click = async (key: string) => act(async () => element(key).click())
const trace = (id: string) => act(async () => host.querySelector<HTMLElement>('[data-testid="trace-' + id + '"]')!.click())
const advance = async (ms = 380) => act(async () => vi.advanceTimersByTimeAsync(ms).then(() => {}))
const input = (key: string, value: string) => act(() => {
  const node = element(key)
  const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
})
const hit = async () => {
  const image = element('view')
  image.getBoundingClientRect = () => new DOMRect(10, 20, 512, 360)
  await act(async () => image.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 60 })))
}
const show = async () => {
  await render()
  await click('run')
}
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  livePreview.mockImplementation(async (_sid, req) => {
    if (req.kind === 'list') return { kind: 'list', entries: [file, 'docs/asset.html'] }
    if (req.kind === 'close') return { kind: 'closed' }
    if (req.kind === 'open') return { ...view, entry: req.entry, ...req.viewport }
    const current = req.digest === updated.digest ? updated : view
    if (req.action && ['pick', 'click', 'locate'].includes(req.action.kind)) return { ...current, target }
    return current
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  vi.restoreAllMocks()
  vi.useRealTimers()
})
it('maps the displayed image and clips offscreen targets without allowing out-of-bounds actions', () => {
  const rect = { left: 1, top: 1, width: 512, height: 360 }
  expect(livePoint(view, rect, 1, 1)).toEqual({ x: 0, y: 0 })
  expect(livePoint(view, rect, 512.9, 360.9)).toEqual({ x: 1023, y: 719 })
  expect(livePoint(view, rect, 513, 360)).toBeUndefined()
  expect(livePoint(view, { ...rect, width: 0 }, 1, 1)).toBeUndefined()
  expect(targetBox(view, { ...target, x: -10, width: 522 })).toMatchObject({ left: '0%', width: '50%' })
  expect(targetBox(view, { ...target, x: 1500 })).toBeUndefined()
})
it('only lists files on mount and starts an explicit local browser, never injecting project markup', async () => {
  await render()
  expect(calls()).toEqual([{ kind: 'list' }])
  await click('run')
  expect(calls().at(-1)).toEqual({ kind: 'open', entry: file, viewport: screens.desktop })
  expect(onEntry).toHaveBeenCalledWith(file)
  expect(element('view').getAttribute('src')).toBe('data:image/jpeg;base64,' + view.jpeg)
  expect(host.innerHTML).not.toContain(view.token)
  expect(host.querySelector('script, iframe, a')).toBeNull()
  await click('pause')
  const length = calls().length
  await advance(1800)
  expect(calls()).toHaveLength(length)
  await click('pause')
  expect(calls().at(-1)).toMatchObject({ kind: 'frame', digest: view.digest })
  await click('refresh')
  expect(calls().at(-1)).toMatchObject({ kind: 'frame', refresh: true })
  await click('stop')
  expect(calls().at(-1)).toEqual({ kind: 'close', token: view.token })
  expect(onEntry).toHaveBeenLastCalledWith('')
  expect(element('view')).toBeNull()
})
it('picks without clicking, hands an explicit note to the composer, relocates and compares only after a code change', async () => {
  await show()
  await click('pick')
  await hit()
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'pick', x: 80, y: 80 } })
  expect(element('selection').textContent).toContain('#book')
  expect(onDraft).not.toHaveBeenCalled()
  input('note', '  更换按钮文案  ')
  await render('one', true)
  await click('draft')
  expect(onDraft).not.toHaveBeenCalled()
  await render()
  await click('draft')
  expect(onDraft).toHaveBeenCalledWith({ ...view, target }, target, '更换按钮文案')
  expect(element('compare')).toBeNull()
  livePreview.mockResolvedValueOnce(updated)
  await advance(85)
  expect(calls().at(-1)).toMatchObject({ digest: updated.digest, action: { kind: 'locate', selector: target.selector } })
  expect(element('located').textContent).toContain('已找到')
  await click('compare')
  expect(element('version').textContent).toContain(view.digest.slice(0, 8))
  expect(element('version').textContent).toContain(updated.digest.slice(0, 8))
  input('range', '23')
  expect(host.querySelector<HTMLElement>('.lv-before')!.style.clipPath).toContain('77%')
  const length = calls().length
  await hit()
  await advance(600)
  expect(calls()).toHaveLength(length)
  await click('compare')
  expect(element('range')).toBeNull()
})
it('forwards clicks, typing and keys only to the active preview', async () => {
  await show()
  await hit()
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'click', x: 80, y: 80 } })
  await click('text')
  input('input', '深圳')
  await click('input-send')
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'type', text: '深圳' } })
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'key', key: 'Enter' } })
  await click('mobile')
  expect(calls().at(-2)).toEqual({ kind: 'close', token: view.token })
  expect(calls().at(-1)).toMatchObject({ kind: 'open', viewport: screens.mobile })
  await render('two')
  expect(element('view')).toBeNull()
  expect(calls().at(-1)).toEqual({ kind: 'list' })
})
it('drops replies to retired panels and actively closes a late browser token', async () => {
  await render()
  let resolve!: (value: LiveResponse) => void
  livePreview.mockImplementationOnce(() => new Promise(res => { resolve = res }))
  await click('run')
  await render('other')
  await act(async () => resolve(view))
  expect(livePreview.mock.calls.at(-1)?.slice(0, 2)).toEqual(['one', { kind: 'close', token: view.token }])
  expect(onEntry).not.toHaveBeenCalled()
  expect(element('view')).toBeNull()
})
it('does not replay rejected input and erases images and notes on loss of permission', async () => {
  await show()
  livePreview.mockRejectedValueOnce({ code: 'live_stale' })
  await hit()
  expect(element('error').textContent).toContain('文件已更新')
  await advance()
  expect(calls().at(-1)).not.toHaveProperty('action')
  await click('pick')
  await hit()
  input('note', 'private-note')
  livePreview.mockRejectedValueOnce({ code: 'live_denied' })
  await advance()
  expect(element('error').textContent).toContain('无权读取')
  expect(element('view')).toBeNull()
  expect(element('selection')).toBeNull()
  expect(calls().at(-1)).toEqual({ kind: 'close', token: view.token })
})
it('serializes edits behind passive capture and discards actions queued against a different digest', async () => {
  const hooks = { failed: vi.fn(), view: vi.fn(), notice: vi.fn() }
  const stream = startPreview(client, 'one', file, screens.desktop, hooks)
  await advance(1)
  let resolve!: (value: LiveResponse) => void
  livePreview.mockImplementationOnce(() => new Promise(res => { resolve = res }))
  await advance()
  stream.send({ digest: view.digest, action: { kind: 'click', x: 5, y: 7 } })
  expect(calls()).toHaveLength(2)
  resolve(updated)
  await advance(10)
  expect(hooks.notice).toHaveBeenCalledWith('live_stale')
  expect(calls()).toHaveLength(2)
  expect(hooks.view).toHaveBeenLastCalledWith(updated, undefined, undefined)
  stream.dispose()
})
it('keeps replay selectors on the wire, isolates local intent and slows down after interaction', async () => {
  const hooks = { failed: vi.fn(), view: vi.fn(), notice: vi.fn() }
  const stream = startPreview(client, 'one', file, screens.desktop, hooks)
  await advance(1)
  const action = { kind: 'click' as const, x: 70, y: 60, expectedSelector: target.selector }
  stream.send({ digest: view.digest, source: 'trace', action })
  expect(calls().at(-1)).toEqual({ kind: 'frame', token: view.token, digest: view.digest, action })
  await advance(79)
  expect(hooks.view).toHaveBeenLastCalledWith({ ...view, target }, action, 'trace')
  expect(calls()).toHaveLength(2)
  await advance(1)
  expect(calls()).toHaveLength(3)
  await advance(1920)
  const length = calls().length
  await advance(379)
  expect(calls()).toHaveLength(length)
  await advance(1)
  expect(calls()).toHaveLength(length + 1)
  stream.dispose()
})
it('stops polling while hidden and forgets commands queued behind a pending frame', async () => {
  await show()
  let resolve!: (value: LiveResponse) => void
  livePreview.mockImplementationOnce(() => new Promise(res => { resolve = res }))
  await advance()
  const length = calls().length
  await hit()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  await act(async () => resolve(view))
  await advance(1800)
  expect(calls()).toHaveLength(length)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(calls()).toHaveLength(length + 1)
  expect(calls().at(-1)).toEqual({ kind: 'frame', token: view.token, digest: view.digest })
})
it('does not attach a late trace pick to a new change request after capture is cancelled', async () => {
  await show()
  await trace('start')
  await hit()
  await trace('expect')
  let resolve!: (value: LiveResponse) => void
  livePreview.mockImplementationOnce(() => new Promise(res => { resolve = res }))
  await hit()
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'pick' } })
  await trace('clear')
  await click('pick')
  await act(async () => resolve({ ...view, target }))
  expect(element('selection')).toBeNull()
  await hit()
  expect(element('selection').textContent).toContain(target.selector)
})
it.each([false, true])('reacquires a mark and replays an armed check exactly once after an update, batched=%s', async batched => {
  await show()
  await trace('start')
  await hit()
  await trace('expect')
  await hit()
  await trace('auto')
  await click('pick')
  await hit()
  input('note', '放大按钮')
  await click('draft')
  livePreview.mockResolvedValueOnce(updated)
  if (batched) await advance(87)
  else {
    await advance(80)
    for (let i = 0; i < 7; i++) await advance(1)
  }
  const sent = calls().filter(req => req.kind === 'frame' && req.digest === updated.digest)
  expect(sent).toMatchObject([
    { action: { kind: 'locate' } }, { refresh: true }, { action: { kind: 'locate' } },
    { action: { kind: 'pick' } }, { action: { kind: 'click', expectedSelector: target.selector } }, { action: { kind: 'locate' } },
  ])
  expect(element('selection')).toBeNull()
  expect(element('located').textContent).toContain('已找到')
  expect(host.querySelector('[data-testid="trace-status"]')?.getAttribute('data-result')).toBe('pass')
})
it('keeps the unsent change note but requires a fresh pick if files update while composing', async () => {
  await show()
  await click('pick')
  await hit()
  input('note', '保留修改意见')
  livePreview.mockResolvedValueOnce(updated)
  await advance(80)
  expect(element('selection')).toBeNull()
  expect(element('pick').getAttribute('aria-pressed')).toBe('true')
  expect(host.textContent).toContain('修改意见已保留')
  await hit()
  expect((element('note') as HTMLTextAreaElement).value).toBe('保留修改意见')
  expect(onDraft).not.toHaveBeenCalled()
  await click('draft')
  expect(onDraft).toHaveBeenCalledWith({ ...updated, target }, target, '保留修改意见')
})
