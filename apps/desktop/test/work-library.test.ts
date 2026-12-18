// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { WorkLibraryItem } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { WorkLibrary } from '../src/renderer/src/ui/WorkLibrary'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const item: WorkLibraryItem = {
  sessionId: 'past', workId: 'call_a', id: 'pin:past:' + 'a'.repeat(64), title: '年度报价', summary: '报价对比', updatedAt: '2026-12-11T12:00:00Z',
  files: [{ path: '报价.pdf', format: 'pdf', bytes: 4096, digest: 'a'.repeat(64) }],
  sources: [{ ref: 'private/../secret' }, { ref: 'https://example.com/input' }, { ref: 'javascript:alert(1)' }, { ref: '资料/成本.xlsx' }],
}
const previous: WorkLibraryItem = { ...item, workId: 'call_b', id: 'pin:past:' + 'b'.repeat(64), title: '市场调研', files: [] }
const page = { enabled: true, total: 2, items: [item, previous] }
const workLibrary = vi.fn(), checkWorkFile = vi.fn(), onReuse = vi.fn(), onOpen = vi.fn(), onClose = vi.fn(), editor = { open: vi.fn() }
const workLessons = vi.fn(), saveWorkLesson = vi.fn()
const client = { workLibrary, checkWorkFile, workLessons, saveWorkLesson } as unknown as AgentClient
let root: Root
let host: HTMLDivElement
const find = (name: string) => host.querySelector<HTMLButtonElement>('[data-testid=work-library-' + name + ']')
const tick = async (ms = 1) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
async function render(canReuse = true, lessons = false, lessonWork?: string) {
  await act(async () => root.render(createElement(WorkLibrary, { sid: 'current', client, cwd: '/my/demo', canReuse, lessons, lessonWork, onReuse, onClose, onOpen })))
  await tick()
}
function type(query: string) {
  const input = host.querySelector('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.stubGlobal('agent', { editor })
  workLibrary.mockResolvedValue(page)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setLangPref('en')
  localStorage.clear()
})

