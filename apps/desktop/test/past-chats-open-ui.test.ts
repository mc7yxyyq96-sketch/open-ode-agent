// BL-189: open an earlier chat from its past-chat card — chat rows (recap cards, search hits, an opened chat) and the
// Settings → Memory preview; the "by a command" chip; the wider preview; short ids resolved against the chat list
// @vitest-environment jsdom
import type { MemoryResponse, PastChatsRecentResponse, PastChatsResponse } from '@ode/server'
import { pastChatReadText, pastChatRecentText, pastChatSearchText, pastChatTouchingText } from '@ode/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { _resetLocale } from '../src/renderer/src/i18n'
import { resolvePastChatId } from '../src/renderer/src/lib/past-chats'
import { PastChatOpenContext, pastChatEditsLabel, pastChatEditsParts, ToolRow } from '../src/renderer/src/ui/Tool'
import { MemoryPage } from '../src/renderer/src/ui/Memory'
import { PastChatsPreview } from '../src/renderer/src/ui/PastChatsPreview'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const CWD = '/w/shop'
const recap = (o: Record<string, unknown> = {}) => ({ asked: 'Write release notes', outcome: 'Done.', changed: ['CHANGELOG.md'], changedCount: 1, commands: 1, toolCalls: 2, messages: 4, ...o })
const chat = (id: string, o: Record<string, unknown> = {}) => ({ id, title: 'Release notes for 2.4', cwd: CWD, when: '2026-10-27T17:40:00.000Z', here: true, recap: recap(), ...o })
const RECENT = pastChatRecentText({ chats: [chat('8b2d6e40-1a3f-4e5c-8d9b-2c7f0a1e3b22'), chat('3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11', { title: undefined })], scope: 'here', widened: false, scanned: 2 } as any)
const FILE = pastChatTouchingText({ chats: [chat('8b2d6e40-1a3f-4e5c-8d9b-2c7f0a1e3b22', { edits: 3, commandEdits: 1 })], scope: 'here', widened: false, scanned: 2, file: 'src/upload.ts' } as any)
const SEARCH = pastChatSearchText({ hits: [{ id: '3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11', title: 'Fix flaky upload test', cwd: CWD, when: '2026-10-24T21:12:00.000Z', snippet: 'retries', matchCount: 1, here: true, matched: ['upload'] }], terms: ['upload'], scope: 'here', widened: false, partial: false } as any, 'upload')
const READ = pastChatReadText({ meta: { id: '3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11', cwd: CWD, model: 'mock', title: 'Fix flaky upload test', createdAt: '2026-10-24T21:12:00.000Z' }, messages: 1, skippedBefore: 0, skippedAfter: 0, skippedMiddle: 0, lines: [{ index: 0, role: 'user', text: 'Fix it.' }] } as any, CWD)

async function render(el: any) {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(el))
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const $$ = (s: string) => [...box.querySelectorAll(s)] as HTMLElement[]
  const click = async (el: Element | null) => act(async () => (el as HTMLElement).click())
  return { box, $, $$, click }
}
const rows = () =>
  createElement('div', null, [
    createElement(ToolRow, { key: 1, t: { id: 'a', name: 'PastChats', status: 'done', input: { recent: true }, output: RECENT } as any, cwd: CWD }),
    createElement(ToolRow, { key: 2, t: { id: 'b', name: 'PastChats', status: 'done', input: { file: 'src/upload.ts' }, output: FILE } as any, cwd: CWD }),
    createElement(ToolRow, { key: 3, t: { id: 'c', name: 'PastChats', status: 'done', input: { query: 'upload' }, output: SEARCH } as any, cwd: CWD }),
    createElement(ToolRow, { key: 4, t: { id: 'd', name: 'PastChats', status: 'done', input: { open: '3f9a1c27' }, output: READ } as any, cwd: CWD }),
  ])

describe('short chat ids → the chat to open (BL-189)', () => {
  const list = [{ id: '8b2d6e40-1a3f-4e5c-8d9b-2c7f0a1e3b22' }, { id: '8b2d6e41-0000-4000-8000-000000000000' }, { id: '3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11' }]
  it('resolves unique prefixes and full ids; says when a chat is gone or the prefix is shared', () => {
    expect(resolvePastChatId('3f9a1c27', list)).toEqual({ id: '3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11' })
    expect(resolvePastChatId('8B2D6E40', list)).toEqual({ id: '8b2d6e40-1a3f-4e5c-8d9b-2c7f0a1e3b22' })
    expect(resolvePastChatId('8b2d6e4', list)).toEqual({ error: 'ambiguous' })
    expect(resolvePastChatId('deadbeef', list)).toEqual({ error: 'missing' })
    expect(resolvePastChatId('3f9', list)).toEqual({ error: 'missing' })
    expect(resolvePastChatId('  ', list)).toEqual({ error: 'missing' })
    // a full id not in the (paged) list is still tried
    expect(resolvePastChatId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', list)).toEqual({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' })
  })
})

