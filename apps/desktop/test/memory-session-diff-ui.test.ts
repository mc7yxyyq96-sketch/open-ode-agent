// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { MemoryResponse, MemorySessionChangeEntry } from '@ode/server'
import { MemoryPage } from '../src/renderer/src/ui/Memory'
import { memorySessionCounts, MEMORY_SESSION_DIFF_SHOWN } from '../src/renderer/src/ui/MemorySessionDiff'
import { _resetLocale } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { document.body.innerHTML = ''; localStorage.clear(); _resetLocale({ pref: 'en' }) })

const now = new Date().toISOString()
const entry = (sessionId: string, extra: Partial<MemorySessionChangeEntry> = {}): MemorySessionChangeEntry => ({ sessionId, exists: true, firstAt: now, at: now, turns: 1, added: [], removed: [], edited: [], ...extra })
const res = (sessions?: MemorySessionChangeEntry[]): MemoryResponse => ({ enabled: true, autoLearn: true, pastChats: false, file: '/h/.ode/memory.json', memories: [], candidates: [], max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 }, ...(sessions ? { sessions } : {}) })
async function mount(data: MemoryResponse, onOpenSession = vi.fn(), session?: { id: string }) {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const client = { memory: vi.fn(async () => data) }
  await act(async () => root.render(createElement(MemoryPage, { client: client as any, cwd: '/repo', onClose: vi.fn(), onOpenSession, session: session as any })))
  return { box, root }
}

it('zh: per-chat diff shows +/−/~ with kinds, replaced auto notes, Open chat, deleted chat without link', async () => {
  _resetLocale({ pref: 'zh-CN' })
  const open = vi.fn()
  const sessions = [
    entry('s2', { title: '修购物车', turns: 2, added: [{ id: 'n2', text: '[next-step] 先修购物车价格', scope: 'project', project: '/repo', auto: true }], removed: [{ id: 'n1', text: '[next-step] 补上登录边界测试', scope: 'project', project: '/repo', auto: true }], edited: [{ id: 'u', text: '喜欢绿茶', before: '喜欢茶', scope: 'user' }] }),
    entry('gone', { exists: false, added: [{ id: 'x', text: 'cats', scope: 'user' }] }),
  ]
  const { box, root } = await mount(res(sessions), open)
  const sec = box.querySelector('.mem-session-diff')!
  expect(sec.textContent).toContain('每次对话的记忆变化')
  expect(sec.textContent).toContain('2 个对话')
  const rows = sec.querySelectorAll('.mem-session-row')
  expect(rows[0]!.textContent).toContain('修购物车')
  expect(rows[0]!.querySelector('.mem-session-counts')!.textContent).toBe('+1 −1 ~1')
  expect(rows[0]!.textContent).toContain('2 轮')
  expect(rows[1]!.textContent).toContain('已删除的对话')
  expect(rows[1]!.querySelector('.mem-session-open')).toBeNull()
  await act(async () => (rows[0]!.querySelector('.mem-session-toggle') as HTMLElement).click())
  const lines = [...rows[0]!.querySelectorAll('.mem-session-line')]
  expect(lines.map((l) => l.getAttribute('data-sign'))).toEqual(['add', 'edit', 'del'])
  expect(lines[0]!.textContent).toContain('下一步')
  expect(lines[0]!.textContent).toContain('先修购物车价格')
  expect(lines[0]!.textContent).not.toContain('[next-step]')
  expect(lines[0]!.textContent).toContain('自动项目记录')
  expect(lines[1]!.querySelector('del')!.textContent).toBe('喜欢茶')
  expect(lines[2]!.querySelector('del')!.textContent).toBe('补上登录边界测试')
  await act(async () => (rows[0]!.querySelector('.mem-session-open') as HTMLElement).click())
  expect(open).toHaveBeenCalledWith('s2')
  await act(async () => root.unmount())
})

it('hidden when there are no changes; current chat is tagged and not linked; long lists fold', async () => {
  let m = await mount(res())
  expect(m.box.querySelector('.mem-session-diff')).toBeNull()
  await act(async () => m.root.unmount())
  document.body.innerHTML = ''
  const many = Array.from({ length: MEMORY_SESSION_DIFF_SHOWN + 2 }, (_, i) => entry(`s${i}`, { title: `chat ${i}`, added: [{ id: `m${i}`, text: 'x', scope: 'user' }] }))
  m = await mount(res(many), vi.fn(), { id: 's0' })
  const sec = m.box.querySelector('.mem-session-diff')!
  expect(sec.querySelectorAll('.mem-session-row')).toHaveLength(MEMORY_SESSION_DIFF_SHOWN)
  expect(sec.querySelector('.mem-session-row')!.textContent).toContain('This chat')
  expect(sec.querySelector('.mem-session-row')!.querySelector('.mem-session-open')).toBeNull()
  await act(async () => (sec.querySelector('.mem-session-more') as HTMLElement).click())
  expect(sec.querySelectorAll('.mem-session-row')).toHaveLength(MEMORY_SESSION_DIFF_SHOWN + 2)
  expect(memorySessionCounts({ added: [], removed: [{} as any], edited: [] })).toBe('−1')
  await act(async () => m.root.unmount())
})
