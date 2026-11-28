// @vitest-environment jsdom
// BL-204: per-chat memory / lessons switches work while the agent works, and the chat row that says
// the switch reached the agent at its next step (`learning.switched`).
import { applyEvent, emptyState } from '@ode/client'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { _resetLocale, t } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { lastSwitchedId, learningSwitchedDetail, learningSwitchedHead, learningSwitchedState, switchTimingNote, type LearningSwitchedItem } from '../src/renderer/src/lib/learning-switch'
import { LearningSwitchedNote } from '../src/renderer/src/ui/Memory'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = '')))

const ev = (o: Partial<LearningSwitchedItem> = {}) => ({ type: 'learning.switched', memory: false, experience: false, changed: ['memory'], memories: 2, lessons: 1, ...o }) as never
const row = (o: Partial<LearningSwitchedItem> = {}): LearningSwitchedItem => ({ kind: 'learning-switched', id: 'ls1', memory: false, experience: false, changed: ['memory'], memories: 2, lessons: 1, ...o })

describe('the reducer', () => {
  it('adds one row, ignores events that changed nothing, folds back-to-back switches', () => {
    let s = emptyState()
    s = applyEvent(s, ev({ changed: [] }))
    expect(s.items).toHaveLength(0)
    s = applyEvent(s, ev())
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ kind: 'learning-switched', memory: false, changed: ['memory'] })
    s = applyEvent(s, ev({ memory: true, experience: true, changed: ['experience'] }))
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ memory: true, experience: true, changed: ['memory', 'experience'] })
    // something in between: a new row
    s = applyEvent(s, { type: 'message.delta', delta: 'ok', text: 'ok' } as never)
    s = applyEvent(s, ev({ memory: true, experience: false, changed: ['experience'] }))
    expect(s.items.filter((x) => x.kind === 'learning-switched')).toHaveLength(2)
    expect(lastSwitchedId(s.items)).toBe(s.items[s.items.length - 1]!.id)
    expect(lastSwitchedId([])).toBeUndefined()
  })
})

describe('texts', () => {
  it('the timing note under the switch', () => {
    expect(switchTimingNote(undefined)).toBe('')
    expect(switchTimingNote({ busy: false })).toBe('')
    expect(switchTimingNote({ busy: true })).toBe('Changes apply from the agent’s next step.')
    expect(switchTimingNote({ busy: true, learningPending: true })).toBe('Switching at the agent’s next step…')
  })
  it('head and detail per part', () => {
    expect(learningSwitchedHead(row())).toBe('Memory off for this chat from this step')
    expect(learningSwitchedDetail(row())).toContain('Nothing is deleted.')
    expect(learningSwitchedHead(row({ memory: true, experience: true }))).toBe('Memory back on for this chat from this step')
    expect(learningSwitchedDetail(row({ memory: true, experience: true }))).toBe('2 memories · 1 lesson in use; it can remember new things again.')
    expect(learningSwitchedDetail(row({ memory: true, experience: false, memories: 1 }))).toBe('1 memory in use; lessons stay off for this chat.')
    expect(learningSwitchedDetail(row({ memory: true, experience: true, memories: 0, lessons: 0 }))).toContain('No saved memories or lessons')
    const ex = row({ memory: true, experience: false, changed: ['experience'] })
    expect(learningSwitchedHead(ex)).toBe('Lessons off for this chat from this step')
    expect(learningSwitchedDetail(ex)).toBe('Approved lessons are left out and it won’t propose new ones here. 2 memories still in use.')
    expect(learningSwitchedDetail({ ...ex, memories: 0 })).toBe('Approved lessons are left out and it won’t propose new ones here.')
    expect(learningSwitchedHead({ ...ex, experience: true })).toBe('Lessons back on for this chat from this step')
    expect(learningSwitchedDetail({ ...ex, experience: true, lessons: 3 })).toBe('3 lessons in use; it can propose new ones again.')
    expect(learningSwitchedDetail({ ...ex, experience: true, lessons: 0 })).toContain('No approved lessons apply here yet')
  })
  it('turn back only on the last row that still matches; says when it changed since', () => {
    expect(learningSwitchedState(row(), { memory: false, experience: false }, true).action).toEqual({ label: 'Turn memory back on', value: true })
    expect(learningSwitchedState(row({ memory: true }), { memory: true }, true).action!.label).toBe('Turn memory off again')
    expect(learningSwitchedState(row(), { memory: false }, false)).toEqual({})
    expect(learningSwitchedState(row(), undefined, true)).toEqual({})
    expect(learningSwitchedState(row(), { memory: true }, true)).toEqual({ since: 'Turned back on since' })
    expect(learningSwitchedState(row(), { memory: true, learningPending: true }, true).since).toBe('Switching back at the next step…')
    expect(learningSwitchedState(row({ memory: true }), { memory: false }, true).since).toBe('Turned off again since')
    const ex = row({ memory: true, experience: false, changed: ['experience'] })
    expect(learningSwitchedState(ex, { memory: true, experience: false }, true).action).toEqual({ label: 'Turn lessons back on', value: true })
    // lessons can't come back while memory is off here
    expect(learningSwitchedState(ex, { memory: false, experience: false }, true).action).toBeUndefined()
  })
})

