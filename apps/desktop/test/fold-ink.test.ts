// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/src/ui/Composer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
const button = (sel: string) => document.querySelector<HTMLButtonElement>(sel)!
const textarea = () => document.querySelector('textarea')!
const send = vi.fn(), stop = vi.fn(), deliver = vi.fn()
const render = (props: Partial<ComponentProps<typeof Composer>> = {}) => act(() => {
  root.render(createElement(Composer, {
    foldSession: 'one', draft: '保留原文', setDraft: vi.fn(), onSend: send, onStop: stop, onDeliver: deliver,
    onAttach: vi.fn(), busy: false, disabled: false, modes: ['default'], setMode: vi.fn(), providers: [],
    setModel: vi.fn(), onSkills: vi.fn(), onOpenFolder: vi.fn(),
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 },
    ...props,
  }))
})
const key = (options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })
  act(() => { textarea().dispatchEvent(event) })
  return event
}
const expand = () => act(() => button('.fold-expand').click())

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  root = createRoot(document.body.appendChild(document.createElement('main')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Fold writing sheet', () => {
  it('keeps the same input, caret and draft across Escape, and submits long form only on a modified Enter', async () => {
    await render()
    const ta = textarea()
    ta.setSelectionRange(2, 2)
    await expand()
    expect(document.activeElement).toBe(ta)
    expect(ta.selectionStart).toBe(2)
    expect(key().defaultPrevented).toBe(false)
    expect(key({ shiftKey: true }).defaultPrevented).toBe(false)
    expect(send).not.toHaveBeenCalled()
    key({ metaKey: true })
    key({ ctrlKey: true })
    expect(send).toHaveBeenCalledTimes(2)
    expect(key({ key: 'Escape' }).defaultPrevented).toBe(true)
    expect(button('.fold-expand').getAttribute('aria-expanded')).toBe('false')
    expect(textarea()).toBe(ta)
    expect(ta.value).toBe('保留原文')
    key()
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('never carries the expanded mode over to another conversation or the classic layout', async () => {
    await render()
    await expand()
    await render({ foldSession: 'two' })
    expect(button('.fold-expand').getAttribute('aria-expanded')).toBe('false')
    await expand()
    await render({ foldSession: undefined })
    expect(button('.fold-expand')).toBeNull()
    expect(button('.composer-bar .send')).toBeTruthy()
    expect(document.querySelectorAll('.send')).toHaveLength(1)
  })

  it('leaves composition keys to the IME, including key code 229, without bubbling Escape or sending on repeat', async () => {
    await render()
    const escape = vi.fn()
    window.addEventListener('keydown', escape, { once: true })
    try {
      key({ isComposing: true })
      key({ keyCode: 229 })
      act(() => { textarea().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
      key()
      key({ key: 'Escape' })
      expect(escape).not.toHaveBeenCalled()
      act(() => { textarea().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
      key({ repeat: true })
      expect(send).not.toHaveBeenCalled()
      key()
      expect(send).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener('keydown', escape)
    }
  })

  it('uses one file picker and respects the team loading gate for click and both Enter modes', async () => {
    await render({ sendBlocked: true })
    const pick = vi.spyOn(document.querySelector<HTMLInputElement>('input[type=file]')!, 'click').mockImplementation(() => {})
    await act(async () => button('.fold-attach').click())
    expect(pick).toHaveBeenCalledOnce()
    expect(button('.send').disabled).toBe(true)
    button('.send').click()
    key()
    await expand()
    key({ ctrlKey: true })
    expect(send).not.toHaveBeenCalled()
  })

  it('switches to stop, queue, and steer when a task starts', async () => {
    await render()
    await expand()
    await render({ busy: true })
    expect(button('.fold-expand')).toBeNull()
    key({ shiftKey: true })
    key()
    key({ ctrlKey: true })
    expect(deliver.mock.calls).toEqual([['queue'], ['steer']])
    await act(async () => button('.send.stop').click())
    expect(stop).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
  })
})
