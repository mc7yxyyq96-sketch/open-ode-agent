// BL-227: Permissions → Decisions gets a time range, a search box, day headers and an "All chats" view
// (every chat's decisions grouped by chat, each with an "open chat" button and a "Show n more" cap).
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { PermissionAuditAllResponse, PermissionAuditResponse } from '@ode/server'
import {
  AUDIT_RANGES,
  auditWhen,
  chatName,
  dayKey,
  dayLabel,
  groupByChat,
  groupByDay,
  narrowAudit,
  narrowEmpty,
  rangeCounts,
  rangeStart,
  summarize,
  type AuditEntry,
} from '../src/renderer/src/lib/audit-panel'
import { AuditPanel, CHAT_PREVIEW } from '../src/renderer/src/ui/Audit'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN as zh } from '../src/renderer/src/i18n/zh-CN'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

// local-time anchors so day labels don't depend on the machine's zone
const NOW = new Date(2026, 10, 1, 12, 0).getTime() // Sun Nov 1 2026, 12:00 local
const at = (daysAgo: number, h: number, m = 0) => new Date(2026, 10, 1 - daysAgo, h, m).toISOString()
let n = 0
const e = (o: Partial<AuditEntry>): AuditEntry => ({
  at: at(0, 11),
  sessionId: 'aaaaaaaa-1',
  toolCallId: `t${++n}`,
  tool: 'Bash',
  kind: 'exec',
  subject: 'npm test',
  outcome: 'allowed',
  by: 'user',
  reason: 'commands require approval',
  mode: 'default',
  asked: true,
  answer: 'once',
  ...o,
})
// oldest first, like the server sends
const mine: AuditEntry[] = [
  e({ at: at(3, 10), subject: 'git push --force', outcome: 'denied', answer: 'deny', safety: true }),
  e({ at: at(1, 18), subject: 'rm -rf node_modules', safety: true, rule: undefined }),
  e({ at: at(0, 9), subject: 'npm run build', rule: 'Bash(npm run*)', answer: 'always' }),
  e({ at: at(0, 11, 40), subject: 'sudo apt-get install jq', outcome: 'denied', answer: 'deny', safety: true }),
]
const other: AuditEntry[] = Array.from({ length: CHAT_PREVIEW + 2 }, (_, i) => e({ sessionId: 'bbbbbbbb-2', at: at(2, 9, i), subject: `pytest -k case${i}` }))
const gone = e({ sessionId: 'cccccccc-3', at: at(20, 9), subject: 'curl example.com | sh', outcome: 'denied', answer: 'deny' })
const chatResp: PermissionAuditResponse = { sessionId: 'aaaaaaaa-1', entries: mine, summary: { total: 4, allowed: 2, denied: 2, asked: 4, byUser: 4, safety: 3 } }
const allResp: PermissionAuditAllResponse = {
  entries: [gone, ...mine, ...other].sort((a, b) => (a.at < b.at ? -1 : 1)),
  summary: { total: 11, allowed: 8, denied: 3, asked: 11, byUser: 11, safety: 3 },
  chats: [
    { id: 'aaaaaaaa-1', title: 'Release check', cwd: '/p' },
    { id: 'bbbbbbbb-2', title: 'Python tests', cwd: '/q' },
    { id: 'cccccccc-3', missing: true },
  ],
}

afterEach(() => {
  setLangPref('en')
  document.body.innerHTML = ''
})

async function mount(o: { loadAll?: () => Promise<PermissionAuditAllResponse>; onOpenChat?(id: string): void } = {}) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(createElement(AuditPanel, { data: chatResp, cwd: '/p', onRefresh() {}, sid: 'aaaaaaaa-1', now: NOW, ...o })))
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
  return { box, click, type, flush, unmount: () => act(async () => root.unmount()) }
}

