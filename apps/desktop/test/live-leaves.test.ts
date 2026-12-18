// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { LiveRequest, LiveResponse, LiveSource, LiveView, VisualReport } from '@ode/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { screens, sourceKey } from '../src/renderer/src/lib/live-canvas'
import { LiveCanvas, type LiveLeaf } from '../src/renderer/src/ui/LiveCanvas'
import { liveTiles } from '../src/renderer/src/ui/LiveLeaves'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const entry = 'index.html'
const one: LiveLeaf = { source: { toolCallId: 'run', taskId: 'fare' }, title: '往返票与计价', status: 'running' }
const two: LiveLeaf = { source: { toolCallId: 'run', taskId: 'test' }, title: '测试', status: 'done' }
const candidate: LiveLeaf = { source: { checkId: 'joint' }, title: '候选版本' }
const leaves = [one, two, candidate]
const open = new Map<string, LiveView>()
const pending = new Set<string>()
const onDraft = vi.fn(), onDevelop = vi.fn(), onEntry = vi.fn()
const livePreview = vi.fn<(sid: string, req: LiveRequest, signal?: AbortSignal) => Promise<LiveResponse>>()
const client = { livePreview } as unknown as AgentClient
const calls = () => livePreview.mock.calls.map(c => c[1])
const opened = () => calls().filter(c => c.kind === 'open')
type Options = Partial<Parameters<typeof LiveCanvas>[0]>
const render = (options?: Options) => act(async () => root.render(
  h(LiveCanvas, { client, leaves, sid: 'demo', busy: false, onEntry, onDraft, onDevelop, ...options })))
