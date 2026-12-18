// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary, ModelCheckResponse } from '@ode/server'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ConnectionDetail } from '../src/renderer/src/ui/ConnectionDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const saved: ConnectionSummary = {
  id: 'one', name: 'Local service', preset: 'custom', protocol: 'openai-chat', baseURL: 'http://localhost:9000/v1',
  enabled: true, usable: true, key: 'stored', selfHosted: false, deployReason: 'cloud-host',
  createdAt: '2026-12-17', updatedAt: '2026-12-17',
  models: ['left', 'right', 'other', 'a', 'b', 'c', 'd'].map(id => ({ id, enabled: id !== 'other' })),
}
const client = {
  updateConnection: vi.fn(), testConnection: vi.fn(), checkConnectionModel: vi.fn<AgentClient['checkConnectionModel']>(),
  refreshConnectionModels: vi.fn(), removeConnection: vi.fn(), probeConnectionKey: vi.fn(),
}
const keys = { set: vi.fn(), clear: vi.fn() }
const props = {
  fold: true, client: client as unknown as AgentClient, conn: saved, vault: { available: true, strength: 'keychain' as const },
  onRemoved: vi.fn(), onError: vi.fn(), onChanged: vi.fn(), onDirty: vi.fn(), onBusy: vi.fn(),
}
let host: HTMLElement
let root: Root
beforeEach(() => {
  _resetLocale({ pref: 'zh-CN' })
  vi.stubGlobal('agent', { keys })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  _resetLocale({ pref: 'en' })
})
const render = (options?: Partial<Parameters<typeof ConnectionDetail>[0]>) => act(async () => root.render(createElement(ConnectionDetail, { ...props, ...options })))
const button = (q: string) => host.querySelector<HTMLButtonElement>(q)!
const click = (q: string) => act(async () => button(q).click())
const tab = (id: string) => click('[role=tab][data-page=' + id + ']')
const input = (q: string) => host.querySelector<HTMLInputElement>(q)!
const edit = (q: string, value: string) => act(async () => {
  const el = input(q)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const key = (el: Element, key: string) => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
})

