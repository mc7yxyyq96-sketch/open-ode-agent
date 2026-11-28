// BL-187: recaps on the desktop — PastChats `recent` / `file` rows in the chat (recap cards), recap chips on search
// hits and opened chats, and the Settings → Memory preview tabs "Recent" and "Changed this file"
// @vitest-environment jsdom
import type { MemoryResponse, PastChatsRecentResponse, PastChatsResponse } from '@ode/server'
import { pastChatReadText, pastChatRecentText, pastChatSearchText, pastChatTouchingText } from '@ode/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { parsePastChatDone, parsePastChatList, parsePastChatRead, parsePastChatSearch } from '../src/renderer/src/lib/past-chats'
import { outcome, pastChatsKey, toolArg, ToolRow, verb } from '../src/renderer/src/ui/Tool'
import { MemoryPage } from '../src/renderer/src/ui/Memory'
import { PastChatsPreview, pastChatsListHead, recapDone } from '../src/renderer/src/ui/PastChatsPreview'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const CWD = '/w/shop'
const recap = (o: Record<string, unknown> = {}) => ({ asked: 'Write release notes for 2.4', outcome: 'Notes are in CHANGELOG.md; tests pass.', changed: ['CHANGELOG.md', 'package.json'], changedCount: 2, commands: 2, toolCalls: 5, messages: 4, ...o })
const chat = (id: string, o: Record<string, unknown> = {}) => ({ id, title: 'Release notes for 2.4', cwd: CWD, when: '2026-10-27T17:40:00.000Z', here: true, recap: recap(), ...o })
const RECENT = pastChatRecentText({
  chats: [chat('8b2d6e40-1a3f'), chat('3f9a1c27-5b2e', { title: undefined, when: '2026-10-24T21:12:00.000Z', recap: recap({ asked: 'Fix the flaky upload test', outcome: undefined, changed: ['src/upload.ts'], changedCount: 11, commands: 1 }) })],
  scope: 'here',
  widened: false,
  scanned: 4,
} as any)
const FILE_ALL = pastChatTouchingText({ chats: [chat('c41e7a93-6d2b', { cwd: '/w/shop-mobile', here: false, edits: 2, recap: recap({ changed: ['src/upload.ts'], changedCount: 1, commands: 0 }) })], scope: 'all', widened: true, scanned: 9, file: 'src/upload.ts' } as any)
const SEARCH = pastChatSearchText({ hits: [{ id: '3f9a1c27-5b2e', title: 'Fix flaky upload test', cwd: CWD, when: '2026-10-24T21:12:00.000Z', snippet: 'added upload retries', matchCount: 2, here: true, matched: ['upload'], recap: recap({ changed: ['src/upload.ts'], changedCount: 1, commands: 3 }) }], terms: ['upload'], scope: 'here', widened: false, partial: false } as any, 'upload')
const READ = pastChatReadText(
  {
    meta: { id: '3f9a1c27-5b2e', cwd: CWD, model: 'mock', title: 'Fix flaky upload test', createdAt: '2026-10-24T21:12:00.000Z' },
    messages: 2,
    skippedBefore: 0,
    skippedAfter: 0,
    skippedMiddle: 0,
    lines: [
      { index: 0, role: 'user', text: 'Make it reliable.' },
      { index: 1, role: 'assistant', text: 'Done.' },
    ],
    recap: recap({ changed: ['src/upload.ts'], changedCount: 1, commands: 1 }),
  } as any,
  CWD,
)

