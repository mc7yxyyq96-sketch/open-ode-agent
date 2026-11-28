// BL-234: Permissions → Decisions "Load earlier": the panel gets the newest decisions; the oldest end of the list
// says how many older ones aren't loaded and loads them a page at a time (or all), search offers to look earlier
// too, a time range hides it when nothing earlier can be in range, and loaded pages survive the live polls.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import type { PermissionAuditAllResponse, PermissionAuditResponse } from '@ode/server'
import { AUDIT_MAX, earlierButton, earlierOverlap, earlierInRange, earlierLeft, earlierNote, earlierUntil, loadAllLimit, mergeAudit, mergeChats, type AuditEntry } from '../src/renderer/src/lib/audit-panel'
import { AuditPanel } from '../src/renderer/src/ui/Audit'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date(2026, 10, 1, 12, 0).getTime()
const DAY = 86_400_000
// i = 0 is the oldest; one decision every 6 hours going back from 11:00 today
const TOTAL = 40
const atOf = (i: number) => new Date(NOW - 3_600_000 - (TOTAL - 1 - i) * 6 * 3_600_000).toISOString()
const e = (i: number, o: Partial<AuditEntry> = {}): AuditEntry => ({
  at: atOf(i),
  sessionId: 'aaaaaaaa-1',
  toolCallId: `t${i}`,
  tool: 'Bash',
  kind: 'exec',
  subject: i < 2 ? 'terraform destroy' : `npm run step-${i}`,
  outcome: 'allowed',
  by: 'user',
  reason: 'commands require approval',
  mode: 'default',
  asked: true,
  answer: 'once',
  ...o,
})
const ALL = Array.from({ length: TOTAL }, (_, i) => e(i))
const sum = (n: number) => ({ total: n, allowed: n, denied: 0, asked: n, byUser: n, safety: 0 })
/** what the server would answer: the newest `limit` before `until`, and how many older are left */
function serve(q: { until?: number; limit?: number } = {}, rows = ALL) {
  const m = rows.filter((x) => q.until === undefined || Date.parse(x.at) < q.until)
  const limit = q.limit ?? 10
  const entries = m.slice(-limit)
  return { entries, earlier: m.length - entries.length }
}
const chatResp = (q?: { until?: number; limit?: number }): PermissionAuditResponse => {
  const p = serve(q)
  return { sessionId: 'aaaaaaaa-1', entries: p.entries, summary: sum(p.entries.length), earlier: p.earlier }
}
const allResp = (q?: { until?: number; limit?: number }, rows = ALL): PermissionAuditAllResponse => {
  const p = serve(q, rows)
  return { entries: p.entries, earlier: p.earlier, summary: sum(p.entries.length), chats: [{ id: 'aaaaaaaa-1', title: 'Release check', cwd: '/p' }] }
}

afterEach(() => {
  setLangPref('en')
  document.body.innerHTML = ''
})