describe('the chat row (desktop)', () => {
  it('renders head, detail, foot, a turn-back button and the settings link', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const onSet = vi.fn(async () => {})
    const onOpen = vi.fn()
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => createRoot(el).render(createElement(LearningSwitchedNote, { item: row(), now: { memory: false, experience: false, busy: true }, last: true, onSet, onOpen })))
    const n = el.querySelector('[data-testid="learn-switched"]') as HTMLElement
    expect(n.dataset.part).toBe('memory')
    expect(n.dataset.on).toBe('false')
    expect(n.getAttribute('role')).toBe('status')
    expect(n.textContent).toContain('Memory off for this chat from this step')
    expect(n.textContent).toContain('it didn’t wait for the next message')
    await act(async () => (n.querySelector('.learn-switched-undo') as HTMLElement).click())
    expect(onSet).toHaveBeenCalledWith('memory', true)
    await act(async () => ([...n.querySelectorAll('button')].find((b) => b.textContent === 'Memory settings') as HTMLElement).click())
    expect(onOpen).toHaveBeenCalledWith('memory')
  })
  it('an error from turning back shows in the row', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const onSet = vi.fn(async () => {
      throw new Error('nope')
    })
    await act(async () => createRoot(el).render(createElement(LearningSwitchedNote, { item: row(), now: { memory: false }, last: true, onSet, onOpen: vi.fn() })))
    await act(async () => (el.querySelector('.learn-switched-undo') as HTMLElement).click())
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('nope')
  })
  it('an older or since-changed row has no button', () => {
    const h = renderToStaticMarkup(createElement(LearningSwitchedNote, { item: row(), now: { memory: true }, last: true, onSet: async () => {}, onOpen: () => {} }))
    expect(h).toContain('Turned back on since')
    expect(h).not.toContain('learn-switched-undo')
  })
})

describe('the app wiring (desktop)', () => {
  const src = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src', f), 'utf8')
  it('the switches are no longer locked by the running turn and show when the change lands', () => {
    const mem = src('ui/Memory.tsx')
    const exp = src('ui/Experience.tsx')
    expect(mem).not.toContain('Changes wait until the current turn ends.')
    expect(exp).not.toContain('Changes wait until the current turn ends.')
    expect(mem).toContain('data-testid="mem-session-timing"')
    expect(exp).toContain('data-testid="exp-session-timing"')
    const app = src('App.tsx') + src('ui/app-chat-items.tsx')
    expect(app).toContain("case 'learning-switched'")
    expect(app).toContain('learningPending: e.learningPending')
    expect(app).toContain('learningPending: detail.learningPending')
  })
})


describe('zh (BL-204)', () => {
  it('every new desktop string has a translation', () => {
    for (const k of [
      'Switching at the agent’s next step…',
      'Changes apply from the agent’s next step.',
      'Memory back on for this chat from this step',
      'Memory off for this chat from this step',
      'Lessons back on for this chat from this step',
      'Lessons off for this chat from this step',
      '{n} lesson',
      '{n} lessons',
      'Saved memories and lessons are left out and nothing new is saved. Nothing is deleted.',
      'No saved memories or lessons apply here yet; it can remember new things again.',
      '{mems} · {less} in use; it can remember new things again.',
      '{mems} in use; lessons stay off for this chat.',
      'Approved lessons are left out and it won’t propose new ones here. {mems} still in use.',
      'Approved lessons are left out and it won’t propose new ones here.',
      '{less} in use; it can propose new ones again.',
      'No approved lessons apply here yet; it can propose new ones again.',
      'It switched from its next step; it didn’t wait for the next message.',
      'Switching back at the next step…',
      'Turned off again since',
      'Turned back on since',
      'Turn memory off again',
      'Turn memory back on',
      'Turn lessons off again',
      'Turn lessons back on',
      'Memory settings',
      'Lesson settings',
    ])
      expect(ZH_CN[k], k).toBeTruthy()
    _resetLocale({ pref: 'zh-CN' })
    expect(t('Changes apply from the agent’s next step.')).toBe('更改从智能体的下一步起生效。')
  })
})
