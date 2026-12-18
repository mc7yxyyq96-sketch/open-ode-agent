// @vitest-environment jsdom
import { act, createElement } from 'react'
import type { ToolItem } from '@ode/client'
import type { Flight, FlightState } from '../src/renderer/src/lib/fold-flock'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { FOLD_KEY, setFold, useFold, useFoldWindow } from '../src/renderer/src/lib/fold-mode'
import { FoldLeaf, FoldMini, FoldStart } from '../src/renderer/src/ui/FoldWorkspace'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLElement
const noop = () => {}
const team = { rows: [], onOpen: noop, onAll: noop }
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  setLangPref('en')
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setFold(true)
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Fold workspace', () => {
  it('makes suggestions opt-in and switches to a comparison only for multiple attachments', () => {
    const onPrompt = vi.fn()
    const start = (count: number) => act(() => root.render(createElement(FoldStart, { sessions: [], active: true, count, onProject: noop, onPrompt })))
    start(1)
    expect(host.textContent).toContain('Summarize')
    start(2)
    expect(onPrompt).not.toHaveBeenCalled()
    act(() => host.querySelector('button')!.click())
    expect(onPrompt).toHaveBeenCalledWith('Compare the materials and list the differences.')
  })

  it('shows real file names and only the active masked command when the pocket is empty', () => {
    const props = { ...team, busy: true, items: [], onGit: noop, onFolder: noop, onHistory: noop, onNew: noop, onAttach: noop }
    const tool = { id: 'x', kind: 'tool' as const, name: 'Bash', status: 'running' as const, input: { command: 'API_TOKEN=private_not_for_preview pnpm test' } }
    act(() => root.render(createElement(FoldLeaf, { ...props, files: [], tool })))
    expect(host.textContent).toContain('pnpm test')
    expect(host.innerHTML).not.toContain('private_not_for_preview')
    act(() => root.render(createElement(FoldLeaf, { ...props, files: [{ id: 'f', name: 'notes.csv' }], tool })))
    expect(host.querySelector('.fold-sheet')?.textContent).toContain('notes.csv')
    expect(host.querySelector('.fold-live')).toBeNull()
  })

  it('focuses on the live child and opens exactly that id', () => {
    const onOpen = vi.fn()
    const member = { id: 'a', role: 'review', description: 'Read', steps: 1, state: 'running' as const }
    act(() => root.render(createElement(FoldMini, { ...team, title: 'my task', busy: true, waiting: false, onOpen, onRestore: noop,
      rows: [{ ...member, id: 'old', state: 'done' }, member] })))
    expect(host.querySelectorAll('.fold-mini-helpers button')).toHaveLength(1)
    act(() => host.querySelector<HTMLButtonElement>('.fold-mini-helpers button')!.click())
    expect(onOpen).toHaveBeenCalledWith('a')
  })

  it('keeps the same three workers visible while one is paused, then opens only the selected child', () => {
    const onOpen = vi.fn()
    const child = (id: string, state: FlightState, tool?: string): Flight => {
      const call: ToolItem = { kind: 'tool', name: 'Task', id, input: { description: id }, status: 'running' }
      if (state !== 'waiting') call.agent = { id: 'child-' + id, role: 'analyst', description: id, status: 'running', items: [] }
      return { call, state, tool }
    }
    const group = { readers: [child('Cost', 'running', 'Read'), child('Dates', 'paused'), child('Warranty', 'running', 'Grep')],
      reviewer: child('Review', 'waiting'), reports: 0, incomplete: false, latest: true }
    act(() => root.render(createElement(FoldMini, { ...team, group, title: 'Compare', busy: true, waiting: false, onOpen, onRestore: noop })))
    const pocket = host.querySelector('.flock-pocket')!
    expect([...pocket.querySelectorAll('.flock-worker svg.fold-worker')].map((s) => s.getAttribute('data-pose'))).toEqual(['reading', 'paused', 'searching'])
    expect(pocket.querySelector<HTMLButtonElement>('.flock-checkpoint')!.disabled).toBe(true)
    act(() => pocket.querySelector<HTMLButtonElement>('.flock-worker[data-state=paused] button')!.click())
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('child-Dates')
  })

  it('returns from compact mode on an approval or Esc, keeps the layout preference and removes the listener', async () => {
    const remove = vi.fn()
    const setCompact = vi.fn(async (on: boolean) => on)
    let signal!: (value: boolean) => void
    vi.stubGlobal('agent', { fold: { setCompact, onChange: (f: typeof signal) => { signal = f; return remove } } })
    function View({ blocked }: { blocked: boolean }) {
      const fold = useFold()
      const { mini } = useFoldWindow(fold, blocked, noop)
      return mini ? 'mini' : fold ? 'leaf' : 'classic'
    }
    act(() => root.render(createElement(View, { blocked: false })))
    act(() => signal(true))
    expect(host.textContent).toBe('mini')
    await act(async () => root.render(createElement(View, { blocked: true })))
    expect(setCompact).toHaveBeenCalledWith(false)
    expect(host.textContent).toBe('leaf')
    act(() => root.render(createElement(View, { blocked: false })))
    act(() => signal(true))
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(setCompact).toHaveBeenCalledTimes(2)
    act(() => setFold(false))
    expect(host.textContent).toBe('classic')
    expect(localStorage.getItem(FOLD_KEY)).toBe('off')
    act(() => root.render(null))
    expect(remove).toHaveBeenCalledOnce()
  })
})
