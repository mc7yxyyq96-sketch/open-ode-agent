// BL-195: the Memories tab's "This chat" row says what happens to lessons (they need memory) and links to them
// @vitest-environment jsdom
import type { MemoryResponse, PastChatsResponse } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { sessionLessonsNote } from '../src/renderer/src/lib/memory'
import { MemoryPage } from '../src/renderer/src/ui/Memory'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0)
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const CWD = '/w/shop'
async function render(el: any) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(el))
  await act(async () => {})
  const $ = (s: string) => box.querySelector(s) as HTMLElement | null
  const click = async (e: HTMLElement | null) => {
    await act(async () => void e!.click())
    await act(async () => {})
  }
  return { box, $, click, root, act }
}
function fakeClient() {
  const mem = (): MemoryResponse => ({ enabled: true, autoLearn: true, pastChats: true, memories: [], candidates: [], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse
  return {
    memory: vi.fn(async () => mem()),
    pastChats: vi.fn(async (): Promise<PastChatsResponse> => ({ enabled: true, hits: [], terms: [], scope: 'here', widened: false, partial: false, counts: { searchable: 0, here: 0, private: 0, memoryOff: 0, keptOut: 0 }, keptOut: [] }) as any),
    // the Experience tab: never answers (only the tab switch is checked here)
    experience: vi.fn(() => new Promise(() => {})),
  }
}

describe('sessionLessonsNote (BL-195)', () => {
  it('memory off here: lessons are off too; memory on with lessons on: they go off with it; else nothing', () => {
    expect(sessionLessonsNote(false, false)).toEqual({ text: 'Lessons are off here too while memory is off.', tone: 'off' })
    expect(sessionLessonsNote(false, undefined)?.tone).toBe('off')
    expect(sessionLessonsNote(true, true)).toEqual({ text: 'Turning memory off here turns lessons off too.', tone: 'with' })
    expect(sessionLessonsNote(true, false)).toBeNull()
    expect(sessionLessonsNote(true, undefined)).toBeNull()
  })
  it('speaks Chinese', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(sessionLessonsNote(false, false)!.text).toBe('记忆关着时，这里的经验也是关的。')
    expect(sessionLessonsNote(true, true)!.text).toBe('在这里关掉记忆，经验也会一起关掉。')
    for (const k of ['Lessons are off here too while memory is off.', 'Turning memory off here turns lessons off too.', 'Lessons for this chat']) expect(ZH_CN[k]).toBeTruthy()
  })
})

describe('Memories tab: "This chat" mentions lessons (BL-195)', () => {
  it('memory on with lessons on: says they go off together; the link opens the Experience tab', async () => {
    const client = fakeClient()
    const u = await render(createElement(MemoryPage, { client: client as any, cwd: CWD, onClose: vi.fn(), session: { id: 's1', memory: true, busy: false, experience: true }, onSessionMemory: vi.fn(async () => {}), onSessionLessons: vi.fn(async () => {}) } as any))
    const line = u.$('[data-testid="mem-session"] [data-testid="mem-session-lessons"]')!
    expect(line.getAttribute('data-tone')).toBe('with')
    expect(line.textContent).toContain('Turning memory off here turns lessons off too.')
    expect(line.querySelector('svg')).toBeTruthy()
    await u.click(line.querySelector('button'))
    expect(u.$('[role="tab"][data-tab="experience"]')!.getAttribute('aria-selected')).toBe('true')
    expect(client.experience).toHaveBeenCalled()
  })
  it('a memory-off chat says lessons are off too; lessons off with memory on says nothing extra', async () => {
    let u = await render(createElement(MemoryPage, { client: fakeClient() as any, cwd: CWD, onClose: vi.fn(), session: { id: 's2', memory: false, memoryOverride: false, busy: false, experience: false, experienceBlockedByMemory: true }, onSessionMemory: vi.fn(async () => {}) } as any))
    const line = u.$('[data-testid="mem-session-lessons"]')!
    expect(line.getAttribute('data-tone')).toBe('off')
    expect(line.textContent).toContain('Lessons are off here too while memory is off.')
    expect(line.textContent).toContain('Lessons for this chat')
    await u.act(async () => u.root.unmount())
    document.body.innerHTML = ''
    u = await render(createElement(MemoryPage, { client: fakeClient() as any, cwd: CWD, onClose: vi.fn(), session: { id: 's3', memory: true, busy: false, experience: false, experienceOverride: false }, onSessionMemory: vi.fn(async () => {}) } as any))
    expect(u.$('[data-testid="mem-session"]')).toBeTruthy()
    expect(u.$('[data-testid="mem-session-lessons"]')).toBeNull()
  })
})
