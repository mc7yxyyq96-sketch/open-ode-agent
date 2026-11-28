// BL-191: lessons (experience) per chat in the desktop app — the composer chip mark, the chat ⋯ menu entry,
// "This chat" under Settings → Memory → Experience, and the palette label
// @vitest-environment jsdom
import type { ExperienceResponse, SessionSummary } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale, t } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { chatLessons, chatLessonsAction, lessonsSwitchValue, withChatLessons } from '../src/renderer/src/lib/experience'
import { memoryChip } from '../src/renderer/src/lib/memory'
import { sessionActions, type ListSession } from '../src/renderer/src/lib/sessions'
import { ExperiencePanel } from '../src/renderer/src/ui/Experience'
import { Sidebar } from '../src/renderer/src/ui/Sidebar'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0)
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = ''), localStorage.clear()))

const CWD = '/w/shop'
const now = new Date().toISOString()
const ls = (o: Partial<ListSession> = {}): ListSession => ({ id: 'a', title: 'a', createdAt: now, ...o })
const mem = { enabled: true, autoLearn: true, memories: [], file: '/h/m.json' } as any

describe('chatLessons (BL-191)', () => {
  it('memory off wins, then the chat switch, then the setting', () => {
    expect(chatLessons({ memory: true, experience: true }, true)).toMatchObject({ on: true, why: 'setting-on', note: 'Follows the setting above (on).' })
    expect(chatLessons({ memory: true, experience: false }, false)).toMatchObject({ on: false, why: 'setting-off' })
    expect(chatLessons({ memory: true, experience: false, experienceOverride: false }, true)).toMatchObject({ on: false, why: 'chat-off', override: false })
    expect(chatLessons({ memory: true, experience: true, experienceOverride: true }, false)).toMatchObject({ on: true, why: 'chat-on', note: 'On for this chat only.' })
    expect(chatLessons({ memory: true, experience: true, experienceOverride: true }, true).note).toBe('On for this chat, even if you turn the setting off.')
    expect(chatLessons({ memory: false, experience: false, experienceOverride: true, experienceBlockedByMemory: true }, true)).toMatchObject({ on: false, why: 'memory-off', override: true })
    // no detail memory field: the memory setting decides
    expect(chatLessons({}, true, false).why).toBe('memory-off')
  })
  it('the switch value goes back to "follow the setting" when it matches it', () => {
    expect(lessonsSwitchValue(true, true)).toBeNull()
    expect(lessonsSwitchValue(false, true)).toBe(false)
    expect(lessonsSwitchValue(true, false)).toBe(true)
    expect(lessonsSwitchValue(false, false)).toBeNull()
  })
  it('the composer memory chip gets a lessons-off mark only when this chat turned lessons off', () => {
    const chip = memoryChip(mem, { memory: true })!
    expect(withChatLessons(chip, chatLessons({ memory: true, experience: true }, true))).toBe(chip)
    expect(withChatLessons(chip, chatLessons({ memory: true, experience: false }, false))).toBe(chip)
    const off = withChatLessons(chip, chatLessons({ memory: true, experience: false, experienceOverride: false }, true))!
    expect(off.lessonsOff).toBe(true)
    expect(off.title).toMatch(/Lessons are off for this chat\.$/)
    const memOff = memoryChip(mem, { memory: false, memoryOverride: false })!
    expect(withChatLessons(memOff, chatLessons({ memory: false, experienceOverride: false }, true))).toBe(memOff)
    expect(withChatLessons(undefined, undefined)).toBeUndefined()
  })
})

describe('chat menu: Turn lessons off/on for this chat (BL-191)', () => {
  const learning = { memory: true, lessons: true }
  it('offers off/on from the chat switch or the setting; memory-off chats show it disabled with why', () => {
    expect(sessionActions(ls()).map((a) => a.id)).not.toContain('lessons-off')
    expect(sessionActions(ls(), { learning }).find((a) => a.id === 'lessons-off')).toMatchObject({ label: 'Turn lessons off for this chat', section: 'manage' })
    expect(sessionActions(ls({ experience: false }), { learning }).find((a) => a.id === 'lessons-on')!.label).toBe('Turn lessons on for this chat')
    expect(chatLessonsAction(ls(), { memory: true, lessons: false }).id).toBe('lessons-on')
    expect(chatLessonsAction(ls({ experience: true }), { memory: true, lessons: false }).id).toBe('lessons-off')
    expect(chatLessonsAction(ls({ memory: false }), learning)).toMatchObject({ disabled: true, reason: 'Memory is off for this chat, so lessons are off too' })
    expect(chatLessonsAction(ls(), { memory: false, lessons: true }).disabled).toBe(true)
    expect(chatLessonsAction(ls({ memory: true }), { memory: false, lessons: true }).id).toBe('lessons-off')
    // sits before Archive / Delete
    const ids = sessionActions(ls(), { learning }).map((a) => a.id)
    expect(ids.indexOf('lessons-off')).toBe(ids.indexOf('archive') - 1)
  })
  it('the sidebar menu sends lessons-off', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const s = { id: 's1', cwd: CWD, model: 'mock/mock', title: 'Risky refactor', mode: 'default', createdAt: now, updatedAt: now, busy: false } as SessionSummary
    const onAction = vi.fn()
    const noop = () => {}
    const box = document.createElement('div')
    document.body.appendChild(box)
    await act(async () =>
      createRoot(box).render(
        createElement(Sidebar as any, { sessions: [s], query: '', setQuery: noop, onOpen: noop, onNew: noop, onHome: noop, onOpenFolder: noop, onDelete: noop, onAction, onRename: noop, setRenaming: noop, canNew: true, disabled: false, learning: { memory: true, lessons: true } }),
      ),
    )
    const more = box.querySelector('.s-more') as HTMLElement
    await act(async () => more.click())
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent?.includes('Turn lessons off for this chat')) as HTMLElement
    expect(item).toBeTruthy()
    await act(async () => item.click())
    expect(onAction).toHaveBeenCalledWith('s1', 'lessons-off')
  })
})

