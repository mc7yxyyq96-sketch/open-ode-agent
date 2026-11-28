// BL-183: PastChats rows in the transcript (chats found / an earlier chat read) and the Settings → Memory
// "Look back at earlier chats" switch with a preview of what the agent would find
// @vitest-environment jsdom
import type { MemoryResponse, PastChatsResponse } from '@ode/server'
import { pastChatReadText, pastChatSearchText } from '@ode/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { parsePastChatRead, parsePastChatSearch, splitUsed } from '../src/renderer/src/lib/past-chats'
import { outcome, toolArg, ToolRow, verb } from '../src/renderer/src/ui/Tool'
import { MemoryPage } from '../src/renderer/src/ui/Memory'
import { pastChatsCountsText } from '../src/renderer/src/ui/PastChatsPreview'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const CWD = '/w/shop'
const hit = (id: string, o: Record<string, unknown> = {}) => ({ id, title: 'Fix flaky upload test', cwd: CWD, when: '2026-10-24T21:12:00.000Z', snippet: 'added upload retries with jitter', matchCount: 2, here: true, matched: ['upload', 'retries'], ...o })
const SEARCH = pastChatSearchText({ hits: [hit('3f9a1c27-5b2e'), hit('8b2d6e40-1a3f', { title: 'Release notes', matchCount: 1, snippet: undefined })], terms: ['upload', 'retries'], scope: 'here', widened: false, partial: false } as any, 'upload retries')
const ALL = pastChatSearchText({ hits: [hit('c41e7a93-6d2b', { title: undefined, cwd: '/w/shop-mobile', here: false, matchCount: 0, matched: ['upload'] })], terms: ['upload', 'jitter'], scope: 'all', widened: false, partial: true } as any, 'upload jitter')
const WIDE = pastChatSearchText({ hits: [hit('c41e7a93-6d2b', { cwd: '/w/shop-mobile', here: false })], terms: ['upload'], scope: 'all', widened: true, partial: false } as any, 'upload')
const meta = { id: '3f9a1c27-5b2e', cwd: CWD, model: 'mock', title: 'Fix flaky upload test', createdAt: '2026-10-24T21:12:00.000Z', updatedAt: '2026-10-25T10:00:00.000Z' }
const READ = pastChatReadText(
  {
    meta,
    messages: 9,
    skippedBefore: 2,
    skippedAfter: 1,
    skippedMiddle: 0,
    lines: [
      { index: 2, role: 'user', text: 'Make it reliable.\nUse retries.' },
      { index: 3, role: 'assistant', text: 'Added retries with jitter. (used Edit src/upload.ts; Bash pnpm test upload)' },
    ],
  } as any,
  CWD,
)

