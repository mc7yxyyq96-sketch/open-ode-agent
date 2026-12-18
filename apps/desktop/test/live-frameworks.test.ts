// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { LiveFramework, LiveRequest, LiveResponse, LiveStack, LiveView } from '@ode/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { sourceKey } from '../src/renderer/src/lib/live-canvas'
import { projectMark, visualRequest } from '../src/renderer/src/lib/visual-request'
import { receiptSpec } from '../src/renderer/src/lib/visual-folds'
import { frameworkChoice } from '../src/renderer/src/lib/visual-stack'
import { LiveCanvas } from '../src/renderer/src/ui/LiveCanvas'
import { VisualRequest } from '../src/renderer/src/ui/VisualRequest'
import { VisualReceipt } from '../src/renderer/src/ui/VisualReceipt'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const api = { backend: 'backend/main.py', app: 'service' }
const vite: LiveFramework = { entry: 'web/index.html', stack: { framework: 'vite', frontend: 'web/package.json', ...api } }
const next: LiveFramework = { entry: 'front/package.json', stack: { framework: 'next', frontend: 'front/package.json', backend: '' } }
const fast: LiveFramework = { entry: api.backend, stack: { framework: 'fastapi', frontend: '', ...api } }
const leaf = { source: { toolCallId: 'code', taskId: 'web' }, title: '设计' }
const candidate = { source: { checkId: 'trial' }, title: '候选版本' }
const livePreview = vi.fn<(sid: string, req: LiveRequest, signal?: AbortSignal) => Promise<LiveResponse>>()
const client = { livePreview } as unknown as AgentClient
const onEntry = vi.fn(), onDevelop = vi.fn()
const requests = () => livePreview.mock.calls.map(c => c[1])
const opened = () => requests().filter(r => r.kind === 'open')
let root: Root, host: HTMLElement
const render = async (over: Partial<Parameters<typeof LiveCanvas>[0]> = {}) =>
  act(async () => root.render(h(LiveCanvas, { client, sid: 'demo', busy: false, stackEnabled: true,
    onEntry, onDevelop, onDraft: vi.fn(), ...over })))
const get = (id: string) => host.querySelector<HTMLButtonElement>('[data-testid="live-' + id + '"]')!
const click = (id: string) => act(async () => get(id).click())
const list = (frameworks: LiveFramework[], entries: string[] = []) =>
  livePreview.mockResolvedValueOnce({ kind: 'list', entries, frameworks })

