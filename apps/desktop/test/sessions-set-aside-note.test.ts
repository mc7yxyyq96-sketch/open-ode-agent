/** @vitest-environment jsdom */
// sessions.db could not be read at start (GET /api/config sessionsSetAside): the desktop says where the old file was
// kept, in English and Chinese, and the note can be closed (and stays closed for that file).
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { SET_ASIDE_SEEN_KEY, SessionsSetAsideNote, setAsidePath } from '../src/renderer/src/ui/SessionsSetAside'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  setLangPref('en')
  localStorage.clear()
  document.body.innerHTML = ''
})

const note = { movedTo: '/home/me/.ode/sessions.db.unreadable-2026-11-12T06-21-50', reason: 'file is not a database' }

async function render(node: any) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(node))
  return { box, act, root }
}

describe('sessions.db set aside note', () => {
  it('shortens the kept path under home to ~ and leaves other paths alone', () => {
    expect(setAsidePath(note.movedTo, '/home/me')).toBe('~/.ode/sessions.db.unreadable-2026-11-12T06-21-50')
    expect(setAsidePath(note.movedTo, '/home/me/')).toBe('~/.ode/sessions.db.unreadable-2026-11-12T06-21-50')
    expect(setAsidePath(note.movedTo, '/home/m')).toBe(note.movedTo)
    expect(setAsidePath('C:\\Users\\me\\.ode\\sessions.db.unreadable-x', 'C:\\Users\\me')).toBe('~\\.ode\\sessions.db.unreadable-x')
    expect(setAsidePath(note.movedTo)).toBe(note.movedTo)
  })

  it('shows nothing when the history file opened normally', async () => {
    const { box } = await render(createElement(SessionsSetAsideNote, { home: '/home/me' }))
    expect(box.querySelector('[data-testid="sessions-set-aside"]')).toBeNull()
  })

  it('says where the old file was kept, in English and Chinese', async () => {
    const en = await render(createElement(SessionsSetAsideNote, { note, home: '/home/me' }))
    const el = en.box.querySelector('[data-testid="sessions-set-aside"]')!
    expect(el.textContent).toBe("The chat history file couldn't be read. It was kept as ~/.ode/sessions.db.unreadable-2026-11-12T06-21-50, and a new empty one was started.")
    expect(el.querySelector('code')!.getAttribute('title')).toBe(note.movedTo)
    setLangPref('zh-CN')
    const zh = await render(createElement(SessionsSetAsideNote, { note, home: '/home/me' }))
    expect(zh.box.querySelector('[data-testid="sessions-set-aside"]')!.textContent).toBe('聊天记录文件读不了，已另存为 ~/.ode/sessions.db.unreadable-2026-11-12T06-21-50，并新开了一份空的')
    expect(zh.box.querySelector('[data-testid="sessions-set-aside-close"]')!.getAttribute('aria-label')).toBe('关闭')
  })

  it('closes, stays closed for that file, and shows again for a newer one', async () => {
    const p = await render(createElement(SessionsSetAsideNote, { note, home: '/home/me' }))
    await p.act(async () => (p.box.querySelector('[data-testid="sessions-set-aside-close"]') as HTMLButtonElement).click())
    expect(p.box.querySelector('[data-testid="sessions-set-aside"]')).toBeNull()
    expect(localStorage.getItem(SET_ASIDE_SEEN_KEY)).toBe(note.movedTo)
    const again = await render(createElement(SessionsSetAsideNote, { note, home: '/home/me' }))
    expect(again.box.querySelector('[data-testid="sessions-set-aside"]')).toBeNull()
    const newer = await render(createElement(SessionsSetAsideNote, { note: { ...note, movedTo: `${note.movedTo}-2` }, home: '/home/me' }))
    expect(newer.box.querySelector('[data-testid="sessions-set-aside"]')).not.toBeNull()
  })
})
