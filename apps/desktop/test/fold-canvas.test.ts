// @vitest-environment jsdom
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, ToolItem } from '@ode/client'
import type { WireEvent } from '@ode/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canvasStatus, canvasTarget, canvasTurns, displayCommand, displayResult, displayTarget, watchCanvas, type StageSignal } from '../src/renderer/src/lib/fold-canvas'
import { foldSources } from '../src/renderer/src/lib/fold-sources'
import { useFoldStage } from '../src/renderer/src/ui/FoldCanvas'
import { CanvasBesideChat } from '../src/renderer/src/ui/FoldTool'
import { CommandCard, EditCard } from '../src/renderer/src/ui/Tool'
import type { PanelId } from '../src/renderer/src/ui/Panels'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= function () {}
const call = (changes: Partial<ToolItem> = {}): ToolItem => ({
  kind: 'tool', name: 'Write', id: 'w1', input: { file_path: 'quote.md' }, status: 'done', output: 'written', ...changes,
})
const user = (id: string): ChatItem => ({ kind: 'user', id, text: '核对报价' })

describe('work canvas evidence', () => {
  it('ignores replayed events, child files and failed writes for transient UI', () => {
    const events: StageSignal[] = []
    const observe = watchCanvas('s1', x => events.push(x))
    const write: WireEvent = { seq: 8, type: 'tool.result', name: 'Write', toolCallId: 'w1', output: 'ok', isError: false }
    observe({ type: 'hello', seq: 4, busy: true })
    observe({ type: 'turn.start', text: 'old', seq: 1 })
    observe({ ...write, seq: 2 })
    observe({ type: 'done', reason: 'stop', seq: 4 })
    expect(events).toEqual([])
    observe({ type: 'turn.start', text: 'new', seq: 5 })
    observe({ ...write, seq: 6, isError: true })
    observe({ ...write, seq: 7, agent: { id: 'child', role: 'analyst' } } as WireEvent)
    observe(write)
    observe(write)
    observe({ type: 'done', reason: 'error', seq: 9 })
    expect(events).toEqual([{ sid: 's1', turn: 5 }, { sid: 's1', turn: 5, delivery: { seq: 8, id: 'w1' } }])
    observe({ type: 'turn.start', text: 'new', seq: 10 })
    observe({ type: 'done', reason: 'stop', seq: 11 })
    expect(events.at(-1)).toEqual({ sid: 's1', turn: 10, done: 11 })
  })

  it('does not infer artifacts from commands, paths in prose, missing results or rejected paths', () => {
    const files = foldSources([call()], '/safe')
    expect(canvasTarget(call(), files)?.file?.path).toBe('quote.md')
    expect(canvasTarget(call({ name: 'Read' }), files)).toBeUndefined()
    expect(canvasStatus(call({ output: undefined }))).toBe('unknown')
    expect(canvasStatus(call({ isError: true }))).toBe('error')
    expect(canvasTarget(call({ status: 'denied' }), files)).toBeUndefined()
    for (const file_path of ['../x', '.env', '/adjacent/file.csv', 'auth.json']) {
      const t = call({ input: { file_path } })
      expect(canvasTarget(t, foldSources([t], '/safe'))).toBeUndefined()
    }
    const picture = call({ name: 'browser_screenshot', images: [{ path: 'capture.png', mediaType: 'image/png' }] })
    expect(canvasTarget(picture, [])?.page).toBe('images')
    expect(canvasTarget({ ...picture, isError: true }, [])).toBeUndefined()
  })

  it('keeps steering and child calls within their parent request', () => {
    const task = call({ id: 'task', name: 'Task', agent: { id: 'a', role: 'check', description: '', status: 'done', items: [call()] } })
    const turns = canvasTurns([user('a'), task, { ...user('b'), steered: true } as ChatItem, call({ id: 'after' }), user('c')])
    expect(turns.map(t => t.calls.map(c => c.id))).toEqual([['task', 'after'], []])
  })

  it('limits shell display to masked output, excludes sensitive drafts and hides URL credentials', () => {
    const t = call({ name: 'Bash', input: { command: 'DEPLOY_TOKEN=hiddenValue987 npm test' }, output: 'finished',
      live: { text: 'processing', chunks: 1, at: 1, elapsedMs: 10 } })
    expect(displayCommand(t)).toContain('[REDACTED]')
    expect(displayResult({ ...t, status: 'running' })).toBe('processing')
    expect(displayResult(t)).toBe('finished')
    expect(displayResult({ ...t, status: 'denied' })).toBe('')
    expect(displayResult({ ...t, permission: { requestId: 'x', reason: '', sensitive: { category: 'send', reason: '' } } })).toBe('')
    expect(displayTarget(call({ name: 'WebFetch', input: { url: 'https://name:pass@docs.test/a?key=hidden' } }), [])).toBe('docs.test')
  })
})

