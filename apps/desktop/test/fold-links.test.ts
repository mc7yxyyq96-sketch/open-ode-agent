// @vitest-environment jsdom
import { act, createElement } from 'react'
import type { AgentClient } from '@ode/client'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { ConnectionsPage } from '../src/renderer/src/ui/Connections'
import { ReviewDialog } from '../src/renderer/src/ui/Review'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement
let root: Root
const close = vi.fn()
const changed = vi.fn()
const select = (s: string) => host.querySelector<HTMLElement>(s)!
const click = async (s: string) => act(async () => select(s).click())
const key = async (el: HTMLElement, k: string) => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
})
const fill = (s: string, value: string) => act(() => {
  const input = select(s)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const mount = async (client: unknown, fold = true) => act(async () => {
  root.render(createElement(ConnectionsPage, { client: client as AgentClient, fold, onChanged: changed, onClose: close }))
})
const empty = { connections: async () => ({ connections: [] }) }
beforeEach(() => {
  setLangPref('en')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

describe('Fold connection directory', () => {
  it('keeps the original page outside Fold and exposes local services and search in Fold', async () => {
    await mount(empty, false)
    expect(select('.conn-page.fold-links')).toBeNull()
    expect(select('.ext-head')).not.toBeNull()
    await mount(empty)
    await click('.fl-scope button:nth-child(2)')
    expect(select('[data-preset=ollama]')).not.toBeNull()
    expect(select('[data-preset=deepseek]')).toBeNull()
    const q = '.conn-preset-search input'
    fill(q, 'DeepSeek')
    await key(select(q), 'ArrowDown')
    expect(document.activeElement).toBe(select('[data-preset=deepseek]'))
    await key(document.activeElement as HTMLElement, 'ArrowUp')
    expect(document.activeElement).toBe(select(q))
    await key(select(q), 'Escape')
    expect(close).not.toHaveBeenCalled()
    expect(select('[data-preset=ollama]')).not.toBeNull()
  })

  it('retains and then discards a draft with explicit confirmation', async () => {
    await mount(empty)
    await click('[data-preset=custom]')
    fill('.conn-custom-url', 'http://127.0.0.1:31415/v1')
    await key(select('.conn-custom-url'), 'Escape')
    expect(select('[role=alertdialog]')).not.toBeNull()
    await key(select('.fl-discard button'), 'Escape')
    expect((select('.conn-custom-url') as HTMLInputElement).value).toBe('http://127.0.0.1:31415/v1')
    expect(document.activeElement).toBe(select('.conn-custom-url'))
    await click('.fl-close')
    await click('.fl-discard .danger')
    expect(close).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
  })

  it('prevents duplicate creation and guards Escape while a provider is being created', async () => {
    let reject!: (e: Error) => void
    const addConnection = vi.fn(() => new Promise((_, fail) => { reject = fail }))
    await mount({ ...empty, addConnection })
    const p = '[data-preset=deepseek]'
    act(() => { select(p).click(); select(p).click() })
    await key(document.body, 'Escape')
    expect(addConnection).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    await act(async () => reject(new Error('Could not add')))
    expect(host.querySelector('[role=alert]')).not.toBeNull()
    await key(document.body, 'Escape')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('recovers from an initial list failure without recreating the page', async () => {
    const connections = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ connections: [] })
    await mount({ connections })
    expect(select('.fl-error')).not.toBeNull()
    await click('.fl-loading button')
    expect(select('.fl-error')).toBeNull()
    expect(select('.conn-gallery')).not.toBeNull()
  })
})

it('never requests a working-tree file under another scope while the new review is loading', async () => {
  let done!: (value: unknown) => void
  const review = vi.fn().mockResolvedValueOnce({ scope: 'tree', turns: [], adds: 1, dels: 0, files: [{ path: 'cost.ts', kind: 'added', adds: 1 }] })
    .mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
  const reviewDiff = vi.fn().mockResolvedValue({ binary: true })
  const client = { review, reviewDiff } as unknown as AgentClient
  await act(async () => root.render(createElement(ReviewDialog, {
    client, sessionId: 's', busy: false, initial: { scope: 'tree' }, mode: 'unified',
    setMode: vi.fn(), comments: [], setComments: vi.fn(), onClose: close, onSend: vi.fn(),
  })))
  expect(reviewDiff).toHaveBeenCalledTimes(1)
  await click('button[data-v=session]')
  expect(select('.rv-loading')).not.toBeNull()
  await act(async () => done({ scope: 'session', turns: [], files: [], adds: 0, dels: 0 }))
  expect(reviewDiff).toHaveBeenCalledTimes(1)
  expect(host.textContent).not.toContain('cost.ts')
})
