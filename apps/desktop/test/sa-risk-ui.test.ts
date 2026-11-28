// SA-17: the risk-switch warning dialog, the panel, the persistent indicator and the desktop flow
// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { RISK_SWITCHES, saRiskTextVersion } from '@ode/core'
import type { RiskSwitchesResponse } from '@ode/server'
import { RiskConsentDialog } from '../src/renderer/src/ui/RiskConsentDialog'
import { RiskIndicator, RiskSwitchesHost, RiskSwitchesPanel } from '../src/renderer/src/ui/RiskSwitches'
import { ensureRiskSwitch, riskAckOk, riskIndicator, riskUi, type RiskSwitch } from '../src/renderer/src/lib/risk'
import { _resetLocale } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ langs: ['en-US'] }), riskUi.reset()))

const base = RISK_SWITCHES[0]!
const sw = (o: Partial<RiskSwitch> = {}): RiskSwitch => ({ id: base.id, level: base.level, scope: base.scope, safeDefault: base.safeDefault, text: base.text, textVersion: saRiskTextVersion(base), on: false, needsReconfirm: false, ...o })
const list = (o: Partial<RiskSwitch> = {}): RiskSwitchesResponse => ({ switches: [sw(o)], on: o.on ? 1 : 0 })

async function mount(el: any) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(el))
  return { box, act, unmount: () => (root.unmount(), box.remove()) }
}
const type = (el: HTMLInputElement, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('risk-switch UI (SA-17)', () => {
  it('a high switch needs the box ticked and its exact name typed', () => {
    expect(riskAckOk({ id: 'full-access', level: 'high' }, false, 'full-access')).toBe(false)
    expect(riskAckOk({ id: 'full-access', level: 'high' }, true, 'full access')).toBe(false)
    expect(riskAckOk({ id: 'full-access', level: 'high' }, true, ' full-access ')).toBe(true)
    expect(riskAckOk({ id: 'x', level: 'medium' }, true, '')).toBe(true)
  })

  it('the dialog shows the concrete risks, the safer way and how to turn it off (zh); confirm stays disabled until acknowledged; Esc cancels', async () => {
    _resetLocale({ langs: ['zh-CN'] })
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    const { box, act, unmount } = await mount(createElement(RiskConsentDialog, { sw: sw(), onConfirm, onClose }))
    try {
      const txt = box.textContent!
      expect(txt).toContain('开启风险开关「完整权限」')
      expect(txt).toContain('可能发生什么')
      expect(txt).toContain('撤不回来')
      expect(txt).toContain('更安全的做法')
      expect(txt).toContain('标题栏的标记或命令面板')
      const ok = box.querySelector('[data-testid=risk-consent-confirm]') as HTMLButtonElement
      expect(ok.disabled).toBe(true)
      await act(async () => (box.querySelector('[data-testid=risk-consent-check]') as HTMLInputElement).click())
      expect(ok.disabled).toBe(true)
      await act(async () => type(box.querySelector('[data-testid=risk-consent-type]') as HTMLInputElement, 'full-acces'))
      expect(ok.disabled).toBe(true)
      await act(async () => type(box.querySelector('[data-testid=risk-consent-type]') as HTMLInputElement, 'full-access'))
      expect(ok.disabled).toBe(false)
      // Enter never confirms
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })))
      expect(onConfirm).not.toHaveBeenCalled()
      await act(async () => ok.click())
      expect(onConfirm).toHaveBeenCalledWith('full-access')
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
      expect(onClose).toHaveBeenCalledOnce()
    } finally {
      unmount()
    }
  })

  it('the indicator is red with the count while on, asks for the one-time confirm while paused, and is gone when off', async () => {
    _resetLocale({ langs: ['zh-CN'] })
    expect(riskIndicator(list({ on: true })).on.length).toBe(1)
    let m = await mount(createElement(RiskIndicator, { ...riskIndicator(list({ on: true })), onOpen: () => {} }))
    expect(m.box.querySelector('.risk-indicator.on')!.textContent).toContain('风险开关 1')
    m.unmount()
    m = await mount(createElement(RiskIndicator, { ...riskIndicator(list({ needsReconfirm: true, waiting: 2 })), onOpen: () => {} }))
    expect(m.box.querySelector('.risk-indicator.wait')!.textContent).toContain('完整权限已暂停')
    m.unmount()
    m = await mount(createElement(RiskIndicator, { ...riskIndicator(list()), onOpen: () => {} }))
    expect(m.box.querySelector('.risk-indicator')).toBeNull()
    m.unmount()
  })

  it('the panel shows when and where it was turned on, and turns off with one press', async () => {
    _resetLocale({ langs: ['zh-CN'] })
    const onOff = vi.fn()
    const { box, unmount } = await mount(createElement(RiskSwitchesPanel, { switches: [sw({ on: true, consentedAt: '2026-11-09T10:00:00Z', consentedVia: 'cli' })], onOn: () => {}, onOff, onClose: () => {} }))
    try {
      expect(box.textContent).toMatch(/自 .+ 起开启，在终端上确认/)
      expect(box.textContent).toContain('对话、机器人和渠道消息都开不了')
      ;(box.querySelector('[data-testid=risk-off-full-access]') as HTMLButtonElement).click()
      expect(onOff).toHaveBeenCalledWith('full-access')
    } finally {
      unmount()
    }
  })

  it('picking Full access: on → no dialog; off → the dialog, and only a confirmed enable lets it through', async () => {
    const client = { riskSwitches: vi.fn(async () => list()), enableRiskSwitch: vi.fn(async () => list({ on: true })), disableRiskSwitch: vi.fn(async () => list()) }
    const { box, act, unmount } = await mount(createElement(RiskSwitchesHost, { client: client as any }))
    try {
      let result: boolean | undefined
      await act(async () => void ensureRiskSwitch(client as any, 'full-access').then((r) => (result = r)))
      expect(box.querySelector('[data-testid=risk-consent-dialog]')).toBeTruthy()
      await act(async () => (box.querySelector('[data-testid=risk-consent-cancel]') as HTMLButtonElement).click())
      expect(result).toBe(false)
      expect(client.enableRiskSwitch).not.toHaveBeenCalled()

      await act(async () => void ensureRiskSwitch(client as any, 'full-access').then((r) => (result = r)))
      await act(async () => (box.querySelector('[data-testid=risk-consent-check]') as HTMLInputElement).click())
      await act(async () => type(box.querySelector('[data-testid=risk-consent-type]') as HTMLInputElement, 'full-access'))
      await act(async () => (box.querySelector('[data-testid=risk-consent-confirm]') as HTMLButtonElement).click())
      expect(result).toBe(true)
      expect(client.enableRiskSwitch).toHaveBeenCalledWith('full-access', { via: 'desktop', textVersion: saRiskTextVersion(base), ack: 'full-access' })
      expect(box.querySelector('[data-testid=risk-indicator]')).toBeTruthy()

      client.riskSwitches.mockImplementation(async () => list({ on: true }))
      await act(async () => void ensureRiskSwitch(client as any, 'full-access').then((r) => (result = r)))
      expect(result).toBe(true)
      expect(box.querySelector('[data-testid=risk-consent-dialog]')).toBeNull()
    } finally {
      unmount()
    }
  })

  it('drops z-index in .risk-indicator.in-bar and moves the indicator into .mbw-bar when Pixel Bot opens, returning to .topbar when closed', async () => {
    const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/styles.css'), 'utf8')
    const inBarMatch = css.match(/\.risk-indicator\.in-bar\s*\{[^}]*\}/)
    expect(inBarMatch?.[0]).toContain('z-index: auto;')

    const topbar = document.createElement('header')
    topbar.className = 'topbar'
    const crumbs = document.createElement('div')
    crumbs.className = 'crumbs'
    topbar.appendChild(crumbs)
    document.body.appendChild(topbar)

    const client = { riskSwitches: vi.fn(async () => list({ on: true })), enableRiskSwitch: vi.fn(), disableRiskSwitch: vi.fn() }
    const { act, unmount } = await mount(createElement(RiskSwitchesHost, { client: client as any }))
    try {
      await act(async () => {
        await Promise.resolve()
      })
      const topSlot = topbar.querySelector('.risk-slot')
      expect(topSlot).toBeTruthy()
      expect(topSlot?.previousElementSibling).toBe(crumbs)
      expect(topSlot?.querySelector('[data-testid=risk-indicator]')?.classList.contains('in-bar')).toBe(true)

      const mbwBar = document.createElement('header')
      mbwBar.className = 'mbw-bar'
      const badge = document.createElement('span')
      badge.className = 'mbw-badge'
      const actions = document.createElement('div')
      actions.className = 'mbw-actions'
      mbwBar.append(badge, actions)

      await act(async () => {
        document.body.appendChild(mbwBar)
        await Promise.resolve()
      })
      const mbwSlot = mbwBar.querySelector('.risk-slot')
      expect(mbwSlot).toBeTruthy()
      expect(mbwSlot?.previousElementSibling).toBe(badge)
      expect(topbar.querySelector('.risk-slot')).toBeNull()

      await act(async () => {
        mbwBar.remove()
        await Promise.resolve()
      })
      expect(topbar.querySelector('.risk-slot')?.previousElementSibling).toBe(crumbs)
    } finally {
      unmount()
      topbar.remove()
    }
  })
})