describe('PastChats recent / file answers read back (BL-187)', () => {
  it('the recap line', () => {
    expect(parsePastChatDone('changed a.ts, b/c.ts (+3 more) · ran 4 commands')).toEqual({ changed: ['a.ts', 'b/c.ts'], more: 3, commands: 4 })
    expect(parsePastChatDone('changed a.ts')).toEqual({ changed: ['a.ts'], more: 0, commands: 0 })
    expect(parsePastChatDone('ran 1 command')).toEqual({ changed: [], more: 0, commands: 1 })
    expect(parsePastChatDone('added upload retries')).toBeUndefined()
  })
  it('recent: chats with what was asked, what changed and how it ended', () => {
    expect(parsePastChatList(RECENT)).toEqual({
      kind: 'recent',
      where: 'here',
      chats: [
        { id: '8b2d6e40', title: 'Release notes for 2.4', day: '2026-10-27', messages: 4, asked: 'Write release notes for 2.4', done: { changed: ['CHANGELOG.md', 'package.json'], more: 0, commands: 2 }, outcome: 'Notes are in CHANGELOG.md; tests pass.' },
        { id: '3f9a1c27', day: '2026-10-24', messages: 4, asked: 'Fix the flaky upload test', done: { changed: ['src/upload.ts'], more: 10, commands: 1 } },
      ],
    })
    expect(parsePastChatList(pastChatRecentText({ chats: [chat('8b2d6e40-1a3f')], scope: 'here', widened: false, scanned: 1 } as any))!.chats).toHaveLength(1)
  })
  it('file: the file, where, edits; nothing else parses as a list', () => {
    expect(parsePastChatList(FILE_ALL)).toEqual({
      kind: 'file',
      file: 'src/upload.ts',
      where: 'widened',
      chats: [{ id: 'c41e7a93', title: 'Release notes for 2.4', day: '2026-10-27', place: '/w/shop-mobile', messages: 4, edits: 2, asked: 'Write release notes for 2.4', done: { changed: ['src/upload.ts'], more: 0, commands: 0 }, outcome: 'Notes are in CHANGELOG.md; tests pass.' }],
    })
    expect(parsePastChatList(SEARCH)).toBeUndefined()
    expect(parsePastChatList(READ)).toBeUndefined()
    expect(parsePastChatList('There are no earlier chats to look back at.')).toBeUndefined()
  })
  it('search hits and opened chats keep their recap apart from the snippet / transcript', () => {
    const s = parsePastChatSearch(SEARCH)!
    expect(s.hits[0]).toMatchObject({ snippet: 'added upload retries', done: { changed: ['src/upload.ts'], more: 0, commands: 3 } })
    const r = parsePastChatRead(READ)!
    expect(r.done).toEqual({ changed: ['src/upload.ts'], more: 0, commands: 1 })
    expect(r.lines).toEqual([
      { who: 'user', text: 'Make it reliable.' },
      { who: 'agent', text: 'Done.' },
    ])
  })
  it('row label, argument and outcome (en + zh)', () => {
    const rec = { name: 'PastChats', status: 'done', input: { recent: true }, output: RECENT } as any
    const fil = { name: 'PastChats', status: 'done', input: { file: 'src/upload.ts', scope: 'all' }, output: FILE_ALL } as any
    expect(pastChatsKey({ open: 'x', file: 'a' })).toBe('PastChats.open')
    expect(pastChatsKey({ file: 'a', recent: true })).toBe('PastChats.file')
    expect(pastChatsKey({ recent: true, query: 'upload' })).toBe('PastChats')
    expect(verb(rec)).toBe('Looked at the latest chats')
    expect(verb({ ...rec, status: 'running' })).toBe('Looking at the latest chats')
    expect(verb(fil)).toBe('Found the chats that changed a file')
    expect(verb({ ...fil, status: 'denied' })).toBe('Didn’t find the chats that changed a file')
    expect(toolArg('PastChats', rec.input)).toBe('latest chats')
    expect(toolArg('PastChats', fil.input, CWD)).toBe('src/upload.ts · every folder')
    expect(toolArg('PastChats', { file: CWD + '/src/a.ts' }, CWD)).toBe('src/a.ts')
    expect(outcome(rec)).toBe('2 chats')
    expect(outcome(fil)).toBe('1 chat')
    expect(outcome({ ...fil, output: pastChatTouchingText({ chats: [], scope: 'here', widened: false, scanned: 3, file: 'x.ts' } as any) })).toBe('no chats found')
    expect(outcome({ ...rec, output: 'There are no earlier chats to look back at.' })).toBe('no chats found')
    _resetLocale({ pref: 'zh-CN' })
    expect(verb(rec)).toBe('查看了最近的对话')
    expect(verb(fil)).toBe('查找了改过某个文件的对话')
    expect(toolArg('PastChats', rec.input)).toBe('最近的对话')
  })
})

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
  const click = (e: HTMLElement | null) => act(async () => void e!.click())
  return { box, $, $$, click, act }
}

