// @vitest-environment jsdom
import type { AgentClient, ToolItem } from '@ode/client'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { WorkLibrary } from '../src/renderer/src/ui/WorkLibrary'
import { WorkPreviewButton } from '../src/renderer/src/ui/WorkPreview'
import { WorkTeamCard } from '../src/renderer/src/ui/WorkTeam'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const file = { path: '采购.xlsx', digest: 'd'.repeat(64), format: 'xlsx' as const, bytes: 200 }
const reference = 'call_result'
const previewWorkFile = vi.fn(), workLibrary = vi.fn(), onClose = vi.fn()
const names = ['简报', '件数']
const answer = (sheet = '简报', page = 1) => ({
  state: 'same', path: file.path, digest: file.digest, content: {
    kind: 'table', names, sheet, page, pages: 2, offset: page - 1, total: 3,
    rows: sheet === '简报' ? [['采购报价'], ['<img src="https://example.com">']] : [['型号', '件数'], ['顶板', '12']],
  },
})

let host: HTMLDivElement, root: Root, client: AgentClient
beforeEach(() => {
  vi.resetAllMocks()
  setLangPref('zh-CN')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = { previewWorkFile, workLibrary } as unknown as AgentClient
  previewWorkFile.mockImplementation(async (_sid, _ref, _path, _digest, { sheet, page }) => answer(sheet, page))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
  localStorage.clear()
  vi.useRealTimers()
})
const find = (part: string, i = 0) => document.querySelectorAll<HTMLButtonElement>('[data-testid=work-preview-' + part + ']')[i]
const click = async (part: string, i = 0) => { await act(async () => find(part, i).click()) }
const escape = () => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
const render = (sid = 'here') => act(() => root.render(createElement(WorkPreviewButton, { client, file, reference, sid })))

it('mounts only on a complete, public result with the same session and a capable server', async () => {
  const card = (previewSid?: string, extra = {}) => {
    const item: ToolItem = { id: reference, kind: 'tool', name: 'WorkTeam', input: {}, status: 'done', output: JSON.stringify({
      version: 1, sessionId: 'here', workId: reference, status: 'done', files: [file], tasks: [], ...extra,
    }) }
    act(() => root.render(createElement(WorkTeamCard, { item, items: [item], rows: [], onOpen: vi.fn(), client, previewSid })))
  }
  card()
  expect(find('open')).toBeUndefined()
  card('there')
  expect(find('open')).toBeUndefined()
  card('here', { privateWork: true })
  expect(find('open')).toBeUndefined()
  card('here', { mode: 'quick' })
  expect(find('open')).toBeUndefined()
  card('here', { mode: 'council' })
  expect(previewWorkFile).not.toHaveBeenCalled()
  await click('open')
  expect(previewWorkFile).toHaveBeenCalledWith('here', reference, file.path, file.digest, expect.objectContaining({ page: 1 }))
  expect(find('content').textContent).toContain('<img src=')
  expect(find('content').querySelector('img')).toBeNull()
})

it('revalidates on sheet changes and reopen, restoring scroll and page only within this chat', async () => {
  render()
  await click('open')
  await click('sheet', 1)
  expect(find('content').querySelector('thead')?.textContent).toBe('型号件数')
  await click('next')
  find('content').scrollTop = 120
  find('content').scrollLeft = 16
  await click('close')
  await click('open')
  expect(previewWorkFile).toHaveBeenCalledTimes(4)
  expect(previewWorkFile.mock.calls.at(-1)![4]).toMatchObject({ page: 2, sheet: '件数' })
  expect(find('content').scrollTop).toBe(120)
  expect(find('content').scrollLeft).toBe(16)
  render('elsewhere')
  expect(find('content')).toBeUndefined()
  await click('open')
  expect(find('content').scrollTop).toBe(0)
  expect(find('content').textContent).toContain('采购报价')
  await click('sheet', 1)
  escape()
  expect(find('content')).toBeUndefined()
})

it('erases the old sheet while verifying and refuses stale or misbound replies', async () => {
  render()
  await click('open')
  let finish!: (response: object) => void
  previewWorkFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await click('refresh')
  expect(find('content')).toBeUndefined()
  await act(async () => finish({ state: 'changed' }))
  expect(find('error').dataset.state).toBe('changed')
  expect(document.body.textContent).not.toContain('采购报价')
  previewWorkFile.mockResolvedValueOnce({ ...answer(), digest: 'b'.repeat(64) })
  await click('refresh')
  expect(find('error').dataset.state).toBe('error')
  expect(find('content')).toBeUndefined()
})

it('cancels a pending read when the session changes and never reopens automatically', async () => {
  render()
  let finish!: (response: object) => void
  previewWorkFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await click('open')
  const signal = previewWorkFile.mock.calls[0][4].signal
  render('other')
  expect(signal.aborted).toBe(true)
  await act(async () => finish(answer()))
  render()
  expect(find('content')).toBeUndefined()
  expect(previewWorkFile).toHaveBeenCalledTimes(1)
})

it('uses the project pin from the library and keeps Escape within the top dialog', async () => {
  vi.useFakeTimers()
  const pin = 'pin:past:' + 'a'.repeat(64)
  workLibrary.mockResolvedValue({ enabled: true, total: 1, items: [{
    id: pin, sessionId: 'past', workId: reference, files: [file], title: '采购', sources: [], updatedAt: '2026-01-01', summary: '报价',
  }] })
  await act(async () => root.render(createElement(WorkLibrary, { sid: 'current', client, cwd: '/project',
    canReuse: true, preview: true, onReuse: vi.fn(), onOpen: vi.fn(), onClose })))
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  await click('open')
  expect(previewWorkFile.mock.calls[0].slice(0, 4)).toEqual(['current', pin, file.path, file.digest])
  await click('sheet', 1)
  escape()
  expect(find('content')).toBeUndefined()
  expect(onClose).not.toHaveBeenCalled()
  escape()
  expect(onClose).toHaveBeenCalledTimes(1)
})