describe('correction lessons', () => {
  const candidate = { id: 'lesson-key', revision: 'v1', sessionId: 'current', workId: 'call_a', sourceTitle: '运费比较', title: '核算费用', text: '重读条款', status: 'candidate' }
  const button = (name: string) => host.querySelector<HTMLButtonElement>('[data-testid=work-lesson-' + name + ']')
  const content = () => host.querySelector<HTMLTextAreaElement>('[data-testid=work-lesson-text]')!
  beforeEach(() => { workLessons.mockResolvedValue({ enabled: true, items: [candidate] }) })

  it('requires explicit approval before sharing an edited note, uses fresh revisions and confirms deletion', async () => {
    await render(true, true)
    expect(workLessons).not.toHaveBeenCalled()
    await act(async () => find('lessons')!.click())
    expect(content().value).toBe(candidate.text)
    const active = { ...candidate, text: '核对税后总价', revision: 'v2', status: 'active' }
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(content(), ' ' + active.text + ' ')
      content().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(saveWorkLesson).not.toHaveBeenCalled()
    saveWorkLesson.mockResolvedValueOnce({ enabled: true, items: [active] })
      .mockResolvedValueOnce({ enabled: true, items: [{ ...active, revision: 'v3', status: 'retired' }] })
      .mockResolvedValueOnce({ enabled: true, items: [candidate] })
    await act(async () => button('save')!.click())
    expect(saveWorkLesson).toHaveBeenCalledWith('current', { action: 'save', id: active.id, revision: 'v1', title: active.title, text: active.text })
    expect(button('saved')?.textContent).toContain('已保存并启用')
    expect(button('save')!.disabled).toBe(true)
    await act(async () => button('retire')!.click())
    expect(saveWorkLesson).toHaveBeenLastCalledWith('current', { action: 'retire', id: active.id, revision: 'v2' })
    expect(content().value).toBe(active.text)
    act(() => button('delete')!.click())
    expect(saveWorkLesson).toHaveBeenCalledTimes(2)
    await act(async () => button('confirm-delete')!.click())
    expect(saveWorkLesson).toHaveBeenLastCalledWith('current', { action: 'delete', id: active.id, revision: 'v3' })
    expect(content().value).toBe(candidate.text)
    expect(button('delete')).toBeNull()
    expect(host.innerHTML).not.toContain(candidate.id)
  })

  it('opens the current session correction only and refuses to overwrite stale edits', async () => {
    workLessons.mockResolvedValue({ enabled: true, items: [{ ...candidate, id: 'other', sessionId: 'other', text: '无关记录' }, candidate] })
    await render(true, true, 'call_a')
    expect(workLibrary).not.toHaveBeenCalled()
    expect(content().value).toBe(candidate.text)
    expect(document.activeElement).toBe(find('lessons'))
    saveWorkLesson.mockRejectedValueOnce({ status: 409 })
    await act(async () => button('save')!.click())
    expect(button('save')!.disabled).toBe(true)
    expect(host.querySelector('[role=alert]')?.textContent).toContain('重新读取')
    workLessons.mockResolvedValue({ enabled: false, items: [candidate] })
    await act(async () => host.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
    expect(host.textContent).toContain('经验学习')
    expect(host.textContent).not.toContain(candidate.title)
    expect(button('save')).toBeNull()
  })

  it('allows editing the overlapping draft, keeping the original or replacing the exact reviewed versions', async () => {
    const older = { id: 'old', revision: 'existing-version', title: '旧规则', text: '基准含运费' }
    const warning = { status: 409, code: 'lesson_overlap', lessonConflicts: [older] }
    workLessons.mockResolvedValueOnce({ enabled: true, items: [candidate], lifetime: true })
    saveWorkLesson.mockRejectedValueOnce(warning).mockRejectedValueOnce(warning).mockRejectedValueOnce(warning)
    await render(true, true, 'call_a')
    const chooseDuration = () => act(() => {
      const select = host.querySelector<HTMLSelectElement>('[data-testid=work-lesson-lifetime]')!
      select.value = '7'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    chooseDuration()
    await act(async () => button('save')!.click())
    expect(button('overlap')?.textContent).toContain(older.text)
    expect(document.activeElement).toBe(button('keep'))
    act(() => button('edit')!.click())
    expect(button('lifetime')?.value).toBe('7')
    await act(async () => button('save')!.click())
    act(() => button('keep')!.click())
    expect(saveWorkLesson).toHaveBeenCalledTimes(2)
    expect(button('lifetime')?.value).toBe('0')
    chooseDuration()
    await act(async () => button('save')!.click())
    saveWorkLesson.mockResolvedValueOnce({ enabled: true, lifetime: true,
      items: [{ ...candidate, status: 'active', expiresAt: new Date(Date.now() + 10_000).toISOString(), revision: 'ok' }] })
    await act(async () => button('replace')!.click())
    expect(saveWorkLesson).toHaveBeenLastCalledWith('current', {
      action: 'save', title: candidate.title, text: candidate.text, revision: candidate.revision, id: candidate.id,
      days: 7, replace: [{ id: older.id, revision: older.revision }],
    })
    expect(button('deadline')).toBeTruthy()
    workLessons.mockResolvedValueOnce({ enabled: true, lifetime: true, items: [{ ...candidate, expiredAt: new Date().toISOString(), revision: 'expired' }] })
    await tick(10_080)
    expect(button('expired')).toBeTruthy()
    expect(button('retire')).toBeNull()
  })

  it('keeps the tab out of older servers', async () => {
    await render()
    expect(find('lessons')).toBeNull()
    expect(workLessons).not.toHaveBeenCalled()
  })
})

describe('project work library', () => {
  it('brings only the explicitly selected opaque result into the current draft and routes to the exact source call', async () => {
    await render()
    expect(document.activeElement).toBe(find('search'))
    expect(host.innerHTML).not.toMatch(/secret|javascript:|pin:past|\/my\//)
    expect(host.querySelector('a')?.href).toBe('https://example.com/input')
    expect(host.textContent).toContain('资料/成本.xlsx')
    expect(onReuse).not.toHaveBeenCalled()
    act(() => find('item')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    expect(host.querySelector('h3')?.textContent).toBe(previous.title)
    act(() => find('jump')!.click())
    expect(onOpen).toHaveBeenCalledWith('past', 'call_b')
    act(() => find('reuse')!.click())
    expect(onReuse).toHaveBeenCalledWith({ id: previous.id, title: previous.title })
    await render(false)
    expect(find('reuse')?.disabled).toBe(true)
    act(() => find('search')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('verifies only on demand and rechecks a changed file before reveal even if previously verified', async () => {
    await render()
    expect(checkWorkFile).not.toHaveBeenCalled()
    checkWorkFile.mockResolvedValueOnce({ state: 'same' }).mockResolvedValueOnce({ state: 'changed' })
    await act(async () => find('file-check')!.click())
    expect(checkWorkFile).toHaveBeenCalledWith('current', item.id, '报价.pdf')
    expect(host.textContent).toContain('内容一致')
    await act(async () => host.querySelector<HTMLButtonElement>('.wl-file button[aria-label]')!.click())
    expect(checkWorkFile).toHaveBeenCalledTimes(2)
    expect(editor.open).not.toHaveBeenCalled()
    expect(host.textContent).toContain('内容已变化')
  })

  it('recovers keyboard control when the focused row disappears', async () => {
    await render()
    find('search')!.blur()
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
    expect(host.querySelector('.wl-close')).toBe(document.activeElement)
    ;(document.activeElement as HTMLElement).blur()
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('abandons stale requests and keeps the new search result', async () => {
    await render()
    let resolve!: (value: unknown) => void
    workLibrary.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    type('若干 关键词')
    await tick(180)
    const [sid, request] = workLibrary.mock.calls[1]!
    expect(sid).toBe('current')
    expect(request.q).toBe('若干 关键词')
    type('报价')
    await tick(180)
    expect(request.signal.aborted).toBe(true)
    await act(async () => resolve({ enabled: false, items: [], total: 0 }))
    expect(host.querySelector('h3')?.textContent).toBe(item.title)
  })

  it('disables reuse and hides a disabled library regardless of prior selection', async () => {
    workLibrary.mockResolvedValue({ ...page, enabled: false })
    await render()
    expect(find('reuse')).toBeNull()
    expect(host.textContent).not.toContain('年度报价')
    expect(host.textContent).toContain('记忆与历史会话设置')
  })

  it('ignores an in-flight reveal after changing selection', async () => {
    await render()
    let resolve!: (value: unknown) => void
    checkWorkFile.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    await act(async () => host.querySelector<HTMLButtonElement>('.wl-file button[aria-label]')!.click())
    act(() => host.querySelectorAll<HTMLButtonElement>('[data-testid=work-library-item]')[1]!.click())
    await act(async () => resolve({ state: 'same' }))
    expect(editor.open).not.toHaveBeenCalled()
  })
})