describe('PastChats recent / file rows in the chat (BL-187)', () => {
  it('shows recap cards instead of the model-facing text; search and read rows show the recap chips', async () => {
    const u = await render(
      createElement('div', null, [
        createElement(ToolRow, { key: 1, t: { id: 'a', name: 'PastChats', status: 'done', input: { recent: true }, output: RECENT } as any, cwd: CWD }),
        createElement(ToolRow, { key: 2, t: { id: 'b', name: 'PastChats', status: 'done', input: { file: 'src/upload.ts', scope: 'all' }, output: FILE_ALL } as any, cwd: CWD }),
        createElement(ToolRow, { key: 3, t: { id: 'c', name: 'PastChats', status: 'done', input: { query: 'upload' }, output: SEARCH } as any, cwd: CWD }),
        createElement(ToolRow, { key: 4, t: { id: 'd', name: 'PastChats', status: 'done', input: { open: '3f9a1c27' }, output: READ } as any, cwd: CWD }),
      ]),
    )
    for (const h of u.$$('.trow.pastchats .trow-head')) await u.click(h)
    const cards = u.$$('[data-testid="pc-recaps"]')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.querySelector('.pc-note')!.textContent).toBe('The latest chats in this folder, newest first.')
    expect([...cards[0]!.querySelectorAll('.pc-hit-title')].map((x) => x.textContent)).toEqual(['Release notes for 2.4', '(untitled chat)'])
    expect([...cards[0]!.querySelectorAll('.pc-recap-k')].map((x) => x.textContent)).toEqual(['Asked', 'Ended', 'Asked'])
    expect([...cards[0]!.querySelectorAll('.pc-file')].map((x) => x.textContent)).toEqual(['CHANGELOG.md', 'package.json', 'src/upload.ts'])
    expect(cards[0]!.querySelector('.pc-more')!.textContent).toBe('+10 more files')
    expect(cards[0]!.querySelector('.pc-cmds')!.textContent).toContain('ran 2 commands')
    expect(cards[1]!.querySelector('.pc-note')!.textContent).toBe('No chat in this folder changed src/upload.ts, so the agent looked in every folder.')
    expect(cards[1]!.querySelector('.pc-hit-meta')!.textContent).toContain('shop-mobile · 4 messages · 2 edits of the file')
    expect(cards[1]!.querySelector('.pc-foot')!.textContent).toContain('not other scripts')
    expect(u.$('[data-testid="pc-hits"] .pc-file')!.textContent).toBe('src/upload.ts')
    expect(u.$('[data-testid="pc-read"] .pc-cmds')!.textContent).toContain('ran 1 command')
    expect(u.box.textContent).not.toContain('Open one with PastChats')
    expect(u.box.textContent).not.toContain('In that chat the agent')
  })
})

