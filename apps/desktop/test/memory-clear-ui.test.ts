// BL-175: Memory page — "Clear…": forget many memories at once (every / Everywhere / this project / shown now), keep pinned, backup, Undo
// @vitest-environment jsdom
import type { MemoryEntry, MemoryResponse } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { memoryClearChoices, memoryClearSummary, memoryClearTargets, memoryRestoreNote } from '../src/renderer/src/lib/memory'
import { MemoryPage } from '../src/renderer/src/ui/Memory'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear(), vi.useRealTimers()))

const CWD = '/w/shop'
const m = (id: string, text: string, o: Partial<MemoryEntry> = {}): MemoryEntry => ({ id, text, scope: 'user', source: 'user', createdAt: '2026-10-30T10:00:00.000Z', active: true, ...o })
const items = () => [
  m('mem_a', 'Reply in Chinese', { pinned: true, tags: ['style'] }),
  m('mem_b', 'Use pnpm', { tags: ['tooling'] }),
  m('mem_c', 'Vitest only', { tags: ['tooling'] }),
  m('mem_d', 'Prices in cents', { scope: 'project', project: CWD }),
  m('mem_e', 'Old repo rule', { scope: 'project', project: '/w/other', active: false }),
]

describe('clear helpers (BL-175)', () => {
  it('offers only choices that differ, and keeps pinned when asked (en + zh)', () => {
    const all = items()
    expect(memoryClearChoices(all, all, { cwd: CWD }).map((c) => [c.which, c.n])).toEqual([['all', 5], ['user', 3], ['project', 1]])
    expect(memoryClearChoices(all, all.slice(1, 3), { cwd: CWD, narrowed: true }).map((c) => [c.which, c.n])).toEqual([['shown', 2], ['all', 5], ['user', 3], ['project', 1]])
    expect(memoryClearChoices(all, all).map((c) => c.which)).toEqual(['all', 'user'])
    const user = all.filter((x) => x.scope === 'user')
    expect(memoryClearChoices(user, user, { cwd: CWD }).map((c) => c.which)).toEqual(['all'])
    expect(memoryClearChoices(all, all, { cwd: CWD })[2]!.label).toBe('Only this project · shop')

    const keep = memoryClearTargets(all, all, 'all', true)
    expect(keep.items.map((x) => x.id)).toEqual(['mem_b', 'mem_c', 'mem_d', 'mem_e'])
    expect(keep.pinned).toBe(1)
    expect(memoryClearTargets(all, all, 'all', false).items).toHaveLength(5)
    expect(memoryClearTargets(all, all, 'project', true).items.map((x) => x.id)).toEqual(['mem_d'])
    expect(memoryClearSummary(4, 1, true)).toBe('Forgets 4 memories. 1 pinned memory stays.')
    expect(memoryClearSummary(5, 1, false)).toBe('Forgets 5 memories. Pinned ones too (1).')
    expect(memoryClearSummary(0, 1, true)).toBe('Only 1 pinned memory is here, and it stays.')
    expect(memoryClearSummary(0, 0, true)).toBe('Nothing to forget here.')
    expect(memoryRestoreNote({ restored: 3, duplicates: 1, failed: [] })).toBe('4 memories are back.')
    expect(memoryRestoreNote({ restored: 1, duplicates: 0, failed: ['x: full'] })).toBe('Back again. 1 could not come back: x: full')
    _resetLocale({ pref: 'zh-CN' })
    expect(memoryClearSummary(4, 1, true)).toBe('将忘记 4 条记忆。1 条已置顶的记忆保留。')
    expect(memoryClearChoices(all, all, { cwd: CWD })[1]!.label).toBe('只清除“所有位置”的')
  })
})

