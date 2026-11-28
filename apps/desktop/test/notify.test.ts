import { describe, expect, it } from 'vitest'
import type { ActivityEvent } from '@ode/server'
import {
  DEFAULT_NOTIFY,
  badgeCount,
  badgeTitle,
  chimeFor,
  chimeNotes,
  durationLabel,
  inboxApply,
  inboxClear,
  inboxOpen,
  inboxReadAll,
  noticeKind,
  parseNotifySettings,
  sessionMarks,
  systemNotice,
  waitingList,
  type InboxItem,
} from '../src/renderer/src/lib/notify'

// BL-084: notification decisions, the inbox reducer, badges and settings.

const base = { sessionId: 'b', title: 'Check the refund path', cwd: '/w/shop', at: '2026-10-29T17:00:00.000Z' }
const wait = (over: Partial<Extract<ActivityEvent, { kind: 'waiting' }>> = {}): ActivityEvent => ({ ...base, kind: 'waiting', attention: 'approval', requestId: 'r1', text: 'Run: npm test', ...over })
const done = (over: Partial<Extract<ActivityEvent, { kind: 'turn.done' }>> = {}): ActivityEvent => ({ ...base, kind: 'turn.done', reason: 'stop', durationMs: 84_000, summary: 'All 12 tests pass.', ...over })
const away = { viewing: 'a', focused: true }
const bg = { viewing: 'b', focused: false }
const here = { viewing: 'b', focused: true }
const name = (cwd: string) => cwd.split('/').pop()!

describe('settings', () => {
  it('defaults on garbage and fills missing keys', () => {
    expect(parseNotifySettings(null)).toEqual(DEFAULT_NOTIFY)
    expect(parseNotifySettings('{nope')).toEqual(DEFAULT_NOTIFY)
    expect(parseNotifySettings('[1]')).toEqual(DEFAULT_NOTIFY)
    expect(parseNotifySettings('{"done":false,"when":"away","volume":7,"sound":"yes"}')).toEqual({ ...DEFAULT_NOTIFY, done: false, when: 'away', volume: 1 })
    expect(parseNotifySettings('{"volume":-1,"when":"x"}')).toMatchObject({ volume: 0, when: 'background' })
  })
})

describe('noticeKind', () => {
  it('only tells what the user did not cause', () => {
    expect(noticeKind(wait())).toBe('approval')
    expect(noticeKind(wait({ attention: 'question' }))).toBe('question')
    expect(noticeKind(done())).toBe('done')
    expect(noticeKind(done({ reason: 'error' }))).toBe('failed')
    expect(noticeKind(done({ reason: 'max_steps' }))).toBe('failed')
    expect(noticeKind(done({ reason: 'loop' }))).toBe('failed')
    expect(noticeKind(done({ reason: 'aborted' }))).toBeUndefined()
    expect(noticeKind(done({ reason: 'blocked' }))).toBeUndefined()
    expect(noticeKind({ ...base, kind: 'turn.start' })).toBeUndefined()
  })
})

describe('inbox', () => {
  it('records a request, resolves it on resume, and records the finish', () => {
    let items = inboxApply([], wait(), away)
    expect(items).toMatchObject([{ id: 'w:r1', kind: 'approval', requestId: 'r1', read: false, text: 'Run: npm test', title: 'Check the refund path' }])
    items = inboxApply(items, { ...base, kind: 'resumed', requestId: 'r1' }, away)
    expect(items[0]).toMatchObject({ resolved: true, read: true })
    items = inboxApply(items, done(), away)
    expect(items.map((i) => i.kind)).toEqual(['done', 'approval'])
    expect(items[0]).toMatchObject({ text: 'All 12 tests pass.', durationMs: 84_000, read: false })
  })
  it('skips finishes you watched but keeps requests (read) for their text', () => {
    expect(inboxApply([], done(), here)).toEqual([])
    expect(inboxApply([], wait(), here)[0]).toMatchObject({ read: true, requestId: 'r1' })
    expect(inboxApply([], done(), bg)).toHaveLength(1) // unfocused window: you didn't see it
  })
  it('a finished turn resolves leftover requests; a newer unread finish replaces the older one', () => {
    let items = inboxApply([], wait(), away)
    items = inboxApply(items, done({ reason: 'error', error: 'boom', at: 't1' }), away)
    expect(items.find((i) => i.requestId)?.resolved).toBe(true)
    expect(items[0]).toMatchObject({ kind: 'failed', text: 'Failed: boom' })
    items = inboxApply(items, done({ at: 't2' }), away)
    expect(items.filter((i) => !i.requestId).map((i) => i.kind)).toEqual(['done'])
  })
  it('opening a session reads its finishes; read-all and clear', () => {
    let items = inboxApply(inboxApply([], wait(), away), done(), away)
    items = inboxApply(items, done({ sessionId: 'c', at: 't3' }), away)
    items = inboxOpen(items, 'b')
    expect(items.filter((i) => i.sessionId === 'b' && !i.requestId).every((i) => i.read)).toBe(true)
    expect(items.find((i) => i.sessionId === 'c')!.read).toBe(false)
    expect(inboxReadAll(items).every((i) => i.read)).toBe(true)
    const open = inboxApply([], wait({ requestId: 'r9' }), away)
    expect(inboxClear([...open, ...items.filter((i) => !i.requestId)])).toEqual(open)
  })
  it('caps the history', () => {
    let items: InboxItem[] = []
    for (let n = 0; n < 70; n++) items = inboxApply(items, done({ sessionId: `s${n}`, at: `t${n}` }), away)
    expect(items).toHaveLength(50)
    expect(items[0].sessionId).toBe('s69')
  })
})