describe('Memory → Experience: "This chat" (BL-191)', () => {
  async function mount(session: any, data: Partial<ExperienceResponse> = {}) {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const r: ExperienceResponse = { enabled: true, memoryEnabled: true, minRuns: 2, items: [], tombstones: [], file: '/h/.ode/experience.json', ...data }
    const client = { experience: vi.fn(async () => r), setExperienceEnabled: vi.fn() }
    const onSessionLessons = vi.fn(async () => {})
    const onMemoryTab = vi.fn()
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => createRoot(el).render(createElement(ExperiencePanel, { client: client as any, cwd: CWD, home: '/h', onNote: vi.fn(), onMemoryTab, session, onSessionLessons })))
    await act(async () => {})
    const row = () => el.querySelector('[data-testid="exp-session"]') as HTMLElement | null
    return { el, row, onSessionLessons, onMemoryTab, act }
  }
  it('no open chat: no row', async () => {
    const { row } = await mount(undefined)
    expect(row()).toBeNull()
  })
  it('following the setting: switching off saves false; matching the setting again saves null', async () => {
    const { row, onSessionLessons, act } = await mount({ memory: true, experience: true, busy: false })
    expect(row()!.dataset.why).toBe('setting-on')
    expect(row()!.textContent).toContain('Follows the setting above (on).')
    const sw = row()!.querySelector('input[role="switch"]') as HTMLInputElement
    expect(sw.checked).toBe(true)
    expect(sw.getAttribute('aria-label')).toBe('Use lessons in this chat')
    await act(async () => sw.click())
    expect(onSessionLessons).toHaveBeenCalledWith(false)
  })
  it('off here: badge, "Follow the setting" sends null', async () => {
    const { row, onSessionLessons, act } = await mount({ memory: true, experience: false, experienceOverride: false, busy: false })
    expect(row()!.dataset.why).toBe('chat-off')
    expect(row()!.querySelector('.exp-session-badge')!.textContent).toBe('off here')
    const follow = [...row()!.querySelectorAll('button')].find((b) => b.textContent === 'Follow the setting')!
    await act(async () => follow.click())
    expect(onSessionLessons).toHaveBeenCalledWith(null)
  })
  it('memory off in this chat: switch disabled, explains why and links to Memories', async () => {
    const { row, onMemoryTab, act } = await mount({ memory: false, experience: false, experienceBlockedByMemory: true, experienceOverride: true, busy: false })
    expect(row()!.dataset.why).toBe('memory-off')
    expect((row()!.querySelector('input[role="switch"]') as HTMLInputElement).disabled).toBe(true)
    expect(row()!.querySelector('.exp-session-badge')).toBeNull()
    await act(async () => ([...row()!.querySelectorAll('button')].find((b) => b.textContent === 'Open Memories') as HTMLElement).click())
    expect(onMemoryTab).toHaveBeenCalled()
  })
  it('during a turn the switch still works and lands at the next step (BL-204)', async () => {
    const { row, onSessionLessons, act } = await mount({ memory: true, experience: true, busy: true })
    const sw = row()!.querySelector('input[role="switch"]') as HTMLInputElement
    expect(sw.disabled).toBe(false)
    expect(row()!.textContent).not.toContain('Changes wait until the current turn ends.')
    expect(row()!.querySelector('[data-testid="exp-session-timing"]')!.textContent).toContain('Changes apply from the agent’s next step.')
    await act(async () => sw.click())
    expect(onSessionLessons).toHaveBeenCalledWith(false)
  })
})

describe('zh (BL-191)', () => {
  it('every new string has a translation', () => {
    for (const k of [
      'Off because this chat doesn’t use memory. Lessons need memory; turn memory on for this chat first.',
      'Off for this chat only: the agent won’t propose lessons here and approved ones aren’t used.',
      'On for this chat, even if you turn the setting off.',
      'Lessons are off for this chat.',
      'Turn lessons off for this chat',
      'Turn lessons on for this chat',
      'Memory is off for this chat, so lessons are off too',
      'Use lessons in this chat',
      'on here',
      'off here',
    ])
      expect(ZH_CN[k], k).toBeTruthy()
    _resetLocale({ pref: 'zh-CN' })
    expect(chatLessons({ memory: true, experienceOverride: false }, true).note).toBe('仅在这个对话关闭：智能体不会在这里提出经验，已批准的经验也不会使用。')
    expect(t('Turn lessons off for this chat')).toBe('这个对话关闭经验')
  })
})
