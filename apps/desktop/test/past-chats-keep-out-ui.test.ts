// BL-185: keep one chat out of past chats from the desktop app — the chat menu item, the lock mark in the list,
// "This chat" on Settings → Memory and the kept-out list with "Let back in"
// @vitest-environment jsdom
import type { MemoryResponse, PastChatsResponse, SessionSummary } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { keptOutMark, sessionActions, type ListSession } from '../src/renderer/src/lib/sessions'
import { MemoryPage } from '../src/renderer/src/ui/Memory'
import { keptOutMeta } from '../src/renderer/src/ui/PastChatsPreview'
import { Sidebar } from '../src/renderer/src/ui/Sidebar'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0)
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const CWD = '/w/shop'
const now = new Date().toISOString()
const ls = (o: Partial<ListSession> = {}): ListSession => ({ id: 'a', title: 'a', createdAt: now, ...o })

async function render(el: any) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(el))
  await act(async () => {})
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const $$ = (s: string) => [...box.querySelectorAll(s)] as HTMLElement[]
  const click = async (e: HTMLElement | null) => {
    await act(async () => void e!.click())
    await act(async () => {})
  }
  return { box, $, $$, click, act, root }
}

describe('chat menu: Keep out of past chats (BL-185)', () => {
  const ids = (x: ReturnType<typeof sessionActions>) => x.map((a) => a.id)
  it('only while looking back is on; flips to "Let back in"; memory-off chats explain why it is off', () => {
    expect(ids(sessionActions(ls()))).not.toContain('keep-out')
    const on = sessionActions(ls(), { pastChats: true })
    expect(ids(on)).toEqual(['open', 'rename', 'pin', 'fork', 'export-md', 'export-json', 'copy-md', 'keep-out', 'archive', 'delete'])
    expect(on.find((a) => a.id === 'keep-out')).toMatchObject({ label: 'Keep out of past chats', section: 'manage' })
    expect(sessionActions(ls({ keepOutOfPastChats: now }), { pastChats: true }).find((a) => a.id === 'let-in')!.label).toBe('Let back into past chats')
    expect(sessionActions(ls({ memory: false }), { pastChats: true }).find((a) => a.id === 'keep-out')).toMatchObject({ disabled: true, reason: 'Memory is off for this chat, so it already stays private' })
  })
  it('the lock mark says why (and that looking back is off)', () => {
    expect(keptOutMark(ls())).toBeUndefined()
    expect(keptOutMark(ls({ keepOutOfPastChats: now }), { pastChats: true })).toBe('Kept out of past chats: other chats can’t look back at it')
    expect(keptOutMark(ls({ keepOutOfPastChats: now }), { pastChats: false })).toBe('Kept out of past chats (looking back is off)')
    expect(keptOutMark(ls({ keepOutOfPastChats: now, memory: false }), { pastChats: true })).toBeUndefined()
    _resetLocale({ pref: 'zh-CN' })
    expect(keptOutMark(ls({ keepOutOfPastChats: now }), { pastChats: true })).toBe('已设为不被回顾：其他对话不能回顾它')
    expect(sessionActions(ls(), { pastChats: true }).find((a) => a.id === 'keep-out')!.label).toBe('Keep out of past chats')
  })
  it('the sidebar shows the mark on kept-out rows and the menu item sends keep-out / let-in', async () => {
    const s = (id: string, title: string, o: Partial<SessionSummary> = {}) => ({ id, cwd: CWD, model: 'mock/mock', title, mode: 'default', createdAt: now, updatedAt: now, busy: false, ...o }) as SessionSummary
    const onAction = vi.fn()
    const noop = () => {}
    const props = { sessions: [s('a', 'Interview notes'), s('b', 'Severance letter', { keepOutOfPastChats: now })], query: '', setQuery: noop, onOpen: noop, onNew: noop, onHome: noop, onOpenFolder: noop, onDelete: noop, onAction, onRename: noop, setRenaming: noop, canNew: true, disabled: false, pastChats: true }
    const u = await render(createElement(Sidebar, props as any))
    const row = (t: string) => u.$$('.session').find((r) => r.textContent!.includes(t))!
    expect(row('Interview notes').querySelector('[data-testid="s-kept"]')).toBeNull()
    expect(row('Severance letter').querySelector('[data-testid="s-kept"]')!.getAttribute('aria-label')).toBe('Kept out of past chats: other chats can’t look back at it')
    await u.click(row('Interview notes').querySelector('.s-more') as HTMLElement)
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent!.includes('Keep out of past chats')) as HTMLElement
    expect(item).toBeTruthy()
    await u.click(item)
    expect(onAction).toHaveBeenCalledWith('a', 'keep-out')
    await u.click(row('Severance letter').querySelector('.s-more') as HTMLElement)
    await u.click([...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent!.includes('Let back into past chats')) as HTMLElement)
    expect(onAction).toHaveBeenLastCalledWith('b', 'let-in')
  })
})