beforeEach(() => {
  setLangPref('zh-CN')
  vi.resetAllMocks()
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  livePreview.mockImplementation(async (_, req) => {
    if (req.kind === 'list') return { kind: 'list', entries: [vite.entry], source: req.source, frameworks: [vite,next,fast] }
    if (req.kind === 'prepare') return { kind: 'prepared', files: [req.entry], source: req.source,
      digest: (req.source ? 'checkId' in req.source ? 'c' : 'b' : 'a').repeat(64) }
    if (req.kind === 'open') return { kind: 'view', entry: req.entry, stack: req.stack, ...req.viewport, files: [req.entry],
      digest: req.approvedDigest ?? 'f'.repeat(64), jpeg: 'test', token: sourceKey(req.source), source: req.source }
    return { kind: 'closed' }
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  setLangPref('en')
})

it.each([vite, next, fast])('runs $stack.framework only after approving the detected snapshot, including projects without HTML', async choice => {
  list([choice])
  await render()
  expect(requests()).toEqual([{ kind: 'list' }])
  expect(get('detected').textContent).toContain(choice.stack.backend || choice.stack.frontend)
  await click('run')
  expect(requests().at(-1)).toEqual({ kind: 'prepare', ...choice })
  expect(opened()).toHaveLength(0)
  expect(get('stack-panel').textContent).toContain('不会自动安装')
  await click('approve-stack')
  expect(opened()).toEqual([expect.objectContaining({ ...choice, approvedDigest: 'a'.repeat(64) })])
  expect(onEntry).toHaveBeenCalledWith(choice.entry, choice.stack)
  expect(get('version').textContent).toContain('运行中')
  await click('develop')
  const view = onDevelop.mock.calls[0]![0] as LiveView
  const mark = projectMark(view)!
  expect(visualRequest(mark, true).error).toContain('启动')
  expect(visualRequest({ ...mark, visual: { ...mark.visual!, launch: true } }, true)).toEqual({ spec: choice })
  expect(visualRequest({ ...mark, visual: { ...mark.visual!, launch: true, stack: { ...choice.stack, app: 'other' } } }, true).error).toBeTruthy()
  await click('mobile')
  expect(requests().at(-1)).toEqual({ kind: 'prepare', ...choice })
  expect(opened()).toHaveLength(1)
  await click('approve-stack')
  expect(opened().at(-1)?.viewport.width).toBe(390)
  await click('stack')
  expect(get('view')).toBeNull()
  expect(get('approve-stack')).toBeTruthy()
  expect(opened()).toHaveLength(2)
})

it('keeps launch approvals separate for the workspace, an author and a candidate', async () => {
  await render({ leaves: [leaf, candidate] })
  await click('run')
  expect(get('leaf-0').dataset.state).toBe('approval')
  await click('approve-stack')
  expect(opened()).toHaveLength(1)
  await click('leaf-0')
  expect(get('stack-panel').textContent).toContain('bbbbbbbbbb')
  await click('approve-stack')
  await click('candidate')
  expect(get('stack-panel').textContent).toContain('cccccccccc')
  await click('approve-stack')
  await click('main')
  expect(opened().map(r => r.source)).toEqual([undefined,leaf.source,candidate.source])
  expect(opened().map(r => r.approvedDigest)).toEqual(['a','b','c'].map(x => x.repeat(64)))
  await click('stop')
  expect(requests().filter(r => r.kind === 'close')).toHaveLength(3)
})

it('preserves the user choice and never falls back to offline when preparation or startup fails', async () => {
  await render()
  const menu = get('entry')
  await act(async () => {
    menu.value = 'project:1'
    menu.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(get('detected').textContent).toContain(next.entry)
  livePreview.mockResolvedValueOnce({ kind: 'prepared', digest: 'e'.repeat(64), source: candidate.source, files: [] })
  await click('run')
  expect(get('approve-stack')).toBeNull()
  await click('prepare-stack')
  livePreview.mockRejectedValueOnce({ code: 'live_stack' })
  await click('approve-stack')
  expect(get('error').textContent).toContain('依赖')
  expect(get('detected').textContent).toContain(next.entry)
  expect(opened()).toHaveLength(1)
  expect(opened()[0]).toMatchObject(next)
  expect(get('view')).toBeNull()
})

it('a restored framework must obtain fresh approval even when Vite also has an offline entry', async () => {
  await render({ entry: vite.entry, savedStack: vite.stack })
  expect(get('approve-stack')).toBeTruthy()
  await click('approve-stack')
  expect(opened()).toHaveLength(1)
  await render({ entry: vite.entry, savedStack: vite.stack, stackEnabled: false })
  expect(get('view')).toBeNull()
  await render({ entry: vite.entry, savedStack: vite.stack })
  expect(opened()).toHaveLength(1)
  expect(get('approve-stack')).toBeTruthy()
})

it('the preflight fields are fixed, named in joint acceptance and never inferred from untrusted data', async () => {
  for (const stack of [
    { ...vite.stack, framework: 'npm' }, { ...vite.stack, frontend: '../package.json' }, { ...vite.stack, cmd: 'npm start' },
    { ...vite.stack, app: 'app()' }, { ...fast.stack, frontend: 'package.json' }, { ...fast.stack, backend: '' },
    { ...fast.stack, files: [] }, { ...fast.stack, app: undefined }, { ...next.stack, frontend: '/package.json' },
  ]) expect(frameworkChoice({ ...vite, stack })).toBe(false)
  expect(receiptSpec(JSON.stringify({ visual: { ...vite, entry: 'other.html' } }))).toBeUndefined()
  expect(receiptSpec(JSON.stringify({ visual: vite }))).toEqual(vite)
  await act(async () => root.render(h(VisualReceipt, { plan: vite })))
  expect(host.textContent).toContain('Vite + FastAPI')
  expect(host.textContent).toContain(api.app)
  expect(host.textContent).not.toContain('Node')
  const value = { enabled: true, stack: vite.stack, clicks: '', selector: '', expected: '' }
  const update = vi.fn()
  await act(async () => root.render(h(VisualRequest, { value, update, disabled: false, runtime: true })))
  const input = host.querySelector<HTMLInputElement>('[data-testid=visual-stack]')!
  expect(input.checked).toBe(false)
  await act(async () => input.click())
  expect(update).toHaveBeenCalledWith({ ...value, launch: true })
})

it('rejects a different FastAPI symbol in an otherwise matching reply', async () => {
  list([fast])
  await render()
  await click('run')
  const stack: LiveStack = { ...fast.stack, app: 'other' }
  livePreview.mockResolvedValueOnce({ ...fast, stack, kind: 'view', token: 'stale', jpeg: 'image', files: [fast.entry],
    digest: 'a'.repeat(64), width: 1024, height: 720 })
  await click('approve-stack')
  expect(get('view')).toBeNull()
  expect(requests().at(-1)).toEqual({ kind: 'close', token: 'stale' })
  expect(get('error').textContent).toContain('重新核对')
})

it('cancels a long Next build on stop and closes a late token', async () => {
  list([next])
  await render()
  await click('run')
  let finished!: (value: LiveResponse) => void
  livePreview.mockImplementationOnce(() => new Promise(resolve => { finished = resolve }))
  await click('approve-stack')
  const signal = livePreview.mock.calls.at(-1)?.[2]
  expect(signal?.aborted).toBe(false)
  expect(get('canvas').textContent).toContain('正在构建并启动 Next.js')
  await click('stop')
  expect(signal?.aborted).toBe(true)
  await act(async () => finished({ ...next, kind: 'view', token: 'late', jpeg: 'x', files: [next.entry],
    digest: 'a'.repeat(64), width: 1024, height: 720 }))
  expect(requests().at(-1)).toEqual({ kind: 'close', token: 'late' })
  expect(get('view')).toBeNull()
})

it('keeps the offline Vite entry available separately and plans cannot launch frameworks', async () => {
  await render()
  const menu = get('entry')
  await act(async () => {
    menu.value = vite.entry
    menu.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(get('detected')).toBeNull()
  await click('run')
  expect(opened()[0]).toMatchObject({ entry: vite.entry })
  expect(opened()[0]?.stack).toBeUndefined()
  await render({ sid: 'planning', stackEnabled: false })
  expect(get('detected')).toBeNull()
  expect(get('entry').textContent).not.toContain('FastAPI')
})
