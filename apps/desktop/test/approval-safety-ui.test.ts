// a built-in safety check (sudo, rm -rf, secret files, writes outside the project) reads as one in the
// approval bar: a warning chip with the reason in the UI language, "Allow once" only, and Ctrl+Enter approves just once.
// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { APPROVAL_ARM_MS, approvalClock, type ToolItem } from '@ode/client'
import { REPLAY_WARNING } from '@ode/core/always-offer'
import { ApprovalBar } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= function () {}

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, p), 'utf8')
const tool = (rid: string, command: string, permission: Record<string, unknown>): ToolItem =>
  ({ kind: 'tool', id: 'call-' + rid, name: 'Bash', input: { command }, status: 'awaiting', permission: { requestId: rid, ...permission } }) as unknown as ToolItem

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
  const buttons = () => [...box.querySelectorAll('button')].map((b) => b.textContent ?? '')
  const key = (k: string, o: KeyboardEventInit = {}) => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })))
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
  return { show, $, buttons, key, wait }
}

describe('safety-check approvals', () => {
  it('keeps the earlier safety reason alongside an interrupted replay warning', async () => {
    setLangPref('zh-CN')
    const m = await mount()
    await m.show(tool('replay', 'sudo test', { reason: REPLAY_WARNING + ' dangerous command: uses sudo', safety: true }))
    expect(m.$('.approval-safety-reason')!.textContent).toMatch(/请先核对结果.*使用 sudo/)
    expect(m.buttons().some((b) => b.includes('始终允许'))).toBe(false)
  })
  it('shows the warning chip and no "Always allow"; Ctrl+Enter approves once', async () => {
    const onAnswer = vi.fn(() => new Promise(() => {}))
    const m = await mount(onAnswer)
    await m.show(tool('r1', 'rm -rf build', { reason: 'dangerous command: recursive force delete (rm -rf)', safety: true }))
    expect(m.$('.approval')!.classList.contains('safety')).toBe(true)
    expect(m.$('[data-testid="approval-safety"]')).not.toBeNull()
    expect(m.$('.safety-tag')!.textContent).toBe('Safety check')
    expect(m.$('.approval-safety-reason')!.textContent).toBe('dangerous command: recursive force delete (rm -rf)')
    expect(m.$('.approval-safety-why')!.textContent).toMatch(/there is no “always”/)
    expect(m.buttons().some((b) => b.includes('Always allow'))).toBe(false)
    expect(m.buttons().some((b) => b.includes('Allow once'))).toBe(true)
    await m.wait(APPROVAL_ARM_MS)
    await m.key('Enter', { ctrlKey: true })
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect((onAnswer.mock.calls[0] as unknown[])[0]).toBe('approve')
  })
  it('recognises a safety reason even without the flag (older server), and reads in Chinese', async () => {
    setLangPref('zh-CN')
    const m = await mount()
    await m.show(tool('r2', 'sudo apt-get install -y jq', { reason: 'dangerous command: uses sudo' }))
    expect(m.$('.safety-tag')!.textContent).toBe('安全检查')
    expect(m.$('.approval-safety-reason')!.textContent).toBe('危险命令：使用 sudo')
    expect(m.buttons().some((b) => b.includes('始终允许'))).toBe(false)
  })
  it('a plain command keeps "Always allow" and its translated reason', async () => {
    setLangPref('zh-CN')
    const onAnswer = vi.fn(() => new Promise(() => {}))
    const m = await mount(onAnswer)
    await m.show(tool('r3', 'npm test', { reason: 'commands require approval', suggestedRule: 'Bash(npm test*)' }))
    expect(m.$('[data-testid="approval-safety"]')).toBeNull()
    expect(m.$('.approval-why')!.textContent).toBe('命令需要批准')
    expect(m.buttons().some((b) => b.includes('始终允许'))).toBe(true)
    await m.wait(APPROVAL_ARM_MS)
    await m.key('Enter', { ctrlKey: true })
    expect((onAnswer.mock.calls[0] as unknown[])[0]).toBe('approve_always')
  })
  it('hides Always allow when no reusable rule is offered; Ctrl+Enter approves once', async () => {
    const onAnswer = vi.fn(() => new Promise(() => {}))
    const m = await mount(onAnswer)
    await m.show(tool('r4', 'git status && npm test', { reason: 'commands require approval' }))
    expect(m.$('[data-testid="approval-safety"]')).toBeNull()
    expect(m.buttons().some((b) => b.includes('Always allow'))).toBe(false)
    expect(m.buttons().some((b) => b.includes('Allow once'))).toBe(true)
    await m.wait(APPROVAL_ARM_MS)
    await m.key('Enter', { ctrlKey: true })
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect((onAnswer.mock.calls[0] as unknown[])[0]).toBe('approve')
  })
  it('styles the chip with the warning colour in both themes and keeps the reason wrapping', () => {
    const css = read('../src/renderer/src/styles.css')
    expect(css).toMatch(/\.safety-tag\s*\{[^}]*color:\s*var\(--warn\)/)
    expect(css).toMatch(/\.approval-safety-why\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(css).toMatch(/\.approval-safety-reason\s*\{[^}]*overflow-wrap:\s*anywhere/)
  })
})
