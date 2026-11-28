/** @vitest-environment jsdom */
// The composer's unsent text belongs to the chat it was typed in and survives a restart.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, type MutableRefObject } from 'react'
import { CHAT_DRAFTS_KEY, DRAFT_TTL_MS, MAX_CHAT_DRAFTS, MAX_DRAFT_CHARS, loadChatDrafts, parseChatDrafts, putChatDraft, saveChatDrafts } from '../src/renderer/src/lib/chat-drafts'
import { DRAFT_MAX_WAIT_MS, DRAFT_SAVE_DELAY_MS, useChatDraft, type SetChatDraft } from '../src/renderer/src/ui/use-chat-draft'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
  document.body.innerHTML = ''
})

type Hook = { draft: string; set: SetChatDraft; typed: (v: string) => void }

async function mount(view: MutableRefObject<string | undefined>, shown: { id?: string }) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const out = {} as Hook
  function Probe(p: { id?: string }) {
    const [draft, set, typed] = useChatDraft(view, p.id)
    Object.assign(out, { draft, set, typed })
    return createElement('textarea', { value: draft, readOnly: true })
  }
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const render = () => act(async () => root.render(createElement(Probe, { id: shown.id })))
  await render()
  /** like App.open: claim the chat first, the chat itself shows after it loads */
  const open = async (id: string | undefined) => {
    view.current = id
    shown.id = id
    await render()
  }
  return { out, act, render, open, unmount: () => act(async () => root.unmount()) }
}

describe('composer draft per chat', () => {
  it('keeps each chat its own text: switching chats does not carry half a message over, coming back brings it back', async () => {
    const view = { current: 'A' as string | undefined }
    const m = await mount(view, { id: 'A' })
    await m.act(async () => m.out.typed('half a message for A'))
    expect(m.out.draft).toBe('half a message for A')
    await m.open('B')
    expect(m.out.draft).toBe('') // was 'half a message for A' (one draft for the whole window)
    await m.act(async () => m.out.typed('for B'))
    await m.open('A')
    expect(m.out.draft).toBe('half a message for A')
    await m.open(undefined) // home: its own (empty) composer
    expect(m.out.draft).toBe('')
    await m.open('B')
    expect(m.out.draft).toBe('for B')
  })

  it('keeps the text over a restart / reload, saved shortly after typing and when the window goes away', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const view = { current: 'A' as string | undefined }
    const m = await mount(view, { id: 'A' })
    await m.act(async () => m.out.typed('a long prompt I was still writing'))
    expect(localStorage.getItem(CHAT_DRAFTS_KEY)).toBeNull() // not on every key press
    await m.act(async () => void vi.advanceTimersByTime(DRAFT_SAVE_DELAY_MS + 10))
    expect(loadChatDrafts(localStorage).A?.text).toBe('a long prompt I was still writing')
    await m.act(async () => m.out.typed('a long prompt I was still writing, more'))
    window.dispatchEvent(new Event('pagehide')) // quit before the delay
    expect(loadChatDrafts(localStorage).A?.text).toBe('a long prompt I was still writing, more')
    await m.unmount()
    vi.useRealTimers()
    const again = await mount({ current: 'A' }, { id: 'A' })
    expect(again.out.draft).toBe('a long prompt I was still writing, more')
    // sent: gone from storage too
    await again.act(async () => again.out.set('', 'A'))
    await again.unmount()
    expect(localStorage.getItem(CHAT_DRAFTS_KEY)).toBeNull()
  })

  it('text set right after opening a chat (a fork, a starter) lands in that chat; a failed send goes back to the chat it was written in', async () => {
    const view = { current: 'A' as string | undefined }
    const m = await mount(view, { id: 'A' })
    await m.act(async () => m.out.typed('my notes in A'))
    // forkAt: open(fork) claims the view, then setDraft(prompt) before React has shown the fork
    view.current = 'F'
    await m.act(async () => m.out.set('the forked message'))
    expect(m.out.draft).toBe('my notes in A') // A still on screen, its text untouched
    await m.open('F')
    expect(m.out.draft).toBe('the forked message')
    // a send from A failed after the user moved to F: the text goes back to A, not into F's composer
    await m.act(async () => m.out.set('retry me', 'A'))
    expect(m.out.draft).toBe('the forked message')
    await m.open('A')
    expect(m.out.draft).toBe('retry me')
    // functional updates read the right chat's text
    await m.act(async () => m.out.set((d) => `${d} + widget`))
    expect(m.out.draft).toBe('retry me + widget')
  })

  it('a key pressed while the next chat is still loading stays with the text on screen', async () => {
    const view = { current: 'A' as string | undefined }
    const shown = { id: 'A' as string | undefined }
    const m = await mount(view, shown)
    await m.act(async () => m.out.typed('hello'))
    view.current = 'B' // clicked B in the list, still loading
    await m.act(async () => m.out.typed('hello!'))
    await m.open('B')
    expect(m.out.draft).toBe('')
    await m.open('A')
    expect(m.out.draft).toBe('hello!')
  })
  it('flushes to localStorage at DRAFT_MAX_WAIT_MS during continuous typing and immediately on switching chats', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const view = { current: 'A' as string | undefined }
    const m = await mount(view, { id: 'A' })
    const steps = Math.ceil((DRAFT_MAX_WAIT_MS + 100) / 300)
    for (let i = 1; i <= steps; i++) {
      await m.act(async () => m.out.typed(`typing-${i}`))
      await m.act(async () => void vi.advanceTimersByTime(300))
    }
    // 7 * 300ms = 2100ms >= DRAFT_MAX_WAIT_MS (2000ms), even though < 400ms elapsed between keystrokes
    expect(loadChatDrafts(localStorage).A?.text).toMatch(/^typing-/)
    await m.act(async () => m.out.typed('final-A'))
    await m.open('B')
    expect(loadChatDrafts(localStorage).A?.text).toBe('final-A')
    await m.unmount()
  })
})