const get = (id: string) => host.querySelector<HTMLElement>('[data-testid="' + id + '"]')!
const button = (id: string) => get('live-' + id)
const click = (id: string) => act(async () => button(id).click())
const trace = (id: string) => act(async () => get('trace-' + id).click())
const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms).then(() => {}))
const hit = async () => {
  const image = button('view')
  image.getBoundingClientRect = () => new DOMRect(10, 20, 512, 360)
  await act(async () => image.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 60 })))
}
function tokenFor(source?: LiveSource) {
  return [...open].find(([, v]) => sourceKey(v.source) === sourceKey(source))![0]
}
let root: Root, host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  open.clear()
  pending.clear()
  let sequence = 0
  livePreview.mockImplementation(async (_, req) => {
    if (req.kind === 'list') return { kind: 'list', entries: [entry], source: req.source }
    if (req.kind === 'close') {
      open.delete(req.token)
      return { kind: 'closed' }
    }
    if (req.kind === 'open') {
      if (pending.has(sourceKey(req.source))) throw { code: 'live_source' }
      const id = ++sequence
      const view: LiveView = {
        kind: 'view', token: 'secret-' + id, entry: req.entry, ...req.viewport,
        files: [entry], jpeg: 'jpeg' + id, digest: id.toString(16).repeat(64), source: req.source,
        revision: req.source ? 'abcabcaaa'.repeat(4) : undefined,
      }
      open.set(view.token, view)
      return view
    }
    const frame = open.get(req.token)!
    return req.action ? { ...frame, target: { tag: 'button', selector: '#book', label: '预订', x: 20, y: 30, width: 50, height: 32 } } : frame
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('lists only the requested fold before launch, mounts all peers and promotes a preview without restarting it', async () => {
  await render()
  expect(open.size).toBe(0)
  await click('leaf-0')
  expect(calls().at(-1)).toEqual({ kind: 'list', source: one.source })
  await click('run')
  expect(opened().map(o => o.source)).toEqual([undefined, one.source, two.source, candidate.source])
  expect(button('leaves').querySelectorAll('img')).toHaveLength(4)
  expect(button('leaf-0').dataset.state).toBe('live')
  expect(button('leaf-0').dataset.digest).toBe(button('canvas').dataset.digest)
  expect(button('origin').textContent).toContain(one.title)
  expect(button('pick')).toBeNull()
  expect(button('develop')).toBeNull()
  await hit()
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'click' }, token: tokenFor(one.source) })
  await click('candidate')
  await hit()
  expect(calls().at(-1)).toMatchObject({ action: { kind: 'click' }, token: tokenFor(candidate.source) })
  await click('main')
  expect(button('origin')).toBeNull()
  expect(button('pick')).toBeTruthy()
  expect(button('develop')).toBeTruthy()
  expect(host.innerHTML).not.toContain('secret-')
  expect(onEntry).toHaveBeenCalledTimes(1)
  expect(opened()).toHaveLength(4)
  await click('stop')
  expect(open.size).toBe(0)
  expect(host.querySelector('img')).toBeNull()
})
it('preserves the main browser and draft while switching branches, with independent device sizes', async () => {
  await render()
  await click('run')
  const original = tokenFor(), first = tokenFor(one.source)
  await click('pick')
  await hit()
  await click('leaf-0')
  expect(button('note')).toBeNull()
  await click('mobile')
  expect(open.has(first)).toBe(false)
  expect(open.get(tokenFor(one.source))?.width).toBe(screens.mobile.width)
  expect(open.get(original)?.width).toBe(screens.desktop.width)
  await click('main')
  expect(button('note')).toBeTruthy()
  expect(tokenFor()).toBe(original)
  expect(onDraft).not.toHaveBeenCalled()
  await click('leaf-0')
  expect(button('mobile').getAttribute('aria-pressed')).toBe('true')
  expect(button('note')).toBeNull()
})
it('waits for opt-in when peers arrive during a solo preview, without losing the workspace', async () => {
  await render({ entry, leaves: [] })
  const main = tokenFor()
  await render({ entry })
  expect(open.size).toBe(1)
  expect(button('leaves')).toBeNull()
  await click('gallery')
  expect(open.size).toBe(4)
  expect(tokenFor()).toBe(main)
  await tick(400)
  expect(button('main').dataset.state).toBe('live')
  await render({ sid: 'elsewhere', leaves: [] })
  expect(open.size).toBe(0)
  expect(button('view')).toBeNull()
})
it('joins only the approved visual entry and never routes a stale selection to the main project', async () => {
  await render({ entry, visualEntry: 'different.html' })
  expect(open.size).toBe(1)
  await render({ entry, visualEntry: entry })
  expect(open.size).toBe(4)
  await click('leaf-1')
  await render({ entry, leaves: [one] })
  expect(button('view')).toBeNull()
  expect(button('canvas').dataset.state).toBe('error')
  expect(button('develop')).toBeNull()
  await click('main')
  expect(open.size).toBe(2)
  expect(button('view')).toBeTruthy()
})
it('isolates unavailable sources and reopens after a worktree transition', async () => {
  pending.add(sourceKey(one.source))
  await render()
  await click('run')
  expect(button('leaf-0').dataset.state).toBe('unavailable')
  const main = tokenFor()
  await click('leaf-0')
  expect(button('error').textContent).toContain('工作区')
  expect(button('view')).toBeNull()
  pending.clear()
  await render({ leaves: [{ ...one, status: 'done' }, two, candidate] })
  expect(button('view')).toBeTruthy()
  expect(tokenFor()).toBe(main)
  expect(button('leaf-0').dataset.state).toBe('live')
})
it('discards a cross-fold frame and keeps its neighbours visible', async () => {
  await render()
  await click('run')
  await click('leaf-1')
  const token = tokenFor(two.source)
  open.get(token)!.source = candidate.source
  await hit()
  expect(button('view')).toBeNull()
  expect(open.has(token)).toBe(false)
  expect(button('leaf-1').querySelector('img')).toBeNull()
  expect(button('main').querySelector('img')).toBeTruthy()
  await click('retry')
  expect(button('view')).toBeTruthy()
  expect(tokenFor(two.source)).not.toBe(token)
})
it('only attaches acceptance evidence to the matching project revision', async () => {
  const visual: VisualReport = {
    entry, digest: '2'.repeat(64), passed: true,
    screens: [{ ...screens.desktop, issues: [], hash: 'abcdef012345', steps: 3 }],
  }
  const selected = { ...one, visual, visualRetest: true }
  await render({ leaves: [selected], source: one.source })
  await click('run')
  expect(button('visual').textContent).toContain('复测通过')
  expect(button('visual').textContent).toContain('1024 × 720')
  const view = open.get(tokenFor(one.source))!
  open.set(view.token, { ...view, digest: 'c'.repeat(64) })
  await tick(400)
  expect(button('visual')).toBeNull()
  expect(button('origin').textContent).toContain('与验收版本不同')
  expect(button('leaf-0').querySelector('.ll-seal')).toBeNull()
})
it('passes recorded clicks and expectation to development only from the main workspace', async () => {
  await render()
  await click('run')
  await trace('start')
  await hit()
  await trace('expect')
  await hit()
  await click('develop')
  expect(onDevelop).toHaveBeenCalledWith(expect.objectContaining({ token: tokenFor() }),
    { entry, clicks: ['#book'], expect: { selector: '#book', text: '预订' } })
  await render({ busy: true })
  await click('develop')
  expect(onDevelop).toHaveBeenCalledTimes(1)
})
it('keeps source identity distinct by tool, task and candidate and limits the number of visible authors', () => {
  const authors = Array.from({ length: 6 }, (_, index) => ({ ...one, source: { toolCallId: String(index), taskId: 'a' } }))
  const group = liveTiles([...authors, authors[1]!, candidate], authors[1]!.source, true)
  expect(group.tiles).toHaveLength(5)
  expect(group.current?.source).toEqual(authors[1]!.source)
  expect(group.next).toEqual(authors[3]!.source)
  expect(sourceKey({ checkId: 'a' })).not.toBe(sourceKey({ toolCallId: 'a', taskId: '' }))
})