async function mount(props: Record<string, unknown> = {}) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const base = { data: chatResp(), cwd: '/p', onRefresh() {}, sid: 'aaaaaaaa-1', now: NOW, pollMs: 0, page: 10 }
  let cur: Record<string, unknown> = { ...base, ...props }
  const render = (p: Record<string, unknown> = {}) => act(async () => root.render(createElement(AuditPanel, (cur = { ...cur, ...p }) as never)))
  await render()
  const click = (el: Element | null) => {
    expect(el).toBeTruthy()
    return act(async () => void (el as HTMLElement).click())
  }
  const type = (value: string) =>
    act(async () => {
      const input = box.querySelector('[data-testid="audit-search"]') as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const flush = () => act(async () => await new Promise((r) => setTimeout(r, 0)))
  const rows = () => box.querySelectorAll('.audit-row').length
  const footer = () => box.querySelector('[data-testid="audit-earlier"]') as HTMLElement | null
  return { box, click, type, flush, rows, footer, render, unmount: () => act(async () => root.unmount()) }
}

describe('load-earlier helpers (BL-234)', () => {
  it('merges older pages with the newest list once each, oldest first', () => {
    const merged = mergeAudit([e(3), e(4), e(5)], [e(5), e(6), e(1)])
    expect(merged.map((x) => x.toolCallId)).toEqual(['t1', 't3', 't4', 't5', 't6'])
    expect(mergeAudit(undefined, [e(2)])).toEqual([e(2)])
  })
  it('asks for the page ending just after the oldest shown, and counts what is left', () => {
    expect(earlierUntil([e(5), e(3), e(9)])).toBe(Date.parse(atOf(3)) + 1)
    expect(earlierUntil([])).toBeUndefined()
    expect(earlierOverlap([e(5), e(3), e(9), e(7, { at: atOf(3) })])).toBe(2)
    expect(earlierOverlap([])).toBe(0)
    expect(earlierLeft(30)).toBe(30)
    expect(earlierLeft(30, { entries: [], earlier: 4 })).toBe(4)
    expect(earlierLeft(undefined)).toBe(0)
    expect(loadAllLimit(30)).toBe(50)
    expect(loadAllLimit(99_999)).toBe(AUDIT_MAX)
    expect(mergeChats([{ id: 'a', title: 'New' }], [{ id: 'a', title: 'Old' }, { id: 'b' }])).toEqual([{ id: 'a', title: 'New' }, { id: 'b' }])
  })
  it('knows when nothing earlier can be inside the time range', () => {
    const recent = [e(TOTAL - 2), e(TOTAL - 1)] // 7 h and 1 h ago
    expect(earlierInRange('any', recent, NOW)).toBe(true)
    expect(earlierInRange('week', recent, NOW)).toBe(true)
    expect(earlierInRange('hour', recent, NOW)).toBe(false)
    expect(earlierInRange('week', [e(0)], NOW)).toBe(false) // already ~10 days back
  })
  it('words the button and note in English and Chinese', () => {
    expect(earlierButton(1)).toBe('Load 1 earlier decision')
    expect(earlierButton(30, 10)).toBe('Load 10 earlier')
    expect(earlierNote(30)).toBe('30 earlier decisions not loaded')
    setLangPref('zh-CN')
    expect(earlierButton(30, 10)).toBe('再加载 10 个更早的')
    expect(earlierNote(30)).toBe('还有 30 个更早的决定未加载')
  })
})

describe('AuditPanel "Load earlier" (BL-234)', () => {
  it('This chat: the oldest end says how many are not loaded, loads a page at a time, then shows where the record begins', async () => {
    const calls: { until?: number; limit?: number }[] = []
    const m = await mount({ loadChat: async (q: { until?: number; limit?: number }) => (calls.push(q), chatResp(q)) })
    expect(m.rows()).toBe(10)
    expect(m.footer()?.dataset.left).toBe('30')
    expect(m.footer()?.textContent).toContain('30 earlier decisions not loaded')
    expect(m.footer()?.textContent).toMatch(/Oldest shown: /)
    expect(m.box.querySelector('[data-testid="audit-sum-earlier"]')?.textContent).toContain('+30 earlier')
    await m.click(m.footer()!.querySelector('.audit-earlier-btn'))
    await m.flush()
    expect(calls[0]).toEqual({ until: Date.parse(atOf(30)) + 1, limit: 11 }) // + the one re-sent at the boundary
    expect(m.rows()).toBe(20)
    expect(m.footer()?.dataset.left).toBe('20')
    expect(m.box.querySelector('[data-testid="audit-sum"]')?.textContent).toContain('20 decisions')
    // Load all: one request for everything left
    await m.click(m.box.querySelector('[data-testid="audit-earlier-all"]'))
    await m.flush()
    expect(calls[1]!.limit).toBe(41)
    expect(m.rows()).toBe(TOTAL)
    expect(m.footer()).toBeNull()
    expect(m.box.querySelector('[data-testid="audit-earlier-end"]')?.textContent).toMatch(/whole record/)
    expect(m.box.querySelector('[data-testid="audit-sum-earlier"]')).toBeNull()
  })

  it('keeps loaded pages when the newest list is re-read, and drops them when the chat changes', async () => {
    const m = await mount({ loadChat: async (q: { until?: number; limit?: number }) => chatResp(q) })
    await m.click(m.footer()!.querySelector('.audit-earlier-btn'))
    await m.flush()
    expect(m.rows()).toBe(20)
    // a turn ended: the app passes a fresh newest list (one more decision)
    const more = [...ALL.slice(-10), e(TOTAL, { at: new Date(NOW - 60_000).toISOString() })]
    await m.render({ data: { sessionId: 'aaaaaaaa-1', entries: more, summary: sum(11), earlier: 30 } })
    expect(m.rows()).toBe(21)
    expect(m.footer()?.dataset.left).toBe('20')
    await m.render({ sid: 'bbbbbbbb-2', data: chatResp() })
    await m.flush()
    expect(m.rows()).toBe(10)
    expect(m.footer()?.dataset.left).toBe('30')
  })

  it('shows nothing when everything is already loaded, or without a loader', async () => {
    const a = await mount({ data: { sessionId: 'aaaaaaaa-1', entries: ALL, summary: sum(TOTAL), earlier: 0 }, loadChat: async () => chatResp() })
    expect(a.footer()).toBeNull()
    expect(a.box.querySelector('[data-testid="audit-earlier-end"]')).toBeNull()
    await a.unmount()
    const b = await mount({})
    expect(b.footer()).toBeNull()
  })

  it('hides it when the time range can’t reach earlier decisions', async () => {
    const m = await mount({ loadChat: async (q: { until?: number; limit?: number }) => chatResp(q) })
    expect(m.footer()).not.toBeNull()
    await m.click(m.box.querySelector('[data-testid="audit-range"]'))
    await m.click(document.querySelector('.menu-item[data-id="today"]'))
    expect(m.footer()).toBeNull()
    expect(m.box.querySelector('[data-testid="audit-sum-earlier"]')).toBeNull()
  })

  it('All chats: a search with no match offers to search earlier decisions too, which loads them and finds it', async () => {
    const calls: { until?: number; limit?: number }[] = []
    const m = await mount({ loadAll: async (q?: { until?: number; limit?: number }) => (q && calls.push(q), allResp({ limit: 10, ...q })) })
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.flush()
    expect(m.footer()?.dataset.left).toBe('30')
    await m.type('terraform')
    expect(m.box.querySelector('[data-testid="audit-narrow-empty"]')).not.toBeNull()
    const btn = m.box.querySelector('[data-testid="audit-earlier-search"]')
    expect(btn?.textContent).toContain('Search 30 earlier decisions too')
    await m.click(btn)
    await m.flush()
    expect(calls[0]!.limit).toBe(51)
    expect(m.rows()).toBe(2)
    expect(m.box.querySelectorAll('mark.audit-hl').length).toBeGreaterThan(0)
    expect(m.box.querySelector('[data-testid="audit-earlier-end"]')).not.toBeNull()
  })

  it('a search with matches still says the search covers loaded decisions only', async () => {
    const m = await mount({ loadChat: async (q: { until?: number; limit?: number }) => chatResp(q) })
    await m.type('npm')
    expect(m.footer()?.textContent).toContain('Search covers the loaded decisions only.')
  })

  it('a failed load says why and offers to try again', async () => {
    let fail = true
    const m = await mount({ loadChat: async (q: { until?: number; limit?: number }) => (fail ? Promise.reject(new Error('server stopped')) : chatResp(q)) })
    await m.click(m.footer()!.querySelector('.audit-earlier-btn'))
    await m.flush()
    expect(m.footer()?.textContent).toContain('Couldn’t load earlier decisions: server stopped')
    expect(m.footer()!.querySelector('.audit-earlier-btn')?.textContent).toBe('Try again')
    expect(m.rows()).toBe(10)
    fail = false
    await m.click(m.footer()!.querySelector('.audit-earlier-btn'))
    await m.flush()
    expect(m.rows()).toBe(20)
    expect(m.footer()?.textContent).not.toContain('Couldn’t')
  })

  it('reads in Chinese', async () => {
    setLangPref('zh-CN')
    const m = await mount({ loadChat: async (q: { until?: number; limit?: number }) => chatResp(q) })
    expect(m.footer()?.textContent).toContain('还有 30 个更早的决定未加载')
    expect(m.footer()?.textContent).toContain('再加载 10 个更早的')
    expect(m.footer()?.textContent).toContain('全部加载')
    expect(m.box.querySelector('[data-testid="audit-sum-earlier"]')?.textContent).toContain('另有 30 个更早的')
  })
})

void DAY