describe('badges and marks', () => {
  const sessions = [
    { id: 'a', title: 'Run the test suite', cwd: '/w/shop' },
    { id: 'b', title: 'Check the refund path', cwd: '/w/shop', attention: 'approval' as const },
  ]
  it('waiting sessions get the recorded request text', () => {
    const items = inboxApply([], wait(), away)
    expect(waitingList(sessions, items)).toEqual([{ sessionId: 'b', title: 'Check the refund path', cwd: '/w/shop', kind: 'approval', text: 'Run: npm test', at: base.at }])
    expect(waitingList(sessions, [])[0].text).toBeUndefined()
  })
  it('counts waiting sessions off screen plus unread finishes', () => {
    const items = inboxApply(inboxApply([], wait(), away), done({ sessionId: 'c', at: 't' }), away)
    const w = waitingList(sessions, items)
    expect(badgeCount(items, w, 'a')).toBe(2)
    expect(badgeCount(items, w, 'b')).toBe(1)
    expect(badgeCount(inboxReadAll(items), w, 'a')).toBe(1)
  })
  it('marks unread finishes, failed wins', () => {
    const items = [...inboxApply([], done({ sessionId: 'c', reason: 'error' }), away), ...inboxApply([], done({ sessionId: 'c', at: 'x' }), away), ...inboxApply([], done({ sessionId: 'd' }), away)]
    expect(Object.fromEntries(sessionMarks(items))).toEqual({ c: 'failed', d: 'done' })
    expect(sessionMarks(inboxReadAll(items)).size).toBe(0)
  })
  it('window title badge', () => {
    expect(badgeTitle('Agent', 2, false)).toBe('(2) Agent')
    expect(badgeTitle('● (2) Agent', 0, true)).toBe('● Agent')
    expect(badgeTitle('(3) Agent', 1, true)).toBe('● (1) Agent')
  })
})

describe('system notifications', () => {
  it('only in the background by default', () => {
    expect(systemNotice(wait(), DEFAULT_NOTIFY, bg, name)).toEqual({ sessionId: 'b', kind: 'approval', title: 'Approval needed — Check the refund path · shop', body: 'Run: npm test', tag: 'r1' }) // INV-7i: the request id, so the notice can be withdrawn
    expect(systemNotice(wait(), DEFAULT_NOTIFY, away, name)).toBeNull()
    expect(systemNotice(wait(), { ...DEFAULT_NOTIFY, when: 'away' }, away, name)).not.toBeNull()
    expect(systemNotice(wait(), { ...DEFAULT_NOTIFY, when: 'away' }, here, name)).toBeNull()
  })
  it('respects the toggles and adds duration to finishes', () => {
    expect(systemNotice(done(), { ...DEFAULT_NOTIFY, done: false }, bg, name)).toBeNull()
    expect(systemNotice(done(), { ...DEFAULT_NOTIFY, enabled: false }, bg, name)).toBeNull()
    expect(systemNotice(done(), DEFAULT_NOTIFY, bg, name)!.body).toBe('All 12 tests pass. (1m 24s)')
    expect(systemNotice(done({ reason: 'aborted' }), DEFAULT_NOTIFY, bg, name)).toBeNull()
    expect(systemNotice(wait({ attention: 'question', agent: 'explore', text: 'Which DB?' }), DEFAULT_NOTIFY, bg, name)).toMatchObject({ title: 'Question for you — Check the refund path · shop', body: '[explore] Which DB?' })
    expect(systemNotice(done({ summary: 'x'.repeat(400) }), DEFAULT_NOTIFY, bg, name)!.body.length).toBe(220)
  })
  it('chimes for other sessions even when focused, never for a finish you watched', () => {
    expect(chimeFor(done(), DEFAULT_NOTIFY, away)).toBe('done')
    expect(chimeFor(done(), DEFAULT_NOTIFY, here)).toBeNull()
    expect(chimeFor(wait(), DEFAULT_NOTIFY, here)).toBe('attention')
    expect(chimeFor(done({ reason: 'error' }), DEFAULT_NOTIFY, away)).toBe('error')
    expect(chimeFor(done(), { ...DEFAULT_NOTIFY, sound: false }, away)).toBeNull()
    expect(chimeFor(done(), { ...DEFAULT_NOTIFY, volume: 0 }, away)).toBeNull()
  })
  it('chimes are short and distinct', () => {
    const all = (['done', 'attention', 'error'] as const).map(chimeNotes)
    for (const notes of all) expect(Math.max(...notes.map(([, s, l]) => s + l))).toBeLessThan(0.8)
    expect(new Set(all.map((n) => JSON.stringify(n))).size).toBe(3)
  })
  it('durations', () => {
    expect(durationLabel(4_200)).toBe('4s')
    expect(durationLabel(84_000)).toBe('1m 24s')
    expect(durationLabel(3_725_000)).toBe('1h 02m')
  })
})

import { badgeValue, parseNotifyRequest } from '../src/shared/notify'
describe('notify IPC payload', () => {
  it('validates what the renderer sends', () => {
    expect(parseNotifyRequest(null)).toBeNull()
    expect(parseNotifyRequest({ title: '  ' })).toBeNull()
    expect(parseNotifyRequest({ title: 'Finished —\n  a', body: 7, sessionId: '../x y' })).toEqual({ title: 'Finished — a', body: '', silent: true })
    expect(parseNotifyRequest({ title: 't', body: 'b'.repeat(500), sessionId: 's_1-a', silent: false })).toMatchObject({ sessionId: 's_1-a', silent: false })
    expect(parseNotifyRequest({ title: 't', body: 'b'.repeat(500) })!.body).toHaveLength(400)
  })
  it('badge values', () => {
    expect([badgeValue(3.7), badgeValue(-1), badgeValue('2'), badgeValue(NaN), badgeValue(500)]).toEqual([3, 0, 0, 0, 99])
  })
})
