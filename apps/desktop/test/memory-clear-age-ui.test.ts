// BL-177: Memory page — Clear… by age ("not used or changed for 90+ days") and "only never used"
// @vitest-environment jsdom
import type { MemoryEntry, MemoryResponse } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { memoryClearAgeCounts, memoryClearAgeLabel, memoryClearSummary, memoryClearTargets, memoryIdleLabel, memoryLastTouched, MEMORY_CLEAR_AGES } from '../src/renderer/src/lib/memory'
import { MemoryPage } from '../src/renderer/src/ui/Memory'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear(), vi.useRealTimers()))

const CWD = '/w/shop'
const NOW = Date.parse('2026-10-31T12:00:00.000Z')
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const m = (id: string, text: string, o: Partial<MemoryEntry> = {}): MemoryEntry => ({ id, text, scope: 'user', source: 'user', createdAt: ago(1), active: true, ...o })
const items = () => [
  m('mem_pin', 'Reply in Chinese', { pinned: true, createdAt: ago(400) }),
  m('mem_hot', 'Use pnpm', { createdAt: ago(300), uses: 9, lastUsedAt: ago(2) }),
  m('mem_old', 'Old staging server', { createdAt: ago(420), uses: 2, lastUsedAt: ago(250) }),
  m('mem_mid', 'Node 18 for builds', { createdAt: ago(200), updatedAt: ago(120) }),
  m('mem_new', 'Formal tone in emails', { createdAt: ago(10) }),
  m('mem_proj', 'Checkout used v1 API', { scope: 'project', project: CWD, createdAt: ago(380) }),
]