function fakeClient() {
  let list = items()
  const res = (): MemoryResponse => ({ enabled: true, autoLearn: true, memories: list.map((x) => ({ ...x })), candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  return {
    memory: vi.fn(async () => res()),
    forgetMemories: vi.fn(async (ids: string[]) => {
      const forgotten = list.filter((x) => ids.includes(x.id))
      list = list.filter((x) => !ids.includes(x.id))
      return { removed: forgotten.length, forgotten }
    }),
    restoreMemories: vi.fn(async (ms: MemoryEntry[]) => {
      list = [...list, ...ms]
      return { restored: ms.length, duplicates: 0, failed: [] }
    }),
    restoreMemory: vi.fn(async (x: MemoryEntry) => ((list = [...list, x]), { memory: x, duplicate: false })),
    exportMemories: vi.fn(async () => ({ exportedAt: 'now', memories: list, candidates: [] })),
  }
}

async function mount() {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const client = fakeClient()
  const saveFile = vi.fn(async () => '/h/Downloads/memories.json')
  ;(window as any).agent = { saveFile }
  const onClose = vi.fn()
  const root = createRoot(box)
  await act(async () => root.render(createElement(MemoryPage, { client: client as any, cwd: CWD, onClose })))
  await act(async () => {})
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const $$ = (s: string) => [...box.querySelectorAll(s)] as HTMLElement[]
  const click = (el: HTMLElement | null) => act(async () => void el!.click())
  const key = (el: any, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  const ids = () => $$('.mem-item').map((x) => x.dataset.id).sort()
  return { box, client, saveFile, onClose, $, $$, click, key, ids, act }
}

describe('Memory page — Clear… (BL-175)', () => {
  it('forgets every memory but the pinned one, then Undo brings them all back in one request', async () => {
    const u = await mount()
    await u.click(u.$('.mem-clear-open'))
    expect(u.$$('.mem-clear-choice').map((x) => x.dataset.which)).toEqual(['all', 'user', 'project'])
    expect(u.$('.mem-clear-choice.on')!.dataset.which).toBe('all')
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 4 memories. 1 pinned memory stays.')
    expect(u.$$('.mem-clear-preview-text').map((x) => x.textContent)).toHaveLength(4)
    expect(u.$('.mem-clear-go')!.textContent).toContain('Forget 4 memories')
    await u.click(u.$('.mem-clear-go'))
    expect(u.client.forgetMemories).toHaveBeenCalledWith(['mem_b', 'mem_c', 'mem_d', 'mem_e'])
    expect(u.ids()).toEqual(['mem_a'])
    expect(u.$('.mem-clear')).toBeNull()
    expect(u.$('.mem-undo-note')!.textContent).toContain('Forgot 4 memories.')
    await u.click(u.$('.mem-undo'))
    expect(u.client.restoreMemories).toHaveBeenCalledTimes(1)
    expect(u.client.restoreMemory).not.toHaveBeenCalled()
    expect(u.ids()).toEqual(['mem_a', 'mem_b', 'mem_c', 'mem_d', 'mem_e'])
    expect(u.box.textContent).toContain('4 memories are back.')
  })

  it('can include pinned ones, pick only this project, and save a backup first', async () => {
    const u = await mount()
    await u.click(u.$('.mem-clear-open'))
    await u.click(u.$('.mem-clear-keep-pinned input'))
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 5 memories. Pinned ones too (1).')
    await u.click(u.$('.mem-clear-choice[data-which="project"]'))
    expect(u.$('.mem-clear-keep-pinned')).toBeNull()
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 1 memory.')
    await u.click(u.$('.mem-clear-backup'))
    expect(u.saveFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'json' }))
    expect(u.$('.mem-clear-backup-done')!.textContent).toContain('Backup saved')
    await u.click(u.$('.mem-clear-go'))
    expect(u.client.forgetMemories).toHaveBeenCalledWith(['mem_d'])
    expect(u.ids()).toEqual(['mem_a', 'mem_b', 'mem_c', 'mem_e'])
    // one memory: Undo uses the single restore
    await u.click(u.$('.mem-undo'))
    expect(u.client.restoreMemory).toHaveBeenCalledTimes(1)
    expect(u.box.textContent).toContain('Back again.')
  })

  it('offers the ones shown now when a tag narrows the list; Escape closes the panel first', async () => {
    const u = await mount()
    await u.click(u.$('.mem-tagbar [data-tag="tooling"]'))
    await u.click(u.$('.mem-clear-open'))
    expect(u.$('.mem-clear-choice.on')!.dataset.which).toBe('shown')
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 2 memories.')
    await u.key(window, 'Escape')
    expect(u.$('.mem-clear')).toBeNull()
    expect(u.onClose).not.toHaveBeenCalled()
    await u.click(u.$('.mem-clear-open'))
    await u.click(u.$('.mem-clear-go'))
    expect(u.client.forgetMemories).toHaveBeenCalledWith(['mem_b', 'mem_c'])
  })

  it('the project group’s “Forget all” opens the panel on this project, and errors stay in the panel', async () => {
    const u = await mount()
    await u.click(u.$('.mem-group-clear'))
    expect(u.$('.mem-clear-choice.on')!.dataset.which).toBe('project')
    u.client.forgetMemories.mockRejectedValueOnce(new Error('disk full'))
    await u.click(u.$('.mem-clear-go'))
    expect(u.$('.mem-clear .ag-error')!.textContent).toContain('disk full')
    expect(u.ids()).toHaveLength(5)
    await u.click(u.$('.mem-clear-cancel'))
    expect(u.$('.mem-clear')).toBeNull()
  })
})
