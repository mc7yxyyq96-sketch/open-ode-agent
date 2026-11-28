// BL-237: Permissions → Decisions remembers what each view (This chat per chat id, All chats) already showed, so a
// reload that brings older history, or switching chats with the panel open, doesn't mark every row "New"; coming back
// to a chat marks only the decisions that arrived since you last looked at it.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import type { PermissionAuditAllResponse, PermissionAuditResponse } from '@ode/server'
import { AUDIT_FRESH_SLACK_MS, auditKey, auditSeen, auditViewKey, freshSince, type AuditEntry } from '../src/renderer/src/lib/audit-panel'
import { AuditPanel } from '../src/renderer/src/ui/Audit'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date(2026, 10, 1, 12, 0).getTime()
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString()
let n = 0
const e = (o: Partial<AuditEntry>): AuditEntry => ({
  at: at(1, 11),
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
const A = 'aaaaaaaa-1'
const B = 'bbbbbbbb-2'
const today = [e({ at: at(1, 9), subject: 'sudo apt-get install -y jq' }), e({ at: at(1, 10), subject: 'rm -rf build' }), e({ at: at(1, 11), subject: 'npm test' })]
const history = Array.from({ length: 12 }, (_, i) => e({ at: new Date(2026, 9, 31 - (i % 3), 8 + i).toISOString(), subject: `git status ${i}` }))
const bToday = [e({ sessionId: B, at: at(1, 9, 30), subject: 'docker ps' }), e({ sessionId: B, at: at(1, 10, 30), subject: 'pnpm lint' })]
const chatResp = (sessionId: string, entries: AuditEntry[]): PermissionAuditResponse => ({ sessionId, entries, summary: { total: entries.length, allowed: entries.length, denied: 0, asked: entries.length, byUser: entries.length, safety: 0 } })
const allOf = (entries: AuditEntry[]): PermissionAuditAllResponse => ({
  entries,
  summary: { total: entries.length, allowed: 0, denied: 0, asked: 0, byUser: 0, safety: 0 },
  chats: [
    { id: A, title: 'Release check', cwd: '/p' },
    { id: B, title: 'Nightly jq job', cwd: '/q' },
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
  const base = { data: chatResp(A, today), cwd: '/p', onRefresh() {}, sid: A, now: NOW, pollMs: 0, freshMs: 5000 }
  const render = (p: Record<string, unknown>) => act(async () => root.render(createElement(AuditPanel, { ...base, ...props, ...p } as never)))
  await render({})
  const click = (el: Element | null) => {
    expect(el).toBeTruthy()
    return act(async () => void (el as HTMLElement).click())
  }
  const wait = (ms: number) => act(async () => await new Promise((r) => setTimeout(r, ms)))
  const fresh = () => [...box.querySelectorAll('.audit-row.fresh')].map((r) => r.querySelector('.audit-subj, code')?.textContent ?? r.textContent ?? '')
  return { box, click, wait, render, fresh, unmount: () => act(async () => root.unmount()) }
}

describe('freshSince (BL-237)', () => {
  it('nothing on a first look; unseen and recent decisions only after that', () => {
    expect(freshSince(today, undefined)).toEqual([])
    const prev = auditSeen(today.slice(0, 2))
    expect(prev.newest).toBe(Date.parse(today[1].at))
    expect(freshSince(today, prev)).toEqual([auditKey(today[2])])
  })
  it('older history that turns up is not new; a writer up to a minute late still is', () => {
    const prev = auditSeen(today)
    const late = e({ at: new Date(Date.parse(today[2].at) - AUDIT_FRESH_SLACK_MS + 1000).toISOString(), subject: 'late writer' })
    const tooOld = e({ at: new Date(Date.parse(today[2].at) - AUDIT_FRESH_SLACK_MS - 1000).toISOString(), subject: 'backfill' })
    expect(freshSince([...history, tooOld, late, ...today], prev)).toEqual([auditKey(late)])
  })
  it('a view that showed nothing before treats every decision that arrives as new', () => {
    const prev = auditSeen([])
    expect(prev.newest).toBe(-Infinity)
    expect(freshSince(bToday, prev)).toHaveLength(2)
  })
  it('one memory per view', () => {
    expect(auditViewKey('all', A)).toBe('all')
    expect(auditViewKey('chat', A)).toBe(`chat:${A}`)
    expect(auditViewKey('chat', B)).not.toBe(auditViewKey('chat', A))
  })
})

describe('Audit panel "New" marks per view (BL-237)', () => {
  it('a reload that brings older history marks nothing; a decision that really arrives is New', async () => {
    const m = await mount()
    expect(m.fresh()).toHaveLength(0)
    await m.render({ data: chatResp(A, [...history, ...today]) })
    expect(m.fresh()).toHaveLength(0)
    expect(m.box.querySelector('[data-testid="audit-fresh"]')).toBeNull()
    const arrived = e({ at: at(1, 11, 50), subject: 'docker compose down -v' })
    await m.render({ data: chatResp(A, [...history, ...today, arrived]) })
    expect(m.fresh()).toHaveLength(1)
    expect(m.box.querySelector('.audit-row.fresh')!.textContent).toContain('docker compose down -v')
    expect(m.box.querySelector('[data-testid="audit-fresh"]')!.textContent).toBe('1 new decision')
    await m.unmount()
  })
  it('switching chats with the panel open marks nothing; coming back marks only what arrived meanwhile', async () => {
    const m = await mount()
    // the parent drops the old chat's list while the new one loads
    await m.render({ sid: B, data: undefined })
    await m.render({ sid: B, data: chatResp(B, bToday) })
    expect(m.box.querySelectorAll('.audit-row')).toHaveLength(2)
    expect(m.fresh()).toHaveLength(0)
    // a list that lags the switch by one render (still chat A's) is ignored for chat B
    await m.render({ sid: B, data: chatResp(A, today) })
    expect(m.fresh()).toHaveLength(0)
    await m.render({ sid: B, data: chatResp(B, bToday) })
    const arrived = e({ at: at(1, 11, 45), subject: 'rm -rf dist' })
    await m.render({ sid: A, data: chatResp(A, [...today, arrived]) })
    expect(m.fresh()).toHaveLength(1)
    expect(m.box.querySelector('.audit-row.fresh')!.textContent).toContain('rm -rf dist')
    await m.render({ sid: B, data: chatResp(B, bToday) })
    expect(m.fresh()).toHaveLength(0) // no marks carried over from chat A
    await m.unmount()
  })
  it('the first visit to a chat is never New, even when it has decisions the other chat never had', async () => {
    const m = await mount()
    await m.render({ sid: B, data: chatResp(B, [...bToday, e({ sessionId: B, at: at(1, 11, 59), subject: 'just now' })]) })
    expect(m.fresh()).toHaveLength(0)
    await m.unmount()
  })
  it('All chats keeps its own memory: back from This chat, only decisions newer than what it showed are New', async () => {
    let entries = [...today, ...bToday]
    const m = await mount({ loadAll: async () => allOf(entries) })
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.wait(10)
    expect(m.fresh()).toHaveLength(0)
    await m.click(m.box.querySelector('[data-testid="audit-scope-chat"]'))
    entries = [...history, ...today, ...bToday, e({ sessionId: B, at: at(1, 11, 58), subject: 'helm upgrade' })]
    await m.click(m.box.querySelector('[data-testid="audit-scope-all"]'))
    await m.wait(10)
    expect(m.fresh()).toHaveLength(1)
    expect(m.box.querySelector('.audit-row.fresh')!.textContent).toContain('helm upgrade')
    // and This chat, unchanged since it was shown, has nothing New
    await m.click(m.box.querySelector('[data-testid="audit-scope-chat"]'))
    expect(m.fresh()).toHaveLength(0)
    await m.unmount()
  })
})