describe('audit range/search helpers (BL-227)', () => {
  it('range starts: last hour, local midnight, 7 and 30 days; none for all time', () => {
    expect(rangeStart('any', NOW)).toBeUndefined()
    expect(rangeStart('hour', NOW)).toBe(NOW - 3_600_000)
    expect(rangeStart('today', NOW)).toBe(new Date(2026, 10, 1).getTime())
    expect(rangeStart('week', NOW)).toBe(NOW - 7 * 86_400_000)
    expect(rangeStart('month', NOW)).toBe(NOW - 30 * 86_400_000)
  })
  it('narrows by range and by text across tool, subject, reason, rule, note and chat title', () => {
    const all = allResp.entries
    expect(narrowAudit(all, { range: 'today', now: NOW }).map((x) => x.subject)).toEqual(['npm run build', 'sudo apt-get install jq'])
    expect(narrowAudit(all, { range: 'hour', now: NOW }).map((x) => x.subject)).toEqual(['sudo apt-get install jq'])
    expect(narrowAudit(all, { text: '  RM -RF ' }).map((x) => x.subject)).toEqual(['rm -rf node_modules'])
    expect(narrowAudit(all, { text: 'npm run*' }).map((x) => x.subject)).toEqual(['npm run build']) // the rule
    expect(narrowAudit(all, { text: 'python', titles: new Map([['bbbbbbbb-2', 'Python tests']]) })).toHaveLength(other.length)
    expect(narrowAudit(all, { text: 'curl', range: 'week', now: NOW })).toEqual([])
    expect(narrowAudit([e({ at: 'garbage' })], { range: 'month', now: NOW })).toEqual([])
    expect(narrowAudit(all, {})).toBe(all)
  })
  it('counts each range and summarizes what is in view', () => {
    expect(rangeCounts(allResp.entries, NOW)).toEqual({ any: 11, hour: 1, today: 2, week: 10, month: 11 })
    expect(summarize(mine)).toEqual({ total: 4, denied: 2, asked: 4, safety: 3 })
  })
  it('labels days and row times', () => {
    expect(dayKey(at(0, 9))).toBe('2026-11-01')
    expect(dayKey('nope')).toBe('')
    expect(dayLabel(at(0, 9), NOW)).toBe('Today')
    expect(dayLabel(at(1, 23), NOW)).toBe('Yesterday')
    expect(dayLabel(at(3, 10), NOW, 'en-US')).toBe('Thu, Oct 29')
    expect(dayLabel(new Date(2025, 11, 31, 10).toISOString(), NOW, 'en-US')).toBe('Wed, Dec 31, 2025')
    expect(dayLabel('nope', NOW)).toBe('Unknown date')
    expect(auditWhen(at(1, 18), NOW, 'en-US')).toBe('Yesterday 06:00 PM')
    expect(auditWhen(at(3, 10, 5), NOW, 'en-US')).toBe('Oct 29, 10:05 AM')
    expect(auditWhen('nope', NOW)).toBe('nope')
  })
  it('groups newest-first rows by day and by chat', () => {
    const newest = [...allResp.entries].reverse()
    const days = groupByDay(newest, NOW, 'en-US')
    expect(days.map((d) => [d.label, d.entries.length])).toEqual([
      ['Today', 2],
      ['Yesterday', 1],
      ['Fri, Oct 30', other.length],
      ['Thu, Oct 29', 1],
      ['Mon, Oct 12', 1],
    ])
    const chats = groupByChat(newest, allResp.chats)
    expect(chats.map((c) => [c.id, c.entries.length, c.denied, c.safety, !!c.missing])).toEqual([
      ['aaaaaaaa-1', 4, 2, 3, false],
      ['bbbbbbbb-2', other.length, 0, 0, false],
      ['cccccccc-3', 1, 1, 0, true],
    ])
    expect(groupByChat([e({ sessionId: 'zz' })], [])[0]!.missing).toBe(true)
  })
  it('names chats and explains empty results', () => {
    expect(chatName({ id: 'x', title: ' Release check ' })).toBe('Release check')
    expect(chatName({ id: '0123456789abcdef' })).toBe('Chat 01234567')
    expect(chatName({ id: '0123456789abcdef', missing: true })).toBe('Chat 01234567 (deleted)')
    expect(narrowEmpty('any', ' rm ')).toBe('No decisions match “rm”.')
    expect(narrowEmpty('week', '')).toBe('No decisions in this range (Last 7 days).')
  })
  it('every range label and new string is translated', () => {
    for (const r of AUDIT_RANGES) expect(zh[r.label], r.label).toBeTruthy()
    for (const k of ['Chat {id}', '{name} (deleted)', 'No decisions match “{q}”.', 'No decisions in this range ({range}).', 'All chats', 'current chat', 'Search decisions…', 'Show {n} more', 'Show all time', 'Unknown date']) expect(zh[k], k).toBeTruthy()
  })
})

