// BL-220: a quick second Enter / click no longer approves the NEXT approval. Fresh cards ignore presses for a moment,
// an answered card locks until the server confirms, and "already answered" from the server is not an error.
// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { APPROVAL_ARM_MS, approvalClock, type ToolItem } from '@ode/client'
import { ApprovalBar } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= function () {}

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, p), 'utf8')
const tool = (rid: string, command: string): ToolItem => ({ kind: 'tool', id: 'call-' + rid, name: 'Bash', input: { command }, status: 'awaiting', permission: { requestId: rid, suggestedRule: 'Bash(rm*)' } }) as unknown as ToolItem

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-01T18:00:00Z'))
  approvalClock.reset()
})
afterEach(() => {
  vi.useRealTimers()
  setLangPref('en')
  document.body.innerHTML = ''
})

async function mount(onAnswer: (d: string, m?: string) => unknown = vi.fn()) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const show = (t: ToolItem) => act(async () => root.render(createElement(ApprovalBar, { key: t.permission!.requestId, t, onAnswer: onAnswer as any })))
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const btn = (label: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as HTMLButtonElement
  const click = (label: string) => act(async () => btn(label).click())
  const key = (k: string, o: KeyboardEventInit = {}) => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })))
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
  return { show, $, btn, click, key, wait, act }
}

describe('BL-220 approval double press', () => {
  it('a fresh card ignores presses for a moment, says so, then answers once and locks', async () => {
    const onAnswer = vi.fn(() => new Promise(() => {}))
    const m = await mount(onAnswer)
    await m.show(tool('r1', 'mkdir -p logs'))
    expect(m.$('.approval')!.classList.contains('arming')).toBe(true)
    expect(m.$('.approval-arm')).not.toBeNull()
    await m.click('Allow once')
    expect(onAnswer).not.toHaveBeenCalled()
    expect(m.$('[data-testid="approval-held"]')?.textContent).toMatch(/Held back a quick second press/)
    await m.wait(APPROVAL_ARM_MS)
    expect(m.$('.approval')!.classList.contains('arming')).toBe(false)
    await m.click('Allow once')
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(onAnswer).toHaveBeenLastCalledWith('approve', undefined)
    // locked while it is on its way: no second POST for the same request
    expect(m.$('.approval')!.classList.contains('sent')).toBe(true)
    expect(m.btn('Allowing…').disabled).toBe(true)
    expect(m.btn('Deny').disabled).toBe(true)
    await m.key('Enter')
    await m.key('Enter', { ctrlKey: true })
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(m.$('[data-testid="approval-held"]')).toBeNull()
  })

  it('Enter twice: the second press does not approve the next card', async () => {
    const onAnswer = vi.fn(async () => true)
    const m = await mount(onAnswer)
    await m.show(tool('r1', 'mkdir -p logs'))
    await m.wait(2000) // read it
    await m.key('Enter')
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await m.wait(120) // the server answers and the next approval takes the spot
    await m.show(tool('r2', 'rm -rf build'))
    await m.wait(130)
    await m.key('Enter') // 250 ms after the first press
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(m.$('[data-testid="approval-held"]')).not.toBeNull()
    expect(m.btn('Allow once').disabled).toBe(false)
    // reading it and pressing again works
    await m.wait(APPROVAL_ARM_MS)
    await m.key('Enter', { ctrlKey: true })
    expect(onAnswer).toHaveBeenCalledTimes(2)
    expect(onAnswer).toHaveBeenLastCalledWith('approve_always', undefined)
  })

  it('denying is never held back (it is the safe answer)', async () => {
    const onAnswer = vi.fn(async () => true)
    const m = await mount(onAnswer)
    await m.show(tool('r3', 'rm -rf build'))
    await m.key('Escape')
    const form = m.$('form.approval-row') as HTMLFormElement
    expect(form).not.toBeNull()
    await m.act(async () => form.requestSubmit())
    expect(onAnswer).toHaveBeenCalledWith('deny', undefined)
    expect(m.btn('Denying…').disabled).toBe(true)
  })

  it('a send that failed unlocks the buttons so it can be tried again', async () => {
    const onAnswer = vi.fn(async () => false)
    const m = await mount(onAnswer)
    await m.show(tool('r4', 'npm test'))
    await m.wait(APPROVAL_ARM_MS)
    await m.click('Allow once')
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await m.wait(0)
    expect(m.btn('Allow once').disabled).toBe(false)
    await m.wait(APPROVAL_ARM_MS)
    await m.click('Allow once')
    expect(onAnswer).toHaveBeenCalledTimes(2)
  })

  it('shows the sending state in Chinese', async () => {
    setLangPref('zh-CN')
    const m = await mount(vi.fn(() => new Promise(() => {})))
    await m.show(tool('r5', 'ls'))
    await m.click('允许一次')
    expect(m.$('[data-testid="approval-held"]')?.textContent).toBe('已拦下连按的第二下 — 先看清这一条')
    await m.wait(APPROVAL_ARM_MS)
    await m.click('允许一次')
    expect(m.btn('正在允许…')).toBeDefined()
    for (const k of ['Allowing…', 'Denying…', 'Held back a quick second press — read this one first']) expect(zhCN[k]).toBeTruthy()
  })

  it('the app treats "already answered" as done, and the styles respect reduced motion', () => {
    const app = read('../src/renderer/src/App.tsx')
    expect(app.match(/isAlreadyAnswered\(e\)/g)?.length).toBe(2)
    const css = read('../src/renderer/src/styles.css')
    expect(css).toMatch(/\.approval\.arming/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.approval-arm/)
  })
})
