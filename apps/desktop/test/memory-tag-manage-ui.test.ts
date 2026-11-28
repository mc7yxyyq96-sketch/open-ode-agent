// BL-173: Memory page — Manage tags (rename / merge / remove on every memory, with Undo) and the kept tag filter
// @vitest-environment jsdom
import type { MemoryEntry, MemoryResponse, MemoryTagChangeResponse } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { memoryTagFilterPref, setMemoryTagFilterPref, tagChangeNote, tagPlanText, tagRenamePlan } from '../src/renderer/src/lib/memory'
import { MemoryPage } from '../src/renderer/src/ui/Memory'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const m = (id: string, text: string, tags?: string[]): MemoryEntry => ({ id, text, scope: 'user', source: 'user', createdAt: '2026-10-30T10:00:00.000Z', ...(tags ? { tags } : {}) })
const items = () => [m('mem_a', 'Use pnpm', ['tooling']), m('mem_b', 'Vitest, fast tests', ['tests', 'tooling']), m('mem_c', 'Prices in cents', ['data'])]

describe('tag manage helpers (BL-173)', () => {
  it('plans a rename, a merge, and refuses bad names (en + zh)', () => {
    expect(tagRenamePlan(items(), 'tooling', ' Dev Tools ')).toEqual({ kind: 'rename', from: 'tooling', to: 'dev-tools', n: 2 })
    expect(tagRenamePlan(items(), 'tooling', '#tests')).toEqual({ kind: 'merge', from: 'tooling', to: 'tests', n: 2, into: 1, both: 1 })
    expect(tagRenamePlan(items(), 'tooling', 'tooling').kind).toBe('same')
    expect(tagRenamePlan(items(), 'tooling', '  ').kind).toBe('empty')
    expect(tagRenamePlan(items(), 'tooling', 'a,b').kind).toBe('error')
    expect(tagRenamePlan(items(), 'tooling', 'x'.repeat(33)).kind).toBe('error')
    expect(tagPlanText(tagRenamePlan(items(), 'tooling', 'dev'))).toBe('Renames #tooling to #dev on 2 memories.')
    expect(tagPlanText(tagRenamePlan(items(), 'tooling', 'tests'))).toBe('#tests is already on 1 memory: the two tags become one. 1 memory has both and keeps one.')
    expect(tagPlanText(tagRenamePlan(items(), 'data', 'tests'))).toBe('#tests is already on 1 memory: the two tags become one.')
    expect(tagChangeNote('remove', 'data', '', 1)).toBe('Removed #data from 1 memory.')
    expect(tagChangeNote('merge', 'tooling', 'tests', 2)).toBe('Merged #tooling into #tests on 2 memories.')
    _resetLocale({ pref: 'zh-CN' })
    expect(tagPlanText(tagRenamePlan(items(), 'tooling', 'dev'))).toBe('会把 2 条记忆上的 #tooling 改名为 #dev。')
    expect(tagChangeNote('rename', 'a', 'b', 3)).toBe('已把 3 条记忆上的 #a 改名为 #b。')
  })

  it('keeps the tag filter in storage', () => {
    expect(memoryTagFilterPref()).toBeUndefined()
    setMemoryTagFilterPref('tests')
    expect(memoryTagFilterPref()).toBe('tests')
    setMemoryTagFilterPref(undefined)
    expect(memoryTagFilterPref()).toBeUndefined()
    const broken = { getItem: () => { throw new Error('no') } }
    expect(memoryTagFilterPref(broken as any)).toBeUndefined()
  })
})

