// @vitest-environment jsdom
import { RISK_SWITCHES, saRiskTextVersion } from '@ode/core'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RiskSwitch } from '../src/renderer/src/lib/risk'
import { RiskSwitchesPanel } from '../src/renderer/src/ui/RiskSwitches'
import { RiskConsentDialog } from '../src/renderer/src/ui/RiskConsentDialog'
import { FeedbackDialog } from '../src/renderer/src/ui/Onboarding'
import { LicensesDialog } from '../src/renderer/src/ui/Licenses'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const base = RISK_SWITCHES[0]!
const sw: RiskSwitch = { ...base, textVersion: saRiskTextVersion(base), on: false, needsReconfirm: false }
let host: HTMLDivElement
let root: Root
const key = (name: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  act(() => { document.activeElement!.dispatchEvent(e) })
  return e
}
const byId = <T extends HTMLElement = HTMLButtonElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)!
const type = (input: HTMLTextAreaElement | HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const behind = vi.fn()

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.addEventListener('keydown', behind)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.documentElement.removeAttribute('data-app-locked')
  window.removeEventListener('keydown', behind)
  behind.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Fold system sheets', () => {
  it('isolates the risk panel from palette and chat shortcuts without changing a switch', () => {
    const onClose = vi.fn(), write = vi.fn()
    act(() => root.render(createElement(RiskSwitchesPanel, { switches: [sw], onClose, onOn: write, onOff: write })))
    const close = host.querySelector('.rk-close')
    expect(document.activeElement).toBe(close)
    expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(byId('risk-on-' + sw.id))
    key('Tab')
    expect(document.activeElement).toBe(close)
    expect(key('k', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect(key('K', { metaKey: true }).defaultPrevented).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(key('Escape').defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledOnce()
    expect(behind).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
  it('starts a short consent sheet at the warning and never treats Enter as acknowledgement', () => {
    const onClose = vi.fn(), onConfirm = vi.fn()
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(700)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(380)
    act(() => root.render(createElement(RiskConsentDialog, { sw, onClose, onConfirm })))
    expect(document.activeElement).toBe(host.querySelector('.risk-dialog'))
    expect(document.activeElement?.scrollTop).toBe(0)
    expect(key('k', { ctrlKey: true }).defaultPrevented).toBe(true)
    key('Escape', { isComposing: true })
    document.documentElement.setAttribute('data-app-locked', '')
    key('Escape')
    document.documentElement.removeAttribute('data-app-locked')
    expect(onClose).not.toHaveBeenCalled()
    const confirm = byId('risk-consent-confirm')
    expect(confirm.disabled).toBe(true)
    act(() => byId<HTMLInputElement>('risk-consent-check').click())
    expect(confirm.disabled).toBe(true)
    type(byId<HTMLInputElement>('risk-consent-type'), sw.id)
    expect(confirm.disabled).toBe(false)
    confirm.focus()
    expect(key('Enter').defaultPrevented).toBe(true)
    key('Escape')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()
  })
  it('clears the package search, refocuses it and wraps Tab within the notices dialog', () => {
    const state = {
      available: true as const, version: '1.0.0', generatedAt: '', file: 'notices.txt', count: 1,
      licenses: { MIT: 1 }, packages: [{ name: 'sample', version: '1.2.3', license: 'MIT' }],
    }
    act(() => root.render(createElement(LicensesDialog, { state, onClose: vi.fn() })))
    const input = byId<HTMLInputElement>('tp-search')
    type(input, 'absent')
    expect(host.querySelector('[role=status]')).toBeTruthy()
    act(() => host.querySelector<HTMLButtonElement>('.tp-search button')!.click())
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('')
    expect(byId('tp-row').textContent).toContain('sample')
    host.querySelector<HTMLButtonElement>('.tp-foot button')!.focus()
    expect(key('Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(host.querySelector('.onb-head button'))
    key('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(host.querySelector('.tp-foot button'))
  })
  it('does not save feedback during IME composition or save again while a local write is pending', async () => {
    let fail!: () => void
    const feedback = vi.fn().mockImplementation(() => new Promise<never>((_, reject) => { fail = () => reject(new Error('disk')) }))
    vi.stubGlobal('agent', { diagnostics: { feedback } })
    act(() => root.render(createElement(FeedbackDialog, { onClose: vi.fn() })))
    const input = host.querySelector('textarea')!
    type(input, '反馈')
    key('Enter', { ctrlKey: true, isComposing: true })
    expect(feedback).not.toHaveBeenCalled()
    key('Enter', { ctrlKey: true })
    key('Enter', { metaKey: true })
    expect(feedback).toHaveBeenCalledOnce()
    expect(byId('feedback-save').disabled).toBe(true)
    await act(async () => fail())
    expect(host.querySelector('[role=alert]')).toBeTruthy()
    expect(input.value).toBe('反馈')
    expect(byId('feedback-save').disabled).toBe(false)
  })
})