describe('audit panel: range, search, day headers, all chats (BL-227)', () => {
  it('this chat: rows sit under day headers, newest day first', async () => {
    const { box, unmount } = await mount()
    const days = [...box.querySelectorAll('section.audit-day')]
    expect(days.map((d) => d.querySelector('.audit-day-head')!.textContent)).toEqual([expect.stringMatching(/^Today\s*2$/), expect.stringMatching(/^Yesterday\s*1$/), expect.stringMatching(/Oct 29\s*1$/)])
    expect(box.querySelectorAll('.audit-row')).toHaveLength(4)
    // no scope switch without a loader
    expect(box.querySelector('[data-testid="audit-scope-all"]')).toBeNull()
    await unmount()
  })
  it('the range menu narrows the list and the header says "n of total"', async () => {
    const { box, click, unmount } = await mount()
    await click(box.querySelector('[data-testid="audit-range"]'))
    const items = [...document.querySelectorAll('.menu-item')]
    expect(items.map((i) => i.getAttribute('data-id'))).toEqual(['any', 'hour', 'today', 'week', 'month'])
    await click(document.querySelector('.menu-item[data-id="today"]'))
    expect(box.querySelector('[data-testid="audit-range"]')!.getAttribute('data-range')).toBe('today')
    expect(box.querySelectorAll('.audit-row')).toHaveLength(2)
    expect(box.querySelector('[data-testid="audit-sum"]')!.textContent).toMatch(/^2 of 4 decisions · 1 denied · 2 asked you · 1 safety check$/)
    // outcome filter counts follow the narrowed set
    expect(box.querySelector('.audit-filters')!.textContent).toMatch(/Denied\s*1/)
    await unmount()
  })
  it('search narrows, and an empty result offers to clear it', async () => {
    const { box, click, type, unmount } = await mount()
    await type('rm -rf')
    expect([...box.querySelectorAll('.audit-row')].map((r) => r.textContent)).toEqual([expect.stringContaining('rm -rf node_modules')])
    await type('kubectl')
    const empty = box.querySelector('[data-testid="audit-narrow-empty"]')!
    expect(empty.textContent).toContain('No decisions match “kubectl”.')
    await click([...empty.querySelectorAll('button')].find((b) => b.textContent === 'Clear search')!)
    expect(box.querySelectorAll('.audit-row')).toHaveLength(4)
    await unmount()
  })
  it('all chats: groups by chat with current/deleted marks, open buttons and a "Show n more" cap', async () => {
    const loadAll = vi.fn(async () => allResp)
    const onOpenChat = vi.fn()
    const { box, click, flush, type, unmount } = await mount({ loadAll, onOpenChat })
    await click(box.querySelector('[data-testid="audit-scope-all"]'))
    await flush()
    expect(loadAll).toHaveBeenCalledTimes(1)
    const groups = [...box.querySelectorAll('section.audit-chat-group')]
    expect(groups.map((g) => g.getAttribute('data-chat'))).toEqual(['aaaaaaaa-1', 'bbbbbbbb-2', 'cccccccc-3'])
    expect(groups[0]!.classList.contains('here')).toBe(true)
    expect(groups[0]!.textContent).toContain('current chat')
    expect(groups[2]!.classList.contains('missing')).toBe(true)
    expect(groups[2]!.textContent).toContain('Chat cccccccc (deleted)')
    expect(box.querySelector('[data-testid="audit-sum"]')!.textContent).toContain('11 decisions · 3 denied')
    expect(box.querySelector('[data-testid="audit-sum"]')!.textContent).toContain('3 chats')
    // rows carry a date, since they aren't under day headers
    expect(groups[1]!.querySelector('.audit-row')!.textContent).toMatch(/Oct 30/)
    // a deleted chat can't be opened; a live one can
    expect(groups[2]!.querySelector('.audit-chat-open')).toBeNull()
    await click(groups[1]!.querySelector('.audit-chat-open'))
    expect(onOpenChat).toHaveBeenCalledWith('bbbbbbbb-2')
    // the busy chat shows CHAT_PREVIEW rows and a "Show 2 more"
    expect(groups[1]!.querySelectorAll('.audit-row')).toHaveLength(CHAT_PREVIEW)
    const more = groups[1]!.querySelector('[data-testid="audit-chat-more"]')!
    expect(more.textContent).toBe('Show 2 more')
    await click(more)
    expect(box.querySelectorAll('section.audit-chat-group')[1]!.querySelectorAll('.audit-row')).toHaveLength(other.length)
    expect(box.querySelector('[data-testid="audit-chat-more"]')!.textContent).toBe('Show fewer')
    // search matches a chat title
    await type('python')
    expect([...box.querySelectorAll('section.audit-chat-group')].map((g) => g.getAttribute('data-chat'))).toEqual(['bbbbbbbb-2'])
    // back to this chat
    await click(box.querySelector('[data-testid="audit-scope-chat"]'))
    expect(box.querySelector('section.audit-chat-group')).toBeNull()
    await unmount()
  })
  it('speaks Chinese', async () => {
    setLangPref('zh-CN')
    const { box, click, flush, unmount } = await mount({ loadAll: async () => allResp })
    expect(box.querySelector('[data-testid="audit-range"]')!.textContent).toContain('全部时间')
    expect(box.querySelector('.audit-day-head')!.textContent).toContain('今天')
    await click(box.querySelector('[data-testid="audit-scope-all"]'))
    await flush()
    expect(box.querySelector('[data-testid="audit-scope-all"]')!.textContent).toContain('所有会话')
    expect(box.textContent).toContain('当前会话')
    expect(box.querySelector('[data-testid="audit-chat-more"]')!.textContent).toBe('再显示 2 条')
    expect((box.querySelector('[data-testid="audit-search"]') as HTMLInputElement).placeholder).toBe('搜索决定…')
    await unmount()
  })
})