describe('work canvas interaction', () => {
  let host: HTMLElement, root: Root, stage: ReturnType<typeof useFoldStage>
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    localStorage.clear()
    vi.unstubAllGlobals()
  })
  function App({ width, sid, initial }: { width: number; sid: string; initial: PanelId | null }) {
    const [panel, setPanel] = useState<PanelId | null>(initial)
    const items = [call()]
    stage = useFoldStage({ active: true, sid, panel, setPanel, items, files: foldSources(items, '/safe'), width, blocked: false })
    return h('div', null, panel ?? 'chat')
  }
  const mount = (width = 1440, sid = 's1', initial: PanelId | null = null) => act(() => root.render(h(App, { width, sid, initial })))
  const write = (turn: number, seq: number) => act(() => stage.setSignal({ sid: 's1', turn, delivery: { seq, id: 'w1' } }))

  it('opens on new work, respects explicit dismissal for this turn and resets on session change', async () => {
    await mount()
    await write(1, 2)
    expect(host.textContent).toBe('canvas')
    expect(stage.controls.choice?.path).toBe('quote.md')
    await act(() => stage.toggle())
    await write(1, 3)
    expect(host.textContent).toBe('chat')
    await write(4, 5)
    expect(host.textContent).toBe('canvas')
    await act(() => stage.setSignal({ sid: 's1', turn: 6 }))
    expect(host.textContent).toBe('chat')
    await write(6, 7)
    expect(host.textContent).toBe('canvas')
    await mount(1440, 's2')
    await write(8, 9)
    expect(host.textContent).toBe('chat')
    expect(stage.controls.choice).toBeUndefined()
  })

  it('never hijacks a panel, a narrow window or a user selection', async () => {
    await mount(1440, 's1', 'git')
    await write(1, 2)
    expect(host.textContent).toBe('git')
    await act(() => stage.show())
    await act(() => stage.controls.choose({ page: 'activity' }))
    await write(1, 3)
    expect(stage.controls.choice?.page).toBe('activity')
    await act(() => stage.toggle())
    await mount(830)
    await write(4, 5)
    await mount()
    expect(host.textContent).toBe('chat')
    await act(() => stage.controls.setAuto(false))
    await write(6, 7)
    expect(host.textContent).toBe('chat')
  })

  it('shows the full approval, folds the successful write beside a canvas, and preserves a manual expansion', async () => {
    const show = (t: ToolItem) => act(() => root.render(h(CanvasBesideChat.Provider, { value: true },
      h(EditCard, { t, mode: 'unified', setMode: vi.fn(), onAnswer: vi.fn() }))))
    await show(call({ status: 'awaiting', output: undefined, permission: { requestId: 'q', reason: 'write' } }))
    expect(host.querySelector('.approval')).toBeTruthy()
    await show(call())
    expect(host.querySelector('.card.collapsed')).toBeTruthy()
    await act(() => host.querySelector<HTMLButtonElement>('.card-title')!.click())
    await show(call())
    expect(host.querySelector('.card.collapsed')).toBeNull()
    await show(call({ status: 'error', output: 'write failed' }))
    expect(host.textContent).toContain('write failed')
  })

  it('streams a foreground command into chat when the work canvas is closed', async () => {
    const running = call({ name: 'Bash', input: { command: 'wc -l quote.md' }, output: undefined, status: 'running',
      live: { text: '5 quote.md', chunks: 1, at: 1, elapsedMs: 100 } })
    await act(() => root.render(h(CommandCard, { t: running })))
    expect(host.querySelector('.term-out')?.textContent).toContain('5 quote.md')
  })
})
