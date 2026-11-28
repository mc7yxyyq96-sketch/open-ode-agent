// BL-167: Memory page — tags you can click (filter) and edit, Export ▾ (JSON / Markdown), Forgot · Undo
// @vitest-environment jsdom
import type { MemoryEntry, MemoryResponse } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { addTagInput, applyTagFilter, filterMemories, memoryExportName, memoryTagCounts, normalizeTag, sameTags, tagSuggestions } from '../src/renderer/src/lib/memory'
import { MemoryPage } from '../src/renderer/src/ui/Memory'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = '')))

const m = (id: string, text: string, tags?: string[], o: Partial<MemoryEntry> = {}): MemoryEntry => ({ id, text, scope: 'user', source: 'user', createdAt: '2026-10-30T10:00:00.000Z', ...(tags ? { tags } : {}), ...o })
const items = () => [m('mem_a', 'Use pnpm', ['tooling']), m('mem_b', 'Vitest, fast tests', ['tests', 'tooling']), m('mem_c', 'Explain the plan first')]

describe('memory tag helpers (BL-167)', () => {
  it('normalises, counts, filters and suggests tags', () => {
    expect(normalizeTag('  #Release Notes ')).toBe('release-notes')
    expect(memoryTagCounts(items())).toEqual([{ tag: 'tooling', n: 2 }, { tag: 'tests', n: 1 }])
    expect(applyTagFilter(items(), 'tests').map((x) => x.id)).toEqual(['mem_b'])
    expect(applyTagFilter(items(), undefined)).toHaveLength(3)
    expect(filterMemories(items(), '#tests').map((x) => x.id)).toEqual(['mem_b'])
    expect(tagSuggestions(memoryTagCounts(items()), ['tooling'])).toEqual(['tests'])
    expect(tagSuggestions(memoryTagCounts(items()), [], 'te')).toEqual(['tests'])
    expect(sameTags(['a'], ['a'])).toBe(true)
    expect(sameTags(undefined, [])).toBe(true)
    expect(memoryExportName(new Date(2026, 9, 31), 'md')).toBe('agent-memory-2026-10-31.md')
  })

  it('adds typed tags with limits (en + zh)', () => {
    expect(addTagInput(['ci'], 'Docs, ci，#Release notes')).toEqual({ tags: ['ci', 'docs', 'release-notes'] })
    expect(addTagInput(['ci'], '  ')).toEqual({ tags: ['ci'] })
    expect(addTagInput([], 'x'.repeat(33)).error).toBe('A tag can be at most 32 characters.')
    expect(addTagInput(['1', '2', '3', '4', '5', '6', '7', '8'], 'nine').error).toBe('At most 8 tags per memory.')
    _resetLocale({ pref: 'zh-CN' })
    expect(addTagInput(['1', '2', '3', '4', '5', '6', '7', '8'], 'nine').error).toBe('每条记忆最多 8 个标签。')
  })
})