function fakeClient(o: { kept?: Array<{ id: string; title?: string; cwd: string; keptOutAt: string }> } = {}) {
  let kept = [...(o.kept ?? [])]
  const mem = (): MemoryResponse => ({ enabled: true, autoLearn: true, pastChats: true, memories: [], candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  return {
    memory: vi.fn(async () => mem()),
    keepOutOfPastChats: vi.fn(async (id: string, keep: boolean) => {
      kept = keep ? [{ id, title: 'Interview notes', cwd: CWD, keptOutAt: new Date().toISOString() }, ...kept] : kept.filter((k) => k.id !== id)
      return {} as any
    }),
    pastChats: vi.fn(async (q: string, op: { scope?: 'here' | 'all' } = {}): Promise<PastChatsResponse> => ({
      enabled: true,
      hits: [],
      terms: q.split(/\s+/).filter(Boolean),
      scope: op.scope ?? 'here',
      widened: false,
      partial: false,
      counts: { searchable: 4 - kept.length, here: 3, private: 1 + kept.length, memoryOff: 1, keptOut: kept.length },
      keptOut: kept.map((k) => ({ ...k, when: k.keptOutAt })),
    })),
  }
}

describe('Settings → Memory: kept-out chats (BL-185)', () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString()
  it('lists the chats you kept out and lets one back in; the counts follow', async () => {
    const client = fakeClient({ kept: [{ id: 'b1', title: 'Severance letter', cwd: CWD, keptOutAt: yesterday }, { id: 'c1', cwd: '/w/other', keptOutAt: now }] })
    const u = await render(createElement(MemoryPage, { client: client as any, cwd: CWD, onClose: vi.fn() }))
    expect(u.$('.mem-kept-head')!.textContent).toContain('Kept out of past chats2')
    expect(u.$$('.mem-kept-title').map((x) => x.textContent)).toEqual(['Severance letter', '(untitled chat)'])
    const metas = u.$$('.mem-kept-row .faint').map((x) => x.textContent)
    expect(metas[0]).toMatch(/^this folder · kept out /)
    expect(metas[1]).toBe('other · kept out today')
    expect(u.$('.mem-past-private')!.textContent).toContain('2 chats you kept out of past chats stay private.')
    const btn = u.$('.mem-kept-row[data-id="b1"] button')!
    expect(btn.getAttribute('aria-label')).toBe('Let “Severance letter” back into past chats')
    await u.click(btn)
    await u.act(async () => {})
    expect(client.keepOutOfPastChats).toHaveBeenCalledWith('b1', false)
    expect(u.$$('.mem-kept-row').map((x) => x.dataset.id)).toEqual(['c1'])
    expect(u.$('.mem-past-private')!.textContent).toContain('1 chat you kept out of past chats stays private.')
    expect(u.box.textContent).toContain('Let it back into past chats.')
  })

  it('"This chat": keep it out through the app, then let it back in; memory-off chats just say so; zh', async () => {
    const client = fakeClient()
    const onKeepOut = vi.fn(async (id: string, keep: boolean) => void (await client.keepOutOfPastChats(id, keep)))
    const page = (keptOut?: string, memory?: boolean) => createElement(MemoryPage, { client: client as any, cwd: CWD, onClose: vi.fn(), session: { id: 'a1', busy: false, keptOut, memory }, onKeepOut })
    const u = await render(page())
    const box = () => u.$('[data-testid="mem-session-pastchats"]')!
    expect(box().textContent!.trim()).toBe('Later chats can look back at this one. Keep this chat out')
    expect(u.$('[data-testid="mem-kept"]')).toBeNull()
    await u.click(box().querySelector('button'))
    expect(onKeepOut).toHaveBeenCalledWith('a1', true)
    expect(u.$$('.mem-kept-row').map((x) => x.dataset.id)).toEqual(['a1'])
    expect(u.$('.mem-kept-this')!.textContent).toBe('this chat')
    expect(u.box.textContent).toContain('This chat is kept out of past chats.')
    // the app passes the chat back with its new flag
    await u.act(async () => u.root.render(page(now)))
    expect(box().textContent).toContain('You kept this chat out: other chats can’t look back at it.')
    expect(box().classList.contains('kept')).toBe(true)
    await u.click(box().querySelector('button'))
    expect(onKeepOut).toHaveBeenLastCalledWith('a1', false)
    expect(u.$('[data-testid="mem-kept"]')).toBeNull()
    await u.act(async () => u.root.render(page(undefined, false)))
    expect(box().textContent).toContain('This chat has memory off, so other chats can’t look back at it.')
    expect(box().querySelector('button')).toBeNull()
    document.body.innerHTML = ''
    _resetLocale({ pref: 'zh-CN' })
    const z = await render(createElement(MemoryPage, { client: fakeClient({ kept: [{ id: 'b1', title: '离职信', cwd: CWD, keptOutAt: now }] }) as any, cwd: CWD, onClose: vi.fn(), session: { id: 'a1', busy: false } }))
    expect(z.$('[data-testid="mem-session-pastchats"]')!.textContent!.trim()).toBe('之后的对话可以回顾此对话。 设为不被回顾')
    expect(z.$('.mem-kept-head')!.textContent).toContain('不被回顾的对话')
    expect(z.$('.mem-kept-row button')!.textContent).toBe('恢复')
    expect(keptOutMeta({ cwd: CWD, keptOutAt: now }, CWD)).toBe('此文件夹 · 今天设为不被回顾')
  })
})
