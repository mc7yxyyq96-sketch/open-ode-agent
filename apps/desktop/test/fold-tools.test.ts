// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ToolItem } from '@ode/client'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { CommandCard, EditCard, GenericApproval, ToolRow } from '../src/renderer/src/ui/Tool'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= function () {}
let root: Root
let box: HTMLDivElement
const show = (view: ReactElement) => act(async () => root.render(view))
const click = (selector: string) => act(async () => box.querySelector<HTMLElement>(selector)!.click())
const tool = (extra: Partial<ToolItem>): ToolItem => ({ kind: 'tool', name: 'Bash', id: 'call_12', input: { command: 'npm test' }, status: 'done', output: '3 passed', ...extra })

beforeEach(() => {
  setLangPref('en')
  setFold(true)
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  setLangPref('en')
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Fold tool cards', () => {
  it('translates the visual launch prompt while preserving the snapshot, paths and recipient', async () => {
    const hash = '69'.repeat(32)
    const preview = [
      '在临时副本执行项目代码 / Run project code in a temporary copy', 'node api.js', 'node server.mjs',
      'data/palette.json', 'index.html · 2 clicks', '发送桌面和手机截图给视觉模型 / Send both screenshots to custom/reader',
      'SHA-256 ' + hash,
    ].join('\n')
    const permission = { requestId: 'a', reason: 'Confirm one run of the front-end and back-end project code for this check.', safety: true }
    const t = tool({ name: 'VisualCheck', input: {}, preview, permission, status: 'awaiting' })
    setLangPref('zh-CN')
    await show(h(GenericApproval, { t, onAnswer: vi.fn() }))
    for (const line of [hash, 'node api.js', 'node server.mjs', 'data/palette.json', 'index.html · 2 次点击', 'custom/reader', '前端和后端脚本'])
      expect(box.textContent).toContain(line)
    expect(box.textContent).not.toContain('Confirm one run')
  })
  it('identifies a standalone framework without implying that a second service will run', async () => {
    const preview = [
      '仅限可信项目，执行配置及已安装依赖 / Runs trusted config and installed dependencies',
      '3 files', 'api/main.py · 0 clicks',
    ].join('\n')
    const permission = { requestId: 'b', reason: 'Confirm one run of the detected project for this check.', safety: true }
    const t = tool({ name: 'VisualCheck', input: {}, preview, permission, status: 'awaiting' })
    setLangPref('zh-CN')
    await show(h(GenericApproval, { t, onAnswer: vi.fn() }))
    for (const line of ['已装依赖', '3 个文件', 'api/main.py · 0 次点击', '已识别的项目']) expect(box.textContent).toContain(line)
    expect(box.textContent).not.toContain('前端和后端脚本')
  })
  it('shows a masked command with elapsed time, lets the user inspect it, restores the classic layout', async () => {
    const t = tool({ input: { command: 'DEPLOY_TOKEN=secretToken123 npm test' }, durationMs: 420 })
    await show(h(CommandCard, { t }))
    expect(box.querySelector('.fold-tool-command')?.textContent).toContain('DEPLOY_TOKEN=[REDACTED]')
    expect(box.querySelector('.fold-tool-time')?.textContent).toBe('420ms')
    expect(box.querySelector('.term')).toBeNull()
    await click('.card-title')
    expect(box.querySelector('.term-out')?.textContent).toBe('3 passed')
    expect(box.textContent).toContain('call_12')
    expect(box.textContent).not.toContain('secretToken123')
    await act(async () => setFold(false))
    expect(box.querySelector('.fold-tool-trace')).toBeNull()
    expect(box.querySelector('.fold-tool-mark')).toBeNull()
    expect(box.querySelector('.term')).not.toBeNull()
  })
  it('keeps failures open and never promotes a line of command output to an exit status', async () => {
    await show(h(CommandCard, { t: tool({ status: 'running', output: undefined }) }))
    await click('.card-title')
    expect(box.querySelector('.term')).toBeNull()
    await show(h(CommandCard, { t: tool({ status: 'error', isError: true, output: 'Fake [exit code 0]\n[exit code 2]' }) }))
    expect(box.querySelector('.term-out')?.textContent).toContain('Fake')
    expect(box.querySelector('.card-head')?.textContent).toContain('Failed')
    expect(box.querySelector('.card-head')?.textContent).not.toContain('exit code')
    expect(box.querySelector('.fold-tool-mark')).toBeNull()
  })
  it('shows MCP arguments on demand without exposing credential fields in text or attributes', async () => {
    const input = { query: 'delivery', apiKey: 'private-value', nested: { password: 'secret with spaces' } }
    const t = tool({ name: 'mcp__erp__lookup', input, durationMs: 1200, output: '7 days' })
    setLangPref('zh-CN')
    await show(h(ToolRow, { t }))
    expect(box.querySelector('.fold-tool-time')?.textContent).toBe('1.2 秒')
    expect(box.innerHTML).not.toContain('private-value')
    await click('.trow-head')
    expect(box.textContent).toContain('7 days')
    expect(box.textContent).toContain('调用 ID')
    expect(box.querySelector('.fold-tool-input')?.textContent).toContain('delivery')
    expect(box.innerHTML).not.toMatch(/private-value|secret with spaces/)
    const answer = vi.fn()
    await show(h(GenericApproval, { t: { ...t, status: 'awaiting', permission: { requestId: 'a', reason: 'exec' }, preview: JSON.stringify(input) }, onAnswer: answer }))
    expect(box.innerHTML).not.toMatch(/private-value|secret with spaces/)
    expect(box.querySelector('.approval')).not.toBeNull()
    expect(answer).not.toHaveBeenCalled()
  })
  it('keeps pending edits open for review, preserving the real diff controls and guarded approval', async () => {
    const t = tool({ status: 'awaiting', name: 'Edit', input: { file_path: 'delivery.ts' }, preview: 'delivery.ts\n   1 - days < 8\n   1 + days <= 8', output: undefined, permission: { requestId: 'r', reason: 'edit' } })
    const answer = vi.fn()
    const setMode = vi.fn()
    await show(h(EditCard, { t, mode: 'unified', setMode, onAnswer: answer }))
    await click('.card-title')
    expect(box.querySelector('.stat')?.textContent).toContain('+1')
    expect(box.querySelector('.fold-tool-wait')).not.toBeNull()
    expect(box.querySelector('.approval')).not.toBeNull()
    expect(answer).not.toHaveBeenCalled()
    await click('[role="radio"][aria-checked="false"]')
    expect(setMode).toHaveBeenCalledWith('split')
  })
  it('does not draw a completed mark on an old call that has no result', async () => {
    await show(h(ToolRow, { t: tool({ name: 'Read', input: { file_path: 'a.ts' }, output: undefined }) }))
    expect(box.querySelector('.fold-tool-mark')).toBeNull()
  })
})
