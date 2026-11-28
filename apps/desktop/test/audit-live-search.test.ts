// BL-229: Permissions → Decisions marks search matches, says when a match is only in the hidden reason/note,
// brings a late match in a long command into view, and follows new decisions live ("All chats" re-reads every few
// seconds; rows that arrive while the panel is open are marked New for a few seconds).
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import type { PermissionAuditAllResponse, PermissionAuditResponse } from '@ode/server'
import { auditKey, focusMatch, freshKeys, freshLabel, hiddenMatch, hits, hlParts, narrowAudit, snippet, type AuditEntry } from '../src/renderer/src/lib/audit-panel'
import { AuditPanel } from '../src/renderer/src/ui/Audit'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN as zh } from '../src/renderer/src/i18n/zh-CN'
import { permReason } from '../src/renderer/src/lib/transcript-text'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date(2026, 10, 1, 12, 0).getTime()
const at = (h: number, m = 0) => new Date(2026, 10, 1, h, m).toISOString()
let n = 0
const e = (o: Partial<AuditEntry>): AuditEntry => ({
  at: at(11),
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
const mine: AuditEntry[] = [
  e({ at: at(9), subject: 'git push --force origin main', reason: 'dangerous command: force push', outcome: 'denied', answer: 'deny', safety: true }),
  e({ at: at(10), subject: 'sudo apt-get install -y jq', outcome: 'denied', answer: 'deny', message: 'use brew instead' }),
  e({ at: at(11), subject: 'cd /p/very/long/path/to/some/nested/package && pnpm run deploy:staging', rule: 'Bash(pnpm run*)', answer: 'always' }),
]
const chatResp = (entries: AuditEntry[]): PermissionAuditResponse => ({ sessionId: 'aaaaaaaa-1', entries, summary: { total: entries.length, allowed: 1, denied: 2, asked: 3, byUser: 3, safety: 1 } })
const allOf = (entries: AuditEntry[]): PermissionAuditAllResponse => ({
  entries,
  summary: { total: entries.length, allowed: 0, denied: 0, asked: 0, byUser: 0, safety: 0 },
  chats: [
    { id: 'aaaaaaaa-1', title: 'Release check', cwd: '/p' },
    { id: 'bbbbbbbb-2', title: 'Nightly jq job', cwd: '/q' },
  ],
})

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
  const base = { data: chatResp(mine), cwd: '/p', onRefresh() {}, sid: 'aaaaaaaa-1', now: NOW }
  const render = (p: Record<string, unknown>) => act(async () => root.render(createElement(AuditPanel, { ...base, ...props, ...p } as never)))
  await render({})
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
  const wait = (ms: number) => act(async () => await new Promise((r) => setTimeout(r, ms)))
  const marks = () => [...box.querySelectorAll('mark.audit-hl')].map((m) => m.textContent)
  return { box, click, type, wait, marks, render, unmount: () => act(async () => root.unmount()) }
}

describe('audit search helpers (BL-229)', () => {
  it('splits text into plain and matching parts, every match, any case', () => {
    expect(hlParts('npm test && NPM run', ' npm ')).toEqual([{ text: 'npm', hit: true }, { text: ' test && ' }, { text: 'NPM', hit: true }, { text: ' run' }])
    expect(hlParts('abc', '')).toEqual([{ text: 'abc' }])
    expect(hlParts('abc', 'x')).toEqual([{ text: 'abc' }])
    expect(hlParts('aaa', 'a').filter((p) => p.hit)).toHaveLength(3)
    expect(hits('Hello', 'ell')).toBe(true)
    expect(hits(undefined, 'x')).toBe(false)
    expect(hits('x', '  ')).toBe(false)
  })
  it('brings a late match in a long one-line field into view', () => {
    const long = 'cd /p/very/long/path/to/some/nested/package && pnpm run deploy:staging'
    expect(focusMatch(long, 'deploy')).toBe('…npm run deploy:staging')
    expect(focusMatch(long, 'cd')).toBe(long)
    expect(focusMatch(long, 'nothing')).toBe(long)
    expect(focusMatch(long, undefined)).toBe(long)
  })
  it('cuts a snippet around the match', () => {
    const text = 'a'.repeat(100) + ' needle ' + 'b'.repeat(100)
    const s = snippet(text, 'needle', 40)
    expect(s.startsWith('…') && s.endsWith('…')).toBe(true)
    expect(s).toContain('needle')
    expect(snippet('  short\n text ', 'text')).toBe('short text')
  })
  it('reports a match only in the hidden reason or note; nothing when the match is visible', () => {
    expect(hiddenMatch(mine[0], 'force push', { reasonText: permReason })).toMatchObject({ field: 'reason' })
    expect(hiddenMatch(mine[0], 'git push')).toBeUndefined() // in the subject
    expect(hiddenMatch(mine[1], 'brew')).toEqual({ field: 'message', text: 'use brew instead' })
    expect(hiddenMatch(mine[2], 'pnpm run*')).toBeUndefined() // the rule is shown
    expect(hiddenMatch(mine[2], '')).toBeUndefined()
    // a zh reason is matched in the words the panel shows
    setLangPref('zh-CN')
    const shown = permReason(mine[1].reason)
    expect(shown).not.toBe(mine[1].reason)
    const word = shown.slice(0, 2)
    expect(narrowAudit(mine, { text: word, reasonText: permReason }).length).toBeGreaterThan(0)
    expect(hiddenMatch(mine[1], word, { reasonText: permReason })).toMatchObject({ field: 'reason' })
  })
  it('finds new decisions only after the first load', () => {
    expect(freshKeys(mine, undefined)).toEqual([])
    const seen = new Set(mine.slice(0, 2).map(auditKey))
    expect(freshKeys(mine, seen)).toEqual([auditKey(mine[2])])
    expect(freshKeys(mine.slice(1), new Set(mine.map(auditKey)))).toEqual([]) // rotation dropped an old one
    expect(freshLabel(1)).toBe('1 new decision')
    expect(freshLabel(3)).toBe('3 new decisions')
  })
  it('has zh for every new string', () => {
    for (const k of ['{n} new decision', '{n} new decisions', 'Live', 'Updates by itself every few seconds while this panel is open', 'Matched in reason', 'Matched in your note', 'New', 'Show the new decisions']) expect(zh[k as keyof typeof zh], k).toBeTruthy()
  })
})

describe('AuditPanel search highlights (BL-229)', () => {
  it('marks matches in the subject, tool, rule and chat names; nothing without a search', async () => {
    const m = await mount()
    expect(m.marks()).toEqual([])
    await m.type('jq')
    expect(m.marks()).toEqual(['jq'])
    expect(m.box.querySelector('.audit-subject mark')).toBeTruthy()
    await m.type('PNPM RUN')
    expect(m.marks()).toEqual(['pnpm run', 'pnpm run']) // subject + rule
    // the long subject starts near the match
    expect(m.box.querySelector('.audit-subject')!.textContent).toBe('…kage && pnpm run deploy:staging')
    await m.type('')
    expect(m.marks()).toEqual([])
    await m.unmount()
  })
  it('shows "Matched in reason / your note" only when the match is hidden, and marks the reason when opened', async () => {
    const m = await mount()
    await m.type('force push')
    const line = m.box.querySelectorAll('[data-testid="audit-match"]')
    expect(line).toHaveLength(1)
    expect(line[0].getAttribute('data-field')).toBe('reason')
    expect(line[0].textContent).toContain('Matched in reason')
    expect(line[0].querySelector('mark')!.textContent!.toLowerCase()).toBe('force push')
    await m.type('brew')
    expect(m.box.querySelector('[data-testid="audit-match"]')!.textContent).toContain('Matched in your note')
    // opening the row shows the full note (marked) and drops the extra line
    await m.click(m.box.querySelector('.audit-row .audit-head'))
    expect(m.box.querySelector('[data-testid="audit-match"]')).toBeNull()
    expect(m.box.querySelector('.audit-msg mark')!.textContent).toBe('brew')
    await m.type('git')
    expect(m.box.querySelector('[data-testid="audit-match"]')).toBeNull()
    await m.unmount()
  })
  it('marks the chat name in All chats', async () => {
    const other = e({ sessionId: 'bbbbbbbb-2', at: at(11, 30), subject: 'echo hi' })
    const m = await mount({ loadAll: async () => allOf([...mine, other]), pollMs: 0 })
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.wait(0)
    await m.type('nightly')
    expect(m.box.querySelector('.audit-chat-title mark')!.textContent).toBe('Nightly')
    await m.unmount()
  })
})

describe('AuditPanel live updates (BL-229)', () => {
  it('All chats re-reads by itself, marks new rows New, shows "1 new decision", then lets the mark fade', async () => {
    let entries = [...mine]
    let calls = 0
    const m = await mount({ loadAll: async () => (calls++, allOf(entries)), pollMs: 40, freshMs: 200 })
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.wait(10)
    expect(m.box.querySelector('[data-testid="audit-live"]')).toBeTruthy()
    expect(m.box.querySelectorAll('.audit-row.fresh')).toHaveLength(0) // the first load is not "new"
    const before = calls
    entries = [...mine, e({ sessionId: 'bbbbbbbb-2', at: at(11, 50), subject: 'docker compose down -v', outcome: 'denied', answer: 'deny' })]
    await m.wait(120)
    expect(calls).toBeGreaterThan(before)
    const fresh = m.box.querySelectorAll('.audit-row.fresh')
    expect(fresh).toHaveLength(1)
    expect(fresh[0].textContent).toContain('docker compose down -v')
    expect(fresh[0].querySelector('.audit-new')!.textContent).toBe('New')
    expect(m.box.querySelector('[data-testid="audit-fresh"]')!.textContent).toBe('1 new decision')
    // more polls with the same list keep the mark until it times out
    await m.wait(300)
    expect(m.box.querySelectorAll('.audit-row.fresh')).toHaveLength(0)
    expect(m.box.querySelector('[data-testid="audit-fresh"]')).toBeNull()
    expect(m.box.textContent).toContain('docker compose down -v')
    await m.unmount()
  })
  it('a failed background poll keeps the list; no polling in This chat or when the window is hidden', async () => {
    let fail = false
    let calls = 0
    const m = await mount({ loadAll: async () => (calls++, fail ? Promise.reject(new Error('offline')) : allOf(mine)), pollMs: 30 })
    await m.wait(100)
    expect(calls).toBe(0) // This chat: no polling
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.wait(10)
    fail = true
    await m.wait(100)
    expect(m.box.textContent).not.toContain('offline')
    expect(m.box.querySelectorAll('.audit-row').length).toBe(mine.length)
    const vis = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    const c = calls
    await m.wait(100)
    expect(calls).toBe(c)
    delete (document as any).visibilityState
    if (vis) Object.defineProperty(Document.prototype, 'visibilityState', vis)
    await m.unmount()
  })
  it('This chat marks a decision that arrives while open (not on first load, not after switching views)', async () => {
    const m = await mount({ loadAll: async () => allOf(mine), pollMs: 0 })
    expect(m.box.querySelectorAll('.audit-row.fresh')).toHaveLength(0)
    const next = [...mine, e({ at: at(11, 55), subject: 'rm -rf dist' })]
    await m.render({ data: chatResp(next) })
    expect(m.box.querySelectorAll('.audit-row.fresh')).toHaveLength(1)
    expect(m.box.querySelector('.audit-row.fresh')!.textContent).toContain('rm -rf dist')
    // a search that hides it also hides the "new" pill
    await m.type('jq')
    expect(m.box.querySelector('[data-testid="audit-fresh"]')).toBeNull()
    await m.unmount()
  })
  it('zh: the pill and the live label', async () => {
    setLangPref('zh-CN')
    let entries = [...mine]
    const m = await mount({ loadAll: async () => allOf(entries), pollMs: 30, freshMs: 1000 })
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.wait(10)
    expect(m.box.querySelector('[data-testid="audit-live"]')!.textContent).toBe('实时')
    entries = [...mine, e({ at: at(11, 58), subject: 'ls' })]
    await m.wait(80)
    expect(m.box.querySelector('[data-testid="audit-fresh"]')!.textContent).toBe('1 个新决定')
    await m.unmount()
  })
})
