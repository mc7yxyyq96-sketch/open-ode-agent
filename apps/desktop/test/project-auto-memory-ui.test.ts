// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { MemoryEntry, MemoryResponse } from '@ode/server'
import { MemoryPage } from '../src/renderer/src/ui/Memory'
import { _resetLocale } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { document.body.innerHTML = ''; localStorage.clear(); _resetLocale({ pref: 'en' }) })

it('zh review filter shows only automatic project notes and supports Forget + Undo', async () => {
  _resetLocale({ pref: 'zh-CN' })
  let memories: MemoryEntry[] = [
    { id: 'mem_auto', text: '[convention] 使用 pnpm', scope: 'project', project: '/repo', source: 'learned', createdAt: new Date().toISOString(), active: true, tags: ['auto-project', 'project-convention'] },
    { id: 'mem_manual', text: '手动记忆', scope: 'user', source: 'user', createdAt: new Date().toISOString() },
  ]
  const client = {
    memory: vi.fn(async () => ({ enabled: true, autoLearn: true, file: '/h/.ode/memory.json', memories, candidates: [], max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 } }) as MemoryResponse),
    deleteMemory: vi.fn(async (id: string) => { memories = memories.filter((m) => m.id !== id); return { ok: true } }),
    restoreMemory: vi.fn(async (m: MemoryEntry) => { memories = [...memories, m]; return { memory: m } }),
  }
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(createElement(MemoryPage, { client: client as any, cwd: '/repo', onClose: vi.fn() })))
  const review = box.querySelector('.mem-project-auto')!
  expect(review.textContent).toContain('自动项目记忆')
  expect(review.textContent).toContain('1 条记录')
  await act(async () => (review.querySelector('button') as HTMLElement).click())
  expect(box.querySelectorAll('.mem-item')).toHaveLength(1)
  expect(box.querySelector('.mem-meta')!.textContent).toContain('自动项目记忆')
  await act(async () => (box.querySelector('.mem-item .icon-btn.danger') as HTMLElement).click())
  expect(client.deleteMemory).toHaveBeenCalledWith('mem_auto')
  expect(review.textContent).toContain('0 条记录')
  await act(async () => (box.querySelector('.mem-undo') as HTMLElement).click())
  expect(client.restoreMemory).toHaveBeenCalled()
  expect(review.textContent).toContain('1 条记录')
  await act(async () => root.unmount())
})