describe('"Open" on past-chat cards in the chat (BL-189)', () => {
  it('recap cards, search hits and an opened chat get an Open button that opens that chat', async () => {
    const open = vi.fn()
    const u = await render(createElement(PastChatOpenContext.Provider, { value: open }, rows()))
    for (const h of u.$$('.trow.pastchats .trow-head')) await u.click(h)
    const btns = u.$$('.pc-open')
    expect(btns).toHaveLength(5)
    expect(btns.map((b) => b.dataset.id)).toEqual(['8b2d6e40', '3f9a1c27', '8b2d6e40', '3f9a1c27', '3f9a1c27'])
    expect(btns[0]!.textContent!.trim()).toBe('Open')
    expect(btns[0]!.getAttribute('aria-label')).toBe('Open the earlier chat “Release notes for 2.4”')
    expect(btns[1]!.getAttribute('aria-label')).toBe('Open the earlier chat “(untitled chat)”')
    expect(btns[0]!.getAttribute('title')).toBe('Open this chat · 8b2d6e40')
    await u.click(btns[0]!)
    expect(open).toHaveBeenLastCalledWith('8b2d6e40', 'Release notes for 2.4')
    await u.click(u.$('[data-testid="pc-read"] .pc-open'))
    expect(open).toHaveBeenLastCalledWith('3f9a1c27', 'Fix flaky upload test')
    expect(u.$('.pc-hit-id')).toBeNull()
  })
  it('without a way to open chats the cards keep the short id and the opened chat has no button', async () => {
    const u = await render(rows())
    for (const h of u.$$('.trow.pastchats .trow-head')) await u.click(h)
    expect(u.$$('.pc-open')).toHaveLength(0)
    expect(u.$$('.pc-hit-id').map((x) => x.textContent)).toEqual(['8b2d6e40', '3f9a1c27', '8b2d6e40', '3f9a1c27'])
  })
  it('the command share of a file look-back is a chip; zh', async () => {
    expect(pastChatEditsParts(2)).toEqual({ base: '2 edits of the file' })
    expect(pastChatEditsParts(3, 1)).toEqual({ base: '3 edits of the file', cmd: '1 by a command' })
    expect(pastChatEditsParts(3, 2)).toEqual({ base: '3 edits of the file', cmd: '2 by commands' })
    expect(pastChatEditsParts(1, 1)).toEqual({ base: '1 edit of the file', cmd: 'by a command' })
    expect(pastChatEditsParts(2, 2)).toEqual({ base: '2 edits of the file', cmd: 'all by commands' })
    const u = await render(rows())
    await u.click(u.$$('.trow.pastchats .trow-head')[1]!)
    const chip = u.$('.pc-hit-meta .pc-cmd-edit')!
    expect(chip.textContent!.trim()).toBe('1 by a command')
    expect(chip.querySelector('svg')).not.toBeNull()
    expect(u.$('.pc-hit-meta')!.textContent).toMatch(/ · 4 messages · 3 edits of the file 1 by a command$/)
    _resetLocale({ pref: 'zh-CN' })
    expect(pastChatEditsParts(3, 1).cmd).toBe('其中 1 次由命令改')
    expect(pastChatEditsParts(1, 1).cmd).toBe('由命令改的')
    expect(pastChatEditsLabel(1, 1)).toBe(`${pastChatEditsParts(1, 1).base} （由命令改的）`)
  })
})