describe('Fold connection sheet', () => {
  it('retains unsaved fields between tabs and prevents probes against the old URL', async () => {
    vi.useFakeTimers()
    await render()
    expect(host.querySelectorAll('[role=tabpanel]:not([hidden])')).toHaveLength(1)
    const url = '.conn-form input.mono'
    await edit(url, 'wrong')
    expect(button('.conn-save').disabled).toBe(true)
    await edit(url, 'http://localhost:9001/v1')
    await edit('.conn-key-input', 'example-value')
    expect(props.onDirty).toHaveBeenLastCalledWith(true)
    expect(button('.conn-key-save').disabled).toBe(true)
    expect(button('.conn-test-btn').disabled).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(client.probeConnectionKey).not.toHaveBeenCalled()
    await key(button('[role=tab][aria-selected=true]'), 'ArrowRight')
    expect(document.activeElement).toBe(button('[role=tab][data-page=models]'))
    expect(button('.conn-refresh').disabled).toBe(true)
    expect(host.querySelector('.conn-check-run')).toBeNull()
    await tab('connection')
    expect(input(url).value).toBe('http://localhost:9001/v1')
    expect(input('.conn-key-input').type).toBe('password')
    await edit('.conn-key-input', '')
    await click('.conn-card-head button.ghost')
    expect(props.onDirty).toHaveBeenLastCalledWith(false)
    expect(button('.conn-test-btn').disabled).toBe(false)
    expect(client.updateConnection).not.toHaveBeenCalled()
  })

  it('keeps pending checks alive when the model panel is hidden', async () => {
    let resolve!: (result: ModelCheckResponse) => void
    client.checkConnectionModel.mockImplementation(() => new Promise(r => { resolve = r }))
    await render()
    await tab('models')
    await click('.conn-check-run')
    const signal = client.checkConnectionModel.mock.calls[0]![2]!
    await tab('advanced')
    expect(signal.aborted).toBe(false)
    expect(button('.conn-test-btn').disabled).toBe(true)
    await click('.conn-prices-add')
    await edit('.conn-prices-row input[aria-label="输入"]', '1.50')
    expect(props.onDirty).toHaveBeenLastCalledWith(true)
    await act(async () => resolve({ text: 'ok', tool: 'mismatch', latencyMs: 28 }))
    await tab('models')
    expect(host.querySelector('.conn-check-result')?.textContent).toContain('28 ms')
    await tab('advanced')
    expect(input('.conn-prices-row input[aria-label="输入"]').value).toBe('1.50')
    await click('.conn-prices .btn.ghost')
    expect(props.onDirty).toHaveBeenLastCalledWith(false)
  })

  it('toggles only filtered results and gives a recovery action for no matches', async () => {
    await render()
    await tab('models')
    await edit('.conn-model-search input', 'zz')
    expect(button('.conn-empty button').textContent).toBe('清除筛选')
    await click('.conn-empty button')
    expect(input('.conn-model-search input').value).toBe('')
    await edit('.conn-model-search input', 'left')
    const selector = '[role=tabpanel]:not([hidden]) .conn-card-head .btn.ghost'
    expect(button(selector).textContent).toBe('停用筛选项')
    await click(selector)
    expect(client.updateConnection).toHaveBeenCalledWith('one', { models: saved.models.map(m => m.id === 'left' ? { ...m, enabled: false } : m) })
  })

  it('shows the actual enabled count after a local refresh and skips the duplicate global banner', async () => {
    client.refreshConnectionModels.mockResolvedValue({
      ok: true, models: ['left', 'other'], added: ['left', 'other'], latencyMs: 12, connection: saved,
    })
    await render()
    await tab('models')
    await click('.conn-refresh')
    expect(host.querySelector('.conn-test.ok')?.textContent).toContain('发现 2 个新模型 · 其中已启用 1 个')
    expect(host.textContent).not.toContain('默认关闭')
    expect(props.onChanged).toHaveBeenCalledWith(undefined)
  })

  it('does not display raw endpoint errors or keep a stale result after editing', async () => {
    client.testConnection.mockResolvedValue({ ok: false, status: 502, error: 'untrusted error body', models: [] })
    await render()
    await click('.conn-test-btn')
    expect(host.textContent).not.toContain('untrusted error body')
    expect(host.querySelector('.conn-test.bad')?.textContent).toContain('HTTP 502')
    await edit('.conn-form input.mono', 'http://localhost:9002/v1')
    expect(host.querySelector('.conn-test')).toBeNull()
    await key(input('.conn-form input.mono'), 'Enter')
    expect(client.updateConnection).toHaveBeenCalledWith('one', expect.objectContaining({ baseURL: 'http://localhost:9002/v1' }))
    expect(props.onBusy).toHaveBeenCalledWith(true)
    expect(props.onBusy).toHaveBeenLastCalledWith(false)
  })

  it('prioritizes Cancel and consumes Escape before dismissing the editor', async () => {
    await render()
    await click('.conn-key-clear')
    expect(document.activeElement).toBe(button('.fc-clear-key button.ghost'))
    await key(document.activeElement!, 'Escape')
    expect(host.querySelector('.fc-clear-key')).toBeNull()
    await tab('advanced')
    await click('.conn-remove')
    expect(document.activeElement).toBe(button('.conn-danger button.ghost'))
    await key(document.activeElement!, 'Escape')
    expect(host.querySelector('.conn-remove-yes')).toBeNull()
    expect(keys.clear).not.toHaveBeenCalled()
    expect(client.removeConnection).not.toHaveBeenCalled()
  })

  it('never probes a key entered for a different host after resetting the URL', async () => {
    vi.useFakeTimers()
    await render()
    await edit('.conn-form input.mono', 'http://localhost:9100/v1')
    await edit('.conn-key-input', 'example-value')
    await click('.conn-card-head button.ghost')
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(client.probeConnectionKey).not.toHaveBeenCalled()
    expect(keys.set).not.toHaveBeenCalled()
    expect(host.textContent).toContain('接口已变更')
    expect(button('.conn-key-save').disabled).toBe(false)
  })

  it('discards pending key validation while confirmation is open', async () => {
    vi.useFakeTimers()
    let finish!: (value: { ok: boolean; models: string[] }) => void
    client.probeConnectionKey.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await render()
    await edit('.conn-key-input', 'example-value')
    await act(async () => vi.advanceTimersByTimeAsync(850))
    expect(client.probeConnectionKey).toHaveBeenCalledOnce()
    await render({ suspended: true })
    await act(async () => finish({ ok: true, models: ['a'] }))
    expect(keys.set).not.toHaveBeenCalled()
  })
})