describe('chat drafts storage', () => {
  it('blank text removes the chat; same text keeps the same object; spaces as typed are kept', () => {
    const a = putChatDraft({}, 'A', '  two spaces  ', 5)
    expect(a.A).toEqual({ text: '  two spaces  ', at: 5 })
    expect(putChatDraft(a, 'A', '  two spaces  ', 9)).toBe(a)
    expect(putChatDraft(a, 'A', '   \n')).toEqual({})
    const none = {}
    expect(putChatDraft(none, 'X', '')).toBe(none)
  })

  it('a damaged or foreign stored value reads as no drafts; bad entries and old ones are skipped', () => {
    const now = 1_800_000_000_000
    for (const raw of ['{', 'null', '[1,2]', '"x"', '42']) expect(parseChatDrafts(raw, now)).toEqual({})
    const raw = JSON.stringify({ A: { text: 'keep', at: now - 1000 }, B: { text: 'old', at: now - DRAFT_TTL_MS - 1 }, C: { text: 7 }, D: null, E: { text: '   ', at: now }, F: { text: 'x'.repeat(MAX_DRAFT_CHARS + 5), at: now } })
    const m = parseChatDrafts(raw, now)
    expect(Object.keys(m).sort()).toEqual(['A', 'F'])
    expect(m.F!.text.length).toBe(MAX_DRAFT_CHARS)
    expect(loadChatDrafts({ getItem: () => { throw new Error('denied') } })).toEqual({})
  })

  it('keeps the newest chats only', () => {
    let m = {}
    for (let i = 0; i < MAX_CHAT_DRAFTS + 5; i++) m = putChatDraft(m, `c${i}`, `t${i}`, 1000 + i)
    const ids = Object.keys(m)
    expect(ids.length).toBe(MAX_CHAT_DRAFTS)
    expect(ids).not.toContain('c0')
    expect(ids).toContain(`c${MAX_CHAT_DRAFTS + 4}`)
  })

  it('a full storage leaves out the oldest other chats instead of losing the newest text; never throws', () => {
    const data = new Map<string, string>()
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (v.length > 120) throw new DOMException('full', 'QuotaExceededError')
        data.set(k, v)
      },
      removeItem: (k: string) => void data.delete(k),
    }
    const m = { old: { text: 'o'.repeat(60), at: 1 }, mid: { text: 'm'.repeat(30), at: 2 }, now: { text: 'newest', at: 3 } }
    expect(saveChatDrafts(store, m)).toBe(true)
    expect(Object.keys(parseChatDrafts(data.get(CHAT_DRAFTS_KEY), 10)).sort()).toEqual(['mid', 'now'])
    expect(saveChatDrafts(store, { big: { text: 'b'.repeat(500), at: 4 } })).toBe(false)
    expect(Object.keys(parseChatDrafts(data.get(CHAT_DRAFTS_KEY), 10)).sort()).toEqual(['mid', 'now']) // unchanged
    expect(saveChatDrafts(store, {})).toBe(true)
    expect(data.has(CHAT_DRAFTS_KEY)).toBe(false)
  })
})

