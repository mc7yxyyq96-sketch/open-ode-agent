// gated outbound asks show a draft card (Send / Edit / Cancel) instead of a generic safety Allow Bash prompt.
// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { APPROVAL_ARM_MS, approvalClock, type ToolItem } from '@ode/client'
import type { OutboundDraft } from '@ode/core'
import { REPLAY_WARNING } from '@ode/core/always-offer'
import { ApprovalBar } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= function () {}

const draft: OutboundDraft = {
  kind: 'push',
  target: 'origin main',
  body: 'git push origin main',
  tool: 'Bash',
  why: 'pushes code to a remote',
}
const tool = (rid: string, permission: Record<string, unknown>): ToolItem =>
  ({ kind: 'tool', id: 'call-' + rid, name: 'Bash', input: { command: 'git push origin main' }, status: 'awaiting', permission: { requestId: rid, ...permission } }) as unknown as ToolItem

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-06T16:00:00Z'))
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
  const buttons = () => [...box.querySelectorAll('button')].map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
  return { show, $, buttons, wait }
}

describe('approval draft card', () => {
  it('keeps the destination and displays an interrupted replay warning in Chinese', async () => {
    setLangPref('zh-CN')
    const m = await mount()
    await m.show(tool('replay', { reason: REPLAY_WARNING + ' dangerous command: pushes code to a remote', safety: true, draft }))
    expect(m.$('[role="alert"]')!.textContent).toContain('请先核对结果')
    expect(m.$('[data-testid="outbound-draft-to"]')!.textContent).toContain('origin main')
    expect(m.buttons().some((b) => b.includes('始终允许'))).toBe(false)
  })

  it('shows the draft card with Send / Edit / Cancel when draft fields are present', async () => {
    const onAnswer = vi.fn(() => new Promise(() => {}))
    const m = await mount(onAnswer)
    await m.show(tool('d1', { reason: 'dangerous command: pushes code to a remote', safety: true, draft }))
    expect(m.$('[data-testid="approval-draft"]')).not.toBeNull()
    expect(m.$('[data-testid="outbound-draft"]')).not.toBeNull()
    expect(m.$('[data-testid="outbound-draft-to"]')!.textContent).toMatch(/origin main/)
    expect(m.$('[data-testid="approval-safety"]')).toBeNull()
    expect(m.buttons().some((b) => b.includes('Send'))).toBe(true)
    expect(m.buttons().some((b) => b.includes('Edit in composer'))).toBe(true)
    expect(m.buttons().some((b) => b.includes('Cancel'))).toBe(true)
    expect(m.buttons().some((b) => b.includes('Allow once'))).toBe(false)
    await m.wait(APPROVAL_ARM_MS)
    await m.$('[data-testid="draft-send"]')!.click()
    expect(onAnswer).toHaveBeenCalled()
    expect((onAnswer.mock.calls[0] as unknown[])[0]).toBe('approve')
  })

  it('Edit denies with a revise message; zh dark strings render', async () => {
    setLangPref('zh-CN')
    const onAnswer = vi.fn(() => new Promise(() => {}))
    const m = await mount(onAnswer)
    await m.show(tool('d2', { reason: 'dangerous command: pushes code to a remote', safety: true, draft }))
    expect(m.$('.draft-tag')!.textContent).toBe('草稿')
    expect(m.$('.outbound-draft-title')!.textContent).toMatch(/推送/)
    await m.wait(APPROVAL_ARM_MS)
    await m.$('[data-testid="draft-edit"]')!.click()
    expect((onAnswer.mock.calls[0] as unknown[])[0]).toBe('deny')
    expect(String((onAnswer.mock.calls[0] as unknown[])[1])).toMatch(/edit this draft/i)
  })

  it('a plain safety ask without draft keeps the generic safety card', async () => {
    const m = await mount()
    await m.show(tool('d3', { reason: 'dangerous command: recursive force delete (rm -rf)', safety: true }))
    expect(m.$('[data-testid="approval-safety"]')).not.toBeNull()
    expect(m.$('[data-testid="approval-draft"]')).toBeNull()
  })
})

// keep the styles file path referenced so a rename fails loudly
it('draft styles are present', () => {
  const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/styles.css'), 'utf8')
  expect(css).toMatch(/\.outbound-draft\b/)
})