describe('PastChats answers read back (BL-183)', () => {
  it('a search becomes a list of chats; every-folder, widened and partial searches say so', () => {
    expect(parsePastChatSearch(SEARCH)).toEqual({
      kind: 'search',
      query: 'upload retries',
      where: 'here',
      partial: false,
      hits: [
        { id: '3f9a1c27', title: 'Fix flaky upload test', day: '2026-10-24', matches: 2, snippet: 'added upload retries with jitter' },
        { id: '8b2d6e40', title: 'Release notes', day: '2026-10-24', matches: 1 },
      ],
    })
    expect(parsePastChatSearch(ALL)).toEqual({ kind: 'search', query: 'upload jitter', where: 'all', partial: true, hits: [{ id: 'c41e7a93', day: '2026-10-24', place: '/w/shop-mobile', matches: 0, has: ['upload'], snippet: 'added upload retries with jitter' }] })
    expect(parsePastChatSearch(WIDE)!.where).toBe('widened')
    expect(parsePastChatSearch(WIDE)!.hits[0]!.place).toBe('/w/shop-mobile')
    expect(parsePastChatSearch('No earlier chat mentions "x".')).toBeUndefined()
    expect(parsePastChatSearch(READ)).toBeUndefined()
    expect(parsePastChatSearch(undefined)).toBeUndefined()
  })
  it('an opened chat becomes who said what, with the gaps and the steps taken', () => {
    expect(parsePastChatRead(READ)).toEqual({
      kind: 'read',
      id: '3f9a1c27',
      title: 'Fix flaky upload test',
      place: 'this folder',
      started: '2026-10-24',
      last: '2026-10-25',
      messages: 9,
      lines: [
        { gap: 2, at: 'before' },
        { who: 'user', text: 'Make it reliable.\nUse retries.' },
        { who: 'agent', text: 'Added retries with jitter. (used Edit src/upload.ts; Bash pnpm test upload)' },
        { gap: 1, at: 'after' },
      ],
    })
    const empty = pastChatReadText({ meta: { ...meta, title: undefined, cwd: '/w/other', updatedAt: undefined }, messages: 0, skippedBefore: 0, skippedAfter: 0, skippedMiddle: 0, lines: [] } as any, CWD)
    expect(parsePastChatRead(empty)).toEqual({ kind: 'read', id: '3f9a1c27', place: '/w/other', started: '2026-10-24', messages: 0, lines: [] })
    expect(parsePastChatRead(SEARCH)).toBeUndefined()
    expect(parsePastChatRead('No earlier chat has the id zz.')).toBeUndefined()
    expect(splitUsed('Added retries. (used Edit a.ts; Bash pnpm test)')).toEqual({ text: 'Added retries.', used: ['Edit a.ts', 'Bash pnpm test'] })
    expect(splitUsed('plain')).toEqual({ text: 'plain', used: [] })
    // BL-250: not-remembered gap line parses
    const nr = pastChatReadText(
      {
        meta,
        messages: 4,
        skippedBefore: 0,
        skippedAfter: 0,
        skippedMiddle: 0,
        skippedNotRemembered: 1,
        lines: [{ index: 0, role: 'user', text: 'public ask' }],
      } as any,
      CWD,
    )
    expect(nr).toMatch(/1 not-remembered message left out/)
    expect(parsePastChatRead(nr)!.lines).toEqual([{ gap: 1, at: 'not-remembered' }, { who: 'user', text: 'public ask' }])
  })
  it('row label, argument and outcome (en + zh)', () => {
    const s = { name: 'PastChats', status: 'done', input: { query: 'upload retries' }, output: SEARCH } as any
    const r = { name: 'PastChats', status: 'done', input: { open: '3f9a1c27-5b2e', around: 'backoff' }, output: READ } as any
    expect(verb(s)).toBe('Looked back at earlier chats')
    expect(verb({ ...s, status: 'running' })).toBe('Looking back at earlier chats')
    expect(verb(r)).toBe('Read an earlier chat')
    expect(verb({ ...r, status: 'denied' })).toBe('Didn’t read an earlier chat')
    expect(toolArg('PastChats', { query: 'upload', scope: 'all' })).toBe('upload · every folder')
    expect(toolArg('PastChats', r.input)).toBe('3f9a1c27 · around “backoff”')
    expect(outcome(s)).toBe('2 chats')
    expect(outcome(r)).toBe('9 messages')
    expect(outcome({ ...s, output: 'No earlier chat mentions "x".' })).toBe('no chats found')
    _resetLocale({ pref: 'zh-CN' })
    expect(verb(s)).toBe('回顾了之前的对话')
    expect(verb(r)).toBe('读取了之前的对话')
    expect(outcome(s)).toBe('2 个对话')
    expect(toolArg('PastChats', r.input)).toBe('3f9a1c27 · 在“backoff”附近')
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

describe('PastChats rows in the chat (BL-183)', () => {
  it('a search shows the chats found; an opened chat shows a short transcript titled by the chat', async () => {
    const u = await render(
      createElement('div', null, [
        createElement(ToolRow, { key: 1, t: { id: 'a', name: 'PastChats', status: 'done', input: { query: 'upload retries' }, output: SEARCH } as any, cwd: CWD }),
        createElement(ToolRow, { key: 2, t: { id: 'b', name: 'PastChats', status: 'done', input: { open: '3f9a1c27' }, output: READ } as any, cwd: CWD }),
      ]),
    )
    const rows = u.$$('.trow.pastchats')
    expect(rows).toHaveLength(2)
    expect(rows[1]!.querySelector('.trow-arg')!.textContent).toBe('“Fix flaky upload test”')
    for (const h of u.$$('.trow.pastchats .trow-head')) await u.click(h)
    expect(u.$$('.pc-hit-title').map((x) => x.textContent)).toEqual(['Fix flaky upload test', 'Release notes'])
    expect(u.$('.pc-hit-meta')!.textContent).toContain('2 matching messages')
    expect(u.$('[data-testid="pc-hits"] .pc-note')!.textContent).toBe('From chats in this folder.')
    expect(u.$$('.pc-who').map((x) => x.textContent)).toEqual(['You:', 'Agent:'])
    expect(u.$$('.pc-step').map((x) => x.textContent)).toEqual(['Edit src/upload.ts', 'Bash pnpm test upload'])
    expect(u.$$('.pc-gap').map((x) => x.textContent)).toEqual(['2 earlier lines left out', '1 later line left out'])
    expect(u.$('[data-testid="pc-read"] .pc-note')!.textContent).toContain('9 messages')
    // nothing raw: the model-facing footer isn't shown
    expect(u.box.textContent).not.toContain('Open one with PastChats')
  })
})

function fakeClient(o: { enabled?: boolean; pastChats?: boolean } = {}) {
  let pc = o.pastChats ?? true
  const mem = (): MemoryResponse => ({ enabled: o.enabled ?? true, autoLearn: true, pastChats: pc, memories: [], candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  const counts = { searchable: 3, here: 2, private: 1, memoryOff: 1, keptOut: 0 }
  return {
    memory: vi.fn(async () => mem()),
    setMemoryPastChats: vi.fn(async (v: boolean) => ((pc = v), { enabled: true, autoLearn: true, pastChats: v })),
    pastChats: vi.fn(async (q: string, op: { scope?: 'here' | 'all' } = {}): Promise<PastChatsResponse> => {
      const terms = q.split(/\s+/).filter(Boolean)
      if (!terms.length) return { enabled: pc, hits: [], terms, scope: op.scope ?? 'here', widened: false, partial: false, counts, keptOut: [] }
      if (q === 'nothing') return { enabled: pc, hits: [], terms, scope: op.scope ?? 'here', widened: false, partial: false, counts, keptOut: [] }
      const hits = op.scope === 'all' ? [hit('3f9a1c27-5b2e'), hit('c41e7a93-6d2b', { title: 'Mobile retries', cwd: '/w/shop-mobile', here: false, matchCount: 1 })] : [hit('3f9a1c27-5b2e')]
      return { enabled: pc, hits, terms, scope: op.scope ?? 'here', widened: false, partial: false, counts, keptOut: [] }
    }),
  }
}

async function mountPage(o: Parameters<typeof fakeClient>[0] = {}) {
  const client = fakeClient(o)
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

describe('Settings → Memory: Look back at earlier chats (BL-183)', () => {
  it('shows what the agent can see, previews a search here and in every folder, and switches off', async () => {
    const u = await mountPage()
    const row = u.$('[data-testid="mem-pastchats"]')!
    expect(row.querySelector('.mem-switch-title')!.textContent).toBe('Look back at earlier chats')
    expect((row.querySelector('input[role="switch"]') as HTMLInputElement).checked).toBe(true)
    expect(u.$('.mem-past-counts')!.textContent).toContain('3 earlier chats can be searched (2 in this folder).')
    expect(u.$('.mem-past-private')!.textContent).toContain('1 chat had memory off and stays private.')
    expect(u.$('.mem-past-privacy')!.textContent).toContain('never tool output')
    expect(u.client.pastChats).toHaveBeenCalledWith('', { cwd: CWD, scope: 'here' })
    await u.type('.mem-past-search input', 'upload retries')
    expect(u.client.pastChats).toHaveBeenLastCalledWith('upload retries', { cwd: CWD, scope: 'here' })
    expect(u.$$('.mem-past-hit-title').map((x) => x.textContent)).toEqual(['Fix flaky upload test'])
    expect(u.$('.mem-past-head')!.textContent).toBe('The agent would find 1 chat:')
    expect(u.$('.mem-past-hit-meta')!.textContent).toContain('this folder · 2 matching messages')
    await u.click(u.$('.mem-past-scope [data-scope="all"]'))
    await u.act(async () => {})
    expect(u.client.pastChats).toHaveBeenLastCalledWith('upload retries', { cwd: CWD, scope: 'all' })
    expect(u.$$('.mem-past-hit-title').map((x) => x.textContent)).toEqual(['Fix flaky upload test', 'Mobile retries'])
    expect(u.$$('.mem-past-hit-meta')[1]!.textContent).toContain('shop-mobile · 1 matching message')
    expect(u.$('.mem-past-scope [data-scope="all"]')!.getAttribute('aria-checked')).toBe('true')
    await u.type('.mem-past-search input', 'nothing')
    expect(u.$('.mem-past-none')!.textContent).toBe('No earlier chat mentions “nothing”.')
    await u.click(row.querySelector('input[role="switch"]') as HTMLElement)
    expect(u.client.setMemoryPastChats).toHaveBeenCalledWith(false)
    expect(u.$('[data-testid="mem-past"]')).toBeNull()
    expect(u.$('[data-testid="mem-pastchats"] .faint')!.textContent).toContain('Off: the agent can’t search or read earlier chats.')
  })

  it('needs memory on; zh', async () => {
    const off = await mountPage({ enabled: false })
    const sw = off.$('[data-testid="mem-pastchats"] input[role="switch"]') as HTMLInputElement
    expect(sw.disabled).toBe(true)
    expect(sw.checked).toBe(false)
    expect(off.$('[data-testid="mem-pastchats"]')!.textContent).toContain('Needs memory to be on.')
    expect(off.client.pastChats).not.toHaveBeenCalled()
    document.body.innerHTML = ''
    _resetLocale({ pref: 'zh-CN' })
    const u = await mountPage()
    expect(u.$('[data-testid="mem-pastchats"] .mem-switch-title')!.textContent).toBe('回顾之前的对话')
    expect(u.$('.mem-past-counts')!.textContent).toContain('可以搜索 3 个之前的对话（2 个在此文件夹）。')
    expect(pastChatsCountsText({ searchable: 0, here: 0, private: 0 })).toEqual({ line: '还没有可搜索的之前对话。' })
    // BL-184: kept-out chats get their own words
    expect(pastChatsCountsText({ searchable: 2, here: 1, private: 3, memoryOff: 1, keptOut: 2 })!.private).toBe('1 个对话关闭了记忆，保持私密。 2 个你设为不被回顾的对话保持私密。')
  })
})
