// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary, ModelCheckResponse } from '@ode/server'
import { ConnectionDetail } from '../src/renderer/src/ui/ConnectionDetail'
import { _resetLocale } from '../src/renderer/src/i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const saved: ConnectionSummary = {
  id: 'c1', name: 'Local', preset: 'custom', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:5555/v1',
  enabled: true, usable: true, key: 'none', selfHosted: false, deployReason: 'cloud-host',
  createdAt: '2026-12-17', updatedAt: '2026-12-17',
  models: [{ id: 'A', enabled: true }, { id: 'off', enabled: false }, { id: 'B', enabled: true }],
}
const run = vi.fn<AgentClient['checkConnectionModel']>()
const client = { checkConnectionModel: run } as unknown as AgentClient
let root: Root, host: HTMLElement
beforeEach(() => {
  _resetLocale({ pref: 'zh-CN' })
  run.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  _resetLocale({ pref: 'en' })
})
async function render(conn = saved) {
  await act(async () => root.render(createElement(ConnectionDetail, {
    client, conn, onChanged: async () => {}, onRemoved: () => {}, onError: () => {},
  })))
}
const panel = () => host.querySelector<HTMLDetailsElement>('.conn-capabilities')!
const start = () => panel().querySelector<HTMLButtonElement>('.conn-check-run')!
async function pick(model: string) {
  const field = panel().querySelector('select')!
  field.value = model
  await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })) })
}
describe('saved connection model check', () => {
  it('waits for an explicit click, warns about usage, excludes disabled models and clears stale results', async () => {
    run.mockResolvedValue({ text: 'ok', tool: 'mismatch', latencyMs: 23 })
    await render()
    expect(panel().open).toBe(false)
    await act(async () => panel().querySelector('summary')!.click())
    expect(panel().textContent).toContain('可能产生 Token 费用')
    expect([...panel().querySelectorAll('option')].map(o => o.value)).toEqual(['A', 'B'])
    await pick('B')
    expect(run).not.toHaveBeenCalled()
    await act(async () => start().click())
    expect(run).toHaveBeenCalledExactlyOnceWith('c1', 'B', expect.anything())
    expect(panel().textContent).toContain('文本回复 · 通过')
    expect(panel().textContent).toContain('工具调用 · 回复与要求不符')
    expect(panel().textContent).toContain('23 ms')
    await pick('A')
    expect(panel().querySelector('[role=status]')).toBeNull()
  })
  it('disables checks for unsaved endpoint changes and ignores untrusted transport errors', async () => {
    run.mockRejectedValue(new Error('untrusted error body'))
    await render()
    await act(async () => start().click())
    expect(panel().textContent).not.toContain('untrusted error body')
    const endpoint = host.querySelector<HTMLInputElement>('input[placeholder^="https"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(endpoint, 'http://127.0.0.1:9/v1')
    await act(async () => { endpoint.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(start()).toBeNull()
    expect(panel().textContent).toContain('请先保存或重置')
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('aborts a pending request when navigating to a different saved connection', async () => {
    let resolve!: (value: ModelCheckResponse) => void
    run.mockImplementation(() => new Promise<ModelCheckResponse>(r => { resolve = r }))
    await render()
    await act(async () => start().click())
    const signal = run.mock.calls[0]![2]!
    expect(signal.aborted).toBe(false)
    await render({ ...saved, id: 'c2' })
    expect(signal.aborted).toBe(true)
    await act(async () => resolve({ text: 'ok', tool: 'ok', latencyMs: 100 }))
    expect(panel().querySelector('[role=status]')).toBeNull()
  })
})