describe('clear-by-age helpers (BL-177)', () => {
  it('counts and picks by last use/change and never used; pinned stay; summary says what stays (en + zh)', () => {
    const all = items()
    expect(memoryLastTouched(all[3]!)).toBe(Date.parse(ago(120)))
    expect(memoryLastTouched(all[1]!)).toBe(Date.parse(ago(2)))
    expect(MEMORY_CLEAR_AGES.map(memoryClearAgeLabel)).toEqual(['Any time', '30+ days', '3+ months', '6+ months', '1+ year'])
    expect(memoryClearAgeCounts(all, all, 'all', { now: NOW })).toEqual({ 0: 6, 30: 4, 90: 4, 180: 3, 365: 2 })
    expect(memoryClearAgeCounts(all, all, 'all', { now: NOW, unused: true })).toEqual({ 0: 4, 30: 3, 90: 3, 180: 2, 365: 2 })

    const old = memoryClearTargets(all, all, 'all', true, { olderThanDays: 180, now: NOW })
    expect(old.items.map((x) => x.id)).toEqual(['mem_old', 'mem_proj'])
    expect([old.pinned, old.skipped]).toEqual([1, 3])
    expect(memoryClearSummary(2, 1, true, 3, { olderThanDays: 180 })).toBe('Forgets 2 memories. 1 pinned memory stays. 3 used or changed more recently stay.')
    const never = memoryClearTargets(all, all, 'user', true, { unused: true, now: NOW })
    expect(never.items.map((x) => x.id)).toEqual(['mem_mid', 'mem_new'])
    expect(memoryClearSummary(2, 1, true, 2, { unused: true })).toBe('Forgets 2 memories. 1 pinned memory stays. 2 that were used stay.')
    expect(memoryClearSummary(1, 0, true, 1, { unused: true, olderThanDays: 30 })).toBe('Forgets 1 memory. 1 newer or used memory stays.')
    // nothing matches
    expect(memoryClearTargets(all, all, 'project', true, { olderThanDays: 3650, now: NOW }).items).toEqual([])
    expect(memoryClearSummary(0, 0, true, 1, { olderThanDays: 3650 })).toBe('No memory here has gone unused that long.')
    expect(memoryClearSummary(0, 0, true, 1, { unused: true })).toBe('Every memory here has been used.')
    expect(memoryClearSummary(0, 0, true, 1, { unused: true, olderThanDays: 30 })).toBe('No memory here is that old and never used.')
    // no filter: unchanged BL-175 wording
    expect(memoryClearSummary(4, 1, true, 0, { olderThanDays: 0 })).toBe('Forgets 4 memories. 1 pinned memory stays.')

    expect(memoryIdleLabel(all[2]!, NOW)).toBe('used 8 months ago')
    expect(memoryIdleLabel(all[3]!, NOW)).toBe('never used · saved 4 months ago')
    expect(memoryIdleLabel(all[4]!, NOW)).toBe('never used · saved 10 days ago')
    expect(memoryIdleLabel(all[5]!, NOW)).toBe('never used · saved 1 year ago')
    expect(memoryIdleLabel(m('x', 'x', { createdAt: ago(300), uses: 1, lastUsedAt: ago(40), updatedAt: ago(20) }), NOW)).toBe('changed 2 weeks ago')
    expect(memoryIdleLabel(m('x', 'x', { createdAt: ago(0.2) }), NOW)).toBe('never used · saved today')

    _resetLocale({ pref: 'zh-CN' })
    expect(memoryClearAgeLabel(90)).toBe('3 个月以上')
    expect(memoryClearAgeLabel(365)).toBe('1 年以上')
    expect(memoryClearSummary(2, 1, true, 3, { olderThanDays: 180 })).toBe('将忘记 2 条记忆。1 条已置顶的记忆保留。3 条最近用过或改过的记忆保留。')
    expect(memoryIdleLabel(all[2]!, NOW)).toBe('8 个月前用过')
    expect(memoryIdleLabel(all[3]!, NOW)).toBe('从未用过 · 4 个月前保存')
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
    restoreMemories: vi.fn(async (ms: MemoryEntry[]) => ((list = [...list, ...ms]), { restored: ms.length, duplicates: 0, failed: [] })),
    restoreMemory: vi.fn(async (x: MemoryEntry) => ((list = [...list, x]), { memory: x, duplicate: false })),
    exportMemories: vi.fn(async () => ({ exportedAt: 'now', memories: list, candidates: [] })),
  }
}

async function mount() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const client = fakeClient()
  ;(window as any).agent = { saveFile: vi.fn(async () => '/h/m.json') }
  const root = createRoot(box)
  await act(async () => root.render(createElement(MemoryPage, { client: client as any, cwd: CWD, onClose: vi.fn() })))
  await act(async () => {})
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const $$ = (s: string) => [...box.querySelectorAll(s)] as HTMLElement[]
  const click = (el: HTMLElement | null) => act(async () => void el!.click())
  const ids = () => $$('.mem-item').map((x) => x.dataset.id).sort()
  return { box, client, $, $$, click, ids }
}

describe('Memory page — Clear… by age and never used (BL-177)', () => {
  it('shows age chips with counts, forgets only the old ones, and Undo brings them back', async () => {
    const u = await mount()
    await u.click(u.$('.mem-clear-open'))
    expect(u.$$('.mem-clear-age-chip').map((x) => x.textContent)).toEqual(['Any time 6', '30+ days 4', '3+ months 4', '6+ months 3', '1+ year 2'])
    expect(u.$('.mem-clear-age-chip.on')!.dataset.days).toBe('0')
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 5 memories. 1 pinned memory stays.')
    expect(u.$('.mem-clear-unused')!.textContent).toBe('Only never used 4')
    await u.click(u.$('.mem-clear-age [data-days="180"]'))
    expect(u.$('.mem-clear-age-chip.on')!.getAttribute('aria-checked')).toBe('true')
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 2 memories. 1 pinned memory stays. 3 used or changed more recently stay.')
    expect(u.$$('.mem-clear-preview-when').map((x) => x.textContent)).toEqual(expect.arrayContaining(['used 8 months ago', 'never used · saved 1 year ago']))
    expect(u.$('.mem-clear-unused')!.textContent).toBe('Only never used 2')
    await u.click(u.$('.mem-clear-go'))
    expect(u.client.forgetMemories.mock.calls[0]![0].sort()).toEqual(['mem_old', 'mem_proj'])
    expect(u.ids()).toEqual(['mem_hot', 'mem_mid', 'mem_new', 'mem_pin'])
    await u.click(u.$('.mem-undo'))
    expect(u.ids()).toHaveLength(6)
  })

  it('“Only never used” with this project and a year; nothing old enough says so and disables Forget', async () => {
    const u = await mount()
    await u.click(u.$('.mem-clear-open'))
    await u.click(u.$('.mem-clear-unused input'))
    expect(u.$$('.mem-clear-age-chip').map((x) => x.textContent)).toEqual(['Any time 4', '30+ days 3', '3+ months 3', '6+ months 2', '1+ year 2'])
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 3 memories. 1 pinned memory stays. 2 that were used stay.')
    await u.click(u.$('.mem-clear-choice[data-which="user"]'))
    await u.click(u.$('.mem-clear-age [data-days="365"]'))
    // only the pinned one is that old and never used
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Only 1 pinned memory matches, and it stays.')
    expect((u.$('.mem-clear-go') as HTMLButtonElement).disabled).toBe(true)
    await u.click(u.$('.mem-clear-keep-pinned input'))
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 1 memory. Pinned ones too (1). 4 newer or used memories stay.')
    await u.click(u.$('.mem-clear-keep-pinned input'))
    await u.click(u.$('.mem-clear-unused input'))
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Only 1 pinned memory matches, and it stays.')
    await u.click(u.$('.mem-clear-age [data-days="180"]'))
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 1 memory. 1 pinned memory stays. 3 used or changed more recently stay.')
    await u.click(u.$('.mem-clear-choice[data-which="project"]'))
    expect(u.$('.mem-clear-sum')!.textContent).toBe('Forgets 1 memory.')
    await u.click(u.$('.mem-clear-go'))
    expect(u.client.forgetMemories).toHaveBeenCalledWith(['mem_proj'])
  })

  it('zh: chips, never-used switch and preview lines are in Chinese', async () => {
    _resetLocale({ pref: 'zh-CN' })
    const u = await mount()
    await u.click(u.$('.mem-clear-open'))
    expect(u.$('.mem-clear-age-label')!.textContent).toContain('多久没用过也没改过')
    expect(u.$$('.mem-clear-age-chip').map((x) => x.textContent)).toEqual(['不限 6', '30 天以上 4', '3 个月以上 4', '6 个月以上 3', '1 年以上 2'])
    await u.click(u.$('.mem-clear-unused input'))
    expect(u.$('.mem-clear-sum')!.textContent).toBe('将忘记 3 条记忆。1 条已置顶的记忆保留。2 条用过的记忆保留。')
    expect(u.$$('.mem-clear-preview-when').every((x) => x.textContent!.startsWith('从未用过'))).toBe(true)
  })
})