function fakeClient() {
  const counts = { searchable: 3, here: 2, private: 0, memoryOff: 0, keptOut: 1 }
  const mem = (): MemoryResponse => ({ enabled: true, autoLearn: true, pastChats: true, memories: [], candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  const long = 'A very long chat title about the checkout upload retries that goes on and on and on'
  return {
    memory: vi.fn(async () => mem()),
    setMemoryPastChats: vi.fn(),
    keepOutOfPastChats: vi.fn(),
    pastChats: vi.fn(
      async (q: string): Promise<PastChatsResponse> => ({
        enabled: true,
        hits: q ? [{ id: '3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11', title: 'Fix flaky upload test', cwd: CWD, when: '2026-10-24T21:12:00.000Z', snippet: 'retries', matchCount: 1, here: true, matched: ['upload'] }] : [],
        terms: q.split(/\s+/).filter(Boolean),
        scope: 'here',
        widened: false,
        partial: false,
        counts,
        keptOut: [{ id: 'open-chat-1', title: long, cwd: CWD, keptOutAt: new Date().toISOString() }],
      }) as any,
    ),
    recentPastChats: vi.fn(async (): Promise<PastChatsRecentResponse> => ({ enabled: true, chats: [chat('8b2d6e40-1a3f-4e5c-8d9b-2c7f0a1e3b22', { edits: 1, commandEdits: 1 }), chat('c41e7a93-6d2b-4f8a-b1c0-5e9d3a7f4c33', { title: 'Mobile retries' })] as any, scope: 'here', widened: false, scanned: 3 })),
  }
}
const typeInto = async (input: HTMLInputElement, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(input, v)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))))
}

describe('Settings → Memory preview: open a chat, wider preview (BL-189)', () => {
  it('Recent and Search cards open the chat with its full id; the preview spans the whole row', async () => {
    const client = fakeClient()
    const onOpenSession = vi.fn()
    const u = await render(createElement(MemoryPage, { client: client as any, cwd: CWD, onClose: vi.fn(), onOpenSession, session: { id: 'open-chat-1', busy: false } }))
    await act(async () => {})
    // the preview and "this chat" line are out of the narrow text column, next to (not inside) the switch text
    const wide = u.$('[data-testid="mem-pastchats"] > .mem-past-wide')!
    expect(wide.querySelector('[data-testid="mem-past"]')).not.toBeNull()
    expect(wide.querySelector('[data-testid="mem-session-pastchats"]')).not.toBeNull()
    expect(u.$('.mem-switch-text [data-testid="mem-past"]')).toBeNull()
    await u.click(u.$('.mem-past-tabs [data-tab="recent"]'))
    await act(async () => {})
    const btns = u.$$('.mem-recap .mem-open')
    expect(btns.map((b) => b.dataset.id)).toEqual(['8b2d6e40-1a3f-4e5c-8d9b-2c7f0a1e3b22', 'c41e7a93-6d2b-4f8a-b1c0-5e9d3a7f4c33'])
    expect(btns[1]!.getAttribute('aria-label')).toBe('Open the earlier chat “Mobile retries”')
    expect(u.$('.mem-recap .pc-cmd-edit')!.textContent!.trim()).toBe('by a command')
    await u.click(btns[1]!)
    expect(onOpenSession).toHaveBeenCalledWith('c41e7a93-6d2b-4f8a-b1c0-5e9d3a7f4c33')
    await u.click(u.$('.mem-past-tabs [data-tab="search"]'))
    await typeInto(u.$('.mem-past-search input') as HTMLInputElement, 'upload')
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))))
    await u.click(u.$('.mem-past-hits .mem-past-hit .mem-open'))
    expect(onOpenSession).toHaveBeenLastCalledWith('3f9a1c27-5b2e-4c1d-9a7e-0d4c1e2b7a11')
    // a long kept-out title is cut, the "this chat" badge stays
    const kept = u.$('.mem-kept-row .mem-kept-title')!
    expect(kept.querySelector('.mem-kept-name')!.getAttribute('title')).toContain('A very long chat title')
    expect(kept.querySelector('.mem-kept-this')!.textContent).toBe('this chat')
  })
  it('no Open buttons when the page can’t open chats; zh label', async () => {
    const client = fakeClient()
    const u = await render(createElement(PastChatsPreview, { client: client as any, cwd: CWD, debounceMs: 0 }))
    await u.click(u.$('.mem-past-tabs [data-tab="recent"]'))
    await act(async () => {})
    expect(u.$$('.mem-recap')).toHaveLength(2)
    expect(u.$$('.mem-open')).toHaveLength(0)
    _resetLocale({ pref: 'zh-CN' })
    const z = await render(createElement(PastChatsPreview, { client: fakeClient() as any, cwd: CWD, debounceMs: 0, onOpen: vi.fn() }))
    await z.click(z.$('.mem-past-tabs [data-tab="recent"]'))
    await act(async () => {})
    const b = z.$('.mem-open')!
    expect(b.textContent!.trim()).toBe('打开')
    expect(b.getAttribute('aria-label')).toBe('打开之前的会话“Release notes for 2.4”')
    expect(z.$('.mem-recap .pc-cmd-edit')!.textContent!.trim()).toBe('由命令改的')
  })
})