function fakeClient() {
  let list = items()
  const res = (): MemoryResponse => ({ enabled: true, autoLearn: true, memories: list.map((x) => ({ ...x })), candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  const c = {
    memory: vi.fn(async () => res()),
    updateMemory: vi.fn(async (id: string, b: { tags?: string[] }) => {
      list = list.map((x) => (x.id === id ? { ...x, ...(b.tags?.length ? { tags: b.tags } : { tags: undefined }) } : x))
      return { memory: list.find((x) => x.id === id)! }
    }),
    deleteMemory: vi.fn(async (id: string) => ((list = list.filter((x) => x.id !== id)), { ok: true })),
    restoreMemory: vi.fn(async (x: MemoryEntry) => ((list = [...list, x]), { memory: x, duplicate: false })),
    exportMemories: vi.fn(async () => ({ exportedAt: 'x', memories: list, candidates: [] })),
    exportMemoriesMarkdown: vi.fn(async () => ({ markdown: '# Ode Agent memories\n', count: list.length })),
  }
  return c
}

async function mount() {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const client = fakeClient()
  const saveFile = vi.fn(async (o: { name: string }) => '/home/me/' + o.name)
  ;(window as any).agent = { saveFile }
  const onClose = vi.fn()
  const root = createRoot(box)
  await act(async () => root.render(createElement(MemoryPage, { client: client as any, cwd: '', onClose })))
  await act(async () => {})
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const $$ = (s: string) => [...box.querySelectorAll(s)] as HTMLElement[]
  const click = (el: HTMLElement | null) => act(async () => void el!.click())
  const type = async (el: HTMLInputElement, v: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const key = (el: HTMLElement, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  const ids = () => $$('.mem-item').map((x) => x.dataset.id)
  return { box, client, saveFile, onClose, $, $$, click, type, key, ids, act }
}

describe('Memory page tags, export menu and undo (BL-167)', () => {
  it('filters by a tag from the tag bar or a row chip, and clears', async () => {
    const p = await mount()
    expect(p.$$('.mem-tagbar [data-tag]').map((b) => b.textContent)).toEqual(['tooling 2', 'tests 1'])
    await p.click(p.$('.mem-tagbar [data-tag="tests"]'))
    expect(p.ids()).toEqual(['mem_b'])
    await p.click(p.$('.mem-item .mem-tag[data-tag="tooling"]'))
    expect(p.ids().sort()).toEqual(['mem_a', 'mem_b'])
    expect(p.$('.mem-tagbar [data-tag="tooling"]')!.getAttribute('aria-pressed')).toBe('true')
    await p.click(p.$('.mem-tagbar-clear'))
    expect(p.ids()).toHaveLength(3)
  })

  it('edits tags inline: type + Enter, suggestion, remove with Backspace, Escape cancels without closing the page', async () => {
    const p = await mount()
    await p.click(p.$('.mem-item[data-id="mem_c"] .mem-tags-open'))
    const input = p.$('.mem-tag-edit input') as HTMLInputElement
    await p.type(input, 'Workflow')
    await p.key(input, 'Enter')
    expect(p.$$('.mem-tag-chip').map((x) => x.dataset.tag)).toEqual(['workflow'])
    expect(p.$$('.mem-tag-suggest button').map((x) => x.dataset.tag)).toEqual(['tooling', 'tests'])
    await p.click(p.$('.mem-tag-suggest button[data-tag="tests"]'))
    await p.type(input, 'x'.repeat(40))
    await p.click(p.$('.mem-tag-save'))
    expect(p.$('.mem-tag-edit [role="alert"]')!.textContent).toMatch(/at most 32/)
    await p.type(input, '')
    await p.key(input, 'Backspace')
    expect(p.$$('.mem-tag-chip').map((x) => x.dataset.tag)).toEqual(['workflow'])
    await p.click(p.$('.mem-tag-save'))
    expect(p.client.updateMemory).toHaveBeenCalledWith('mem_c', { tags: ['workflow'] })
    expect(p.$('.mem-tag-edit')).toBeNull()
    expect(p.$('.mem-item[data-id="mem_c"] .mem-tag')!.textContent).toBe('#workflow')
    expect(p.$('.ext-note')!.textContent).toMatch(/Tags saved/)
    // Escape closes only the editor
    await p.click(p.$('.mem-item[data-id="mem_a"] .mem-tags-open'))
    await p.key(p.$('.mem-tag-edit input')!, 'Escape')
    expect(p.$('.mem-tag-edit')).toBeNull()
    expect(p.onClose).not.toHaveBeenCalled()
    // removing every tag of a memory = Tags removed
    await p.click(p.$('.mem-item[data-id="mem_a"] .mem-tags-open'))
    await p.click(p.$('.mem-tag-chip button'))
    await p.click(p.$('.mem-tag-save'))
    expect(p.client.updateMemory).toHaveBeenLastCalledWith('mem_a', { tags: [] })
    expect(p.$('.ext-note')!.textContent).toMatch(/Tags removed/)
  })

  it('Export ▾ offers JSON and Markdown; Markdown saves an .md file', async () => {
    const p = await mount()
    await p.click(p.$('.mem-export'))
    expect(p.$('.mem-export')!.getAttribute('aria-expanded')).toBe('true')
    expect(p.$$('.mem-export-menu [role="menuitem"]').map((x) => x.querySelector('.mem-export-title')!.textContent)).toEqual(['JSON file', 'Markdown notes'])
    await p.key(p.$('.mem-export-menu')!, 'Escape')
    expect(p.$('.mem-export-menu')).toBeNull()
    expect(p.onClose).not.toHaveBeenCalled()
    await p.click(p.$('.mem-export'))
    await p.click(p.$('.mem-export-md'))
    expect(p.client.exportMemoriesMarkdown).toHaveBeenCalled()
    expect(p.saveFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'markdown', content: '# Ode Agent memories\n', name: expect.stringMatching(/^agent-memory-.*\.md$/) }))
    expect(p.$('.ext-note')!.textContent).toMatch(/Exported to \/home\/me\/agent-memory-.*\.md/)
    await p.click(p.$('.mem-export'))
    await p.click(p.$('.mem-export-json'))
    expect(p.saveFile).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'json' }))
  })

  it('Forget shows Undo, which puts the memory back as it was', async () => {
    const p = await mount()
    await p.click(p.$('.mem-item[data-id="mem_b"] .icon-btn.danger'))
    expect(p.ids()).not.toContain('mem_b')
    expect(p.$('.mem-undo-note')!.textContent).toMatch(/Forgot “Vitest, fast tests”/)
    await p.click(p.$('.mem-undo'))
    expect(p.client.restoreMemory).toHaveBeenCalledWith(expect.objectContaining({ id: 'mem_b', tags: ['tests', 'tooling'] }))
    expect(p.ids()).toContain('mem_b')
    expect(p.$('.mem-undo-note')).toBeNull()
    expect(p.$('.ext-note')!.textContent).toMatch(/Back again/)
  })
})
