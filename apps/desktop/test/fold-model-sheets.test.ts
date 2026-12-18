// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { RoleSummary } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { modelPickerItems } from '../src/renderer/src/lib/model-picker'
import { ModelPickerList } from '../src/renderer/src/ui/ModelPickerList'
import { RoleModelsPage } from '../src/renderer/src/ui/RoleModels'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement
let root: Root
const providers = [{ id: 'conn:studio', label: 'Studio', available: true, models: ['base', 'deep'] }]
const role = (name: string, pinned?: string): RoleSummary => ({ name, pinned, source: 'builtin', description: 'Role description', tools: [] })
const renderRoles = async (client: Partial<AgentClient>, onClose = vi.fn()) => act(async () => root.render(createElement(RoleModelsPage, {
  providers, mainModel: 'conn:studio/base', client: client as AgentClient, cwd: '/repo', onClose,
})))
const key = (target: HTMLElement, name: string, composing = false) => {
  const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, isComposing: composing })
  act(() => { target.dispatchEvent(e) })
  return e
}
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  setFold(true)
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setFold(true)
  setLangPref('en')
  localStorage.clear()
})

describe('Fold model sheets', () => {
  it('finds a localized role, clears with Escape before dismissing and preserves the old layout outside Fold', async () => {
    const roles = vi.fn().mockResolvedValue({ roles: [role('explore'), role('challenger'), role('verifier')] })
    const close = vi.fn()
    await renderRoles({ roles }, close)
    const search = host.querySelector<HTMLInputElement>('.rm-filter input')!
    expect(document.activeElement).toBe(search)
    expect(host.querySelector('.rm-row')?.getAttribute('data-role')).toBe('challenger')
    expect(host.textContent).toContain('base · Studio')
    type(search, '质疑')
    expect(host.querySelectorAll('.rm-row')).toHaveLength(1)
    expect(host.querySelector('.rm-desc')?.textContent).toContain('反例')
    key(search, 'Escape')
    expect(search.value).toBe('')
    expect(close).not.toHaveBeenCalled()
    key(search, 'Escape')
    expect(close).toHaveBeenCalledOnce()
    act(() => setFold(false))
    expect(host.querySelector('.rm-filter')).toBeNull()
    expect(host.querySelector('.rm-main-card')).not.toBeNull()
    expect(host.querySelector('.rm-row')?.getAttribute('data-role')).toBe('explore')
  })

  it('offers retry on a failed load and does not report a partial reset as successful', async () => {
    const roles = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ roles: [role('analyst', 'conn:studio/deep'), role('verifier', 'inherit')] })
      .mockResolvedValueOnce({ roles: [role('analyst', 'conn:studio/deep'), role('verifier')] })
    const setRoleModel = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce({})
    await renderRoles({ roles, setRoleModel })
    const click = async (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click() })
    await click('.ag-error button')
    expect(host.querySelector('.ag-error')).toBeNull()
    await click('.ext-head .btn')
    expect(setRoleModel.mock.calls).toEqual([['analyst', null], ['verifier', null]])
    expect(host.querySelector('.ag-error')?.textContent).toContain('分析')
    expect(host.querySelector('.ext-note')).toBeNull()
    expect(host.querySelectorAll('.rm-row.pinned')).toHaveLength(1)
  })

  it('keeps management keyboard activation separate from selection, including during IME input', () => {
    const onPick = vi.fn()
    const items = modelPickerItems(providers, 'conn:studio|base')
    act(() => root.render(createElement(ModelPickerList, {
      id: 'menu', items, fold: true, recent: [], canGoBack: false, onBack: vi.fn(), onManage: vi.fn(), onClose: vi.fn(), onPick,
    })))
    const list = host.querySelector<HTMLElement>('.ym-list')!
    expect(host.querySelector('.ym-provider')?.textContent).toBe('Studio')
    expect(key(host.querySelector<HTMLElement>('.ym-manage')!, 'Enter').defaultPrevented).toBe(false)
    key(list, 'Enter', true)
    expect(onPick).not.toHaveBeenCalled()
    key(list, 'ArrowDown')
    key(list, 'Enter')
    expect(onPick).toHaveBeenCalledExactlyOnceWith(items[1])
  })

  it('does not allow an unavailable model to be selected from the default row or the keyboard', () => {
    const onPick = vi.fn()
    const items = modelPickerItems(providers, 'conn:studio|missing')
    act(() => root.render(createElement(ModelPickerList, {
      id: 'menu', items, fold: true, defaultId: 'conn:studio|missing', recent: [], canGoBack: false, onBack: vi.fn(), onManage: vi.fn(), onClose: vi.fn(), onPick,
    })))
    expect(host.querySelector('.ym-disabled')?.textContent).toContain('不可用')
    expect(host.querySelector('.ym-default')).toBeNull()
    const list = host.querySelector<HTMLElement>('.ym-list')!
    key(list, 'End')
    key(list, 'Enter')
    expect(onPick).toHaveBeenCalledExactlyOnceWith(items[1])
  })
})