function fakeClient() {
  let list = items()
  const res = (): MemoryResponse => ({ enabled: true, autoLearn: true, memories: list.map((x) => ({ ...x })), candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  const change = (from: string, to: string): MemoryTagChangeResponse => {
    const before = list.filter((x) => x.tags?.includes(from)).map((x) => ({ id: x.id, tags: [...x.tags!] }))
    let merged = 0
    list = list.map((x) => {
      if (!x.tags?.includes(from)) return x
      const had = !!to && x.tags.includes(to)
      if (had) merged++
      const tags = had || !to ? x.tags.filter((y) => y !== from) : x.tags.map((y) => (y === from ? to : y))
      return { ...x, tags: tags.length ? tags : undefined }
    })
    return { changed: before.length, merged, to, before }
  }
  return {
    memory: vi.fn(async () => res()),
    renameMemoryTag: vi.fn(async (from: string, to: string) => change(from, to)),
    removeMemoryTag: vi.fn(async (tag: string) => change(tag, '')),
    restoreMemoryTags: vi.fn(async (before: MemoryTagChangeResponse['before']) => {
      list = list.map((x) => {
        const b = before.find((y) => y.id === x.id)
        return b ? { ...x, tags: b.tags } : x
      })
      return { restored: before.length }
    }),
  }
}

async function mount() {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const client = fakeClient()
  ;(window as any).agent = { saveFile: vi.fn() }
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
  const tagsOf = (id: string) => [...box.querySelectorAll(`.mem-item[data-id="${id}"] .mem-tag`)].map((x) => x.getAttribute('data-tag'))
  const unmount = () => act(async () => root.unmount())
  return { box, client, onClose, $, $$, click, type, key, tagsOf, unmount }
}

describe('Memory page — Manage tags (BL-173)', () => {
  it('renames a tag everywhere, then Undo puts it back', async () => {
    const u = await mount()
    await u.click(u.$('.mem-tagbar-manage'))
    expect(u.$('.mem-tagbar')).toBeNull()
    expect(u.$$('.mem-tagmgr-row').map((x) => x.dataset.tag)).toEqual(['tooling', 'data', 'tests'])
    await u.click(u.$('.mem-tagmgr-row[data-tag="tooling"] .mem-tagmgr-rename'))
    const input = u.$('.mem-tagmgr-row input') as HTMLInputElement
    expect(input.value).toBe('tooling')
    expect((u.$('.mem-tagmgr-save') as HTMLButtonElement).disabled).toBe(true)
    await u.type(input, 'Dev Tools')
    expect(u.$('.mem-tagmgr-plan')!.textContent).toContain('Renames #tooling to #dev-tools on 2 memories.')
    await u.key(input, 'Enter')
    expect(u.client.renameMemoryTag).toHaveBeenCalledWith('tooling', 'dev-tools')
    expect(u.tagsOf('mem_b')).toEqual(['tests', 'dev-tools'])
    expect(u.$('.mem-undo-note')!.textContent).toContain('Renamed #tooling to #dev-tools on 2 memories.')
    expect(u.$('.mem-tagmgr-row input')).toBeNull()
    await u.click(u.$('.mem-undo'))
    expect(u.client.restoreMemoryTags).toHaveBeenCalledTimes(1)
    expect(u.tagsOf('mem_b')).toEqual(['tests', 'tooling'])
    expect(u.box.textContent).toContain('Tags are back as they were.')
  })

  it('merges into a tag in use, with the merge wording on the button', async () => {
    const u = await mount()
    await u.click(u.$('.mem-tagbar-manage'))
    await u.click(u.$('.mem-tagmgr-row[data-tag="tooling"] .mem-tagmgr-rename'))
    await u.type(u.$('.mem-tagmgr-row input') as HTMLInputElement, 'tests')
    expect(u.$('.mem-tagmgr-plan.merge')).not.toBeNull()
    expect(u.$('.mem-tagmgr-save')!.textContent).toBe('Merge into #tests')
    await u.click(u.$('.mem-tagmgr-save'))
    expect(u.tagsOf('mem_a')).toEqual(['tests'])
    expect(u.tagsOf('mem_b')).toEqual(['tests'])
    expect(u.$$('.mem-tagmgr-row').map((x) => x.dataset.tag)).toEqual(['tests', 'data'])
    expect(u.$('.mem-undo-note')!.textContent).toContain('Merged #tooling into #tests on 2 memories.')
  })

  it('removes a tag after asking; Escape steps back (edit → manager → page)', async () => {
    const u = await mount()
    await u.click(u.$('.mem-tagbar-manage'))
    await u.click(u.$('.mem-tagmgr-row[data-tag="data"] .mem-tagmgr-remove'))
    expect(u.$('.mem-tagmgr-confirm')!.textContent).toContain('Remove #data from 1 memory? The memory itself stays.')
    await u.key(window as any, 'Escape')
    expect(u.$('.mem-tagmgr-confirm')).toBeNull()
    expect(u.$('.mem-tagmgr')).not.toBeNull()
    await u.click(u.$('.mem-tagmgr-row[data-tag="data"] .mem-tagmgr-remove'))
    await u.click(u.$('.mem-tagmgr-remove-yes'))
    expect(u.client.removeMemoryTag).toHaveBeenCalledWith('data')
    expect(u.tagsOf('mem_c')).toEqual([])
    expect(u.box.querySelector('.mem-item[data-id="mem_c"]')).not.toBeNull()
    await u.key(window as any, 'Escape')
    expect(u.$('.mem-tagmgr')).toBeNull()
    expect(u.onClose).not.toHaveBeenCalled()
    await u.key(window as any, 'Escape')
    expect(u.onClose).toHaveBeenCalled()
  })

  it('shows a server error in the manager and keeps the box open', async () => {
    const u = await mount()
    u.client.renameMemoryTag.mockRejectedValueOnce(new Error('No memory has the tag #tooling.'))
    await u.click(u.$('.mem-tagbar-manage'))
    await u.click(u.$('.mem-tagmgr-row[data-tag="tooling"] .mem-tagmgr-rename'))
    await u.type(u.$('.mem-tagmgr-row input') as HTMLInputElement, 'dev')
    await u.click(u.$('.mem-tagmgr-save'))
    expect(u.$('.mem-tagmgr .ag-error')!.textContent).toContain('No memory has the tag #tooling.')
  })

  it('keeps the tag filter for the next visit, follows a rename, and drops a tag nobody has', async () => {
    let u = await mount()
    await u.click(u.$('.mem-tagbar [data-tag="tooling"]'))
    expect(localStorage.getItem('agent.memory.tagFilter')).toBe('tooling')
    await u.unmount()
    document.body.innerHTML = ''
    u = await mount()
    expect(u.$$('.mem-item').map((x) => x.dataset.id).sort()).toEqual(['mem_a', 'mem_b'])
    expect(u.$('.mem-tagbar-kept')!.textContent).toBe('Filter kept from last time')
    await u.click(u.$('.mem-tagbar-manage'))
    await u.click(u.$('.mem-tagmgr-row[data-tag="tooling"] .mem-tagmgr-rename'))
    await u.type(u.$('.mem-tagmgr-row input') as HTMLInputElement, 'dev')
    await u.click(u.$('.mem-tagmgr-save'))
    expect(localStorage.getItem('agent.memory.tagFilter')).toBe('dev')
    await u.click(u.$('.mem-tagmgr-done'))
    expect(u.$('.mem-tagbar [data-tag="dev"]')!.classList.contains('on')).toBe(true)
    await u.unmount()
    document.body.innerHTML = ''
    localStorage.setItem('agent.memory.tagFilter', 'gone')
    u = await mount()
    expect(u.$$('.mem-item')).toHaveLength(3)
    expect(localStorage.getItem('agent.memory.tagFilter')).toBeNull()
  })
})