function fakeClient() {
  const counts = { searchable: 3, here: 2, private: 0, memoryOff: 0, keptOut: 0 }
  const mem = (): MemoryResponse => ({ enabled: true, autoLearn: true, pastChats: true, memories: [], candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  return {
    memory: vi.fn(async () => mem()),
    setMemoryPastChats: vi.fn(),
    pastChats: vi.fn(async (q: string, op: { scope?: 'here' | 'all' } = {}): Promise<PastChatsResponse> => ({ enabled: true, hits: [], terms: q.split(/\s+/).filter(Boolean), scope: op.scope ?? 'here', widened: false, partial: false, counts, keptOut: [] })),
    recentPastChats: vi.fn(async (o: { scope?: 'here' | 'all'; file?: string } = {}): Promise<PastChatsRecentResponse> => {
      if (o.file === undefined) return { enabled: true, chats: [chat('8b2d6e40-1a3f'), chat('c41e7a93-6d2b', { title: 'Mobile retries', cwd: '/w/shop-mobile', here: false })] as any, scope: o.scope ?? 'here', widened: false, scanned: 3 }
      if (o.file === 'src/nothing.ts') return { enabled: true, chats: [], scope: o.scope ?? 'here', widened: false, scanned: 3, file: o.file }
      return { enabled: true, chats: [chat('3f9a1c27-5b2e', { title: 'Fix flaky upload test', edits: 2, recap: recap({ changed: ['src/upload.ts'], changedCount: 1, commands: 1 }) })] as any, scope: o.scope ?? 'here', widened: false, scanned: 3, file: o.file }
    }),
  }
}

async function mountPage() {
  const client = fakeClient()
  const u = await render(createElement(MemoryPage, { client: client as any, cwd: CWD, onClose: vi.fn() }))
  const type = async (sel: string, v: string) => {
    const input = u.$(sel) as HTMLInputElement
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await u.act(async () => {
      set.call(input, v)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await u.act(async () => void (await new Promise((r) => setTimeout(r, 300))))
  }
  return { ...u, client, type }
}

describe('Settings → Memory preview: Recent and Changed this file tabs (BL-187)', () => {
  it('Recent lists the latest chats with recaps; Changed this file looks a file up; scope applies', async () => {
    const u = await mountPage()
    expect(u.$$('.mem-past-tabs [role="tab"]').map((x) => x.textContent!.trim())).toEqual(['Search', 'Recent', 'Changed this file'])
    expect(u.$('.mem-past-tabs [data-tab="search"]')!.getAttribute('aria-selected')).toBe('true')
    expect(u.client.recentPastChats).not.toHaveBeenCalled()
    await u.click(u.$('.mem-past-tabs [data-tab="recent"]'))
    await u.act(async () => {})
    expect(u.client.recentPastChats).toHaveBeenLastCalledWith({ cwd: CWD, scope: 'here' })
    expect(u.$('.mem-past-search')).toBeNull()
    expect(u.$$('.mem-recap .mem-past-hit-title').map((x) => x.textContent)).toEqual(['Release notes for 2.4', 'Mobile retries'])
    expect(u.$('[data-testid="mem-past-list"] .mem-past-head')!.textContent).toBe('What the agent sees when you say “continue where we left off” here:')
    expect(u.$('.mem-recap .mem-past-hit-meta')!.textContent).toContain('this folder · 4 messages')
    expect(u.$$('.mem-recap')[1]!.querySelector('.mem-past-hit-meta')!.textContent).toContain('shop-mobile')
    expect(u.$$('.mem-recap')[0]!.querySelectorAll('.pc-file')).toHaveLength(2)
    expect(u.$('.mem-recap .mem-recap-v')!.textContent).toBe('Write release notes for 2.4')
    await u.click(u.$('.mem-past-scope [data-scope="all"]'))
    await u.act(async () => {})
    expect(u.client.recentPastChats).toHaveBeenLastCalledWith({ cwd: CWD, scope: 'all' })
    await u.click(u.$('.mem-past-tabs [data-tab="file"]'))
    await u.act(async () => {})
    expect(u.$('.mem-past-file-hint')!.textContent).toContain('Type a file path')
    expect(u.$('[data-testid="mem-past-list"]')).toBeNull()
    await u.type('.mem-past-file input', 'src/upload.ts')
    expect(u.client.recentPastChats).toHaveBeenLastCalledWith({ cwd: CWD, scope: 'all', file: 'src/upload.ts' })
    expect(u.$$('.mem-recap .mem-past-hit-title').map((x) => x.textContent)).toEqual(['Fix flaky upload test'])
    expect(u.$('.mem-recap .mem-past-hit-meta')!.textContent).toContain('2 edits of the file')
    expect(u.$('[data-testid="mem-past-list"] .mem-past-head')!.textContent).toBe('The agent would find 1 chat that changed src/upload.ts:')
    await u.type('.mem-past-file input', 'src/nothing.ts')
    expect(u.$('[data-testid="mem-past-list"] .mem-past-none')!.textContent).toBe('No earlier chat changed src/nothing.ts (looked at the latest 3 chats). Edits and shell commands that clearly change files count, not other scripts.')
    // back to Search keeps the search box
    await u.click(u.$('.mem-past-tabs [data-tab="search"]'))
    expect(u.$('.mem-past-search input')).not.toBeNull()
    expect(u.$('[data-testid="mem-past-list"]')).toBeNull()
  })

  it('leaves the open chat out, as the agent does', async () => {
    const client = fakeClient()
    const u = await render(createElement(PastChatsPreview, { client: client as any, cwd: CWD, currentId: 'open-chat-1', debounceMs: 0 }))
    await u.click(u.$('.mem-past-tabs [data-tab="recent"]'))
    await u.act(async () => {})
    expect(client.recentPastChats).toHaveBeenLastCalledWith({ cwd: CWD, scope: 'here', exclude: 'open-chat-1' })
    // BL-188: the search (and its counts) leave it out too
    expect(client.pastChats).toHaveBeenCalledWith('', { cwd: CWD, scope: 'here', exclude: 'open-chat-1' })
  })

  it('helpers and zh', async () => {
    expect(recapDone(recap({ changed: ['a', 'b'], changedCount: 5 }) as any)).toEqual({ changed: ['a', 'b'], more: 3, commands: 2 })
    expect(pastChatsListHead({ chats: [], scope: 'here', widened: false, scanned: 0 }, 'recent')).toBe('No earlier chats to look back at yet.')
    expect(pastChatsListHead({ chats: [{}, {}] as any, scope: 'here', widened: true, scanned: 2, file: 'a.ts' }, 'file')).toBe('None in this folder; 2 chats in other folders changed a.ts:')
    _resetLocale({ pref: 'zh-CN' })
    const u = await mountPage()
    expect(u.$$('.mem-past-tabs [role="tab"]').map((x) => x.textContent!.trim())).toEqual(['搜索', '最近', '改过这个文件'])
    await u.click(u.$('.mem-past-tabs [data-tab="recent"]'))
    await u.act(async () => {})
    expect(u.$('[data-testid="mem-past-list"] .mem-past-head')!.textContent).toBe('你在这里说“接着上次继续”时，智能体看到的是：')
    expect(u.$('.mem-recap .mem-recap-k')!.textContent).toBe('问了')
    expect(u.$('.mem-recap .pc-cmds')!.textContent).toContain('运行了 2 条命令')
  })
})
