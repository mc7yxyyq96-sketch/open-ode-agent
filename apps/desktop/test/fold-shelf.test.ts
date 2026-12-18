// @vitest-environment jsdom
import type { GitStatus, SessionSummary } from '@ode/server'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { recentInFolder, shelfChanges } from '../src/renderer/src/lib/fold-shelf'
import { FoldShelf } from '../src/renderer/src/ui/FoldShelf'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const timestamp = '2026-12-17T10:00:00Z'
const chat = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id, cwd: '/p', title: id, createdAt: timestamp, updatedAt: timestamp, busy: false, model: 'mock/a', ...overrides,
})
const git: GitStatus = {
  root: '/p', branch: 'main', detached: false, ahead: 0, behind: 0, stashes: 0,
  staged: [{ path: 'src/one.ts', kind: 'modified', adds: 10, dels: 2 }], conflicted: [],
  unstaged: [{ path: 'src/two.ts', kind: 'modified', adds: 1, dels: 2 }], untracked: [],
}
const props = () => ({
  cwd: '/p', sid: 'current', sessions: [chat('old'), chat('other', { cwd: '/q' })], files: [], sources: [], todos: [],
  onSession: vi.fn(), onHistory: vi.fn(), onGit: vi.fn(), onPlan: vi.fn(), onSearch: vi.fn(), onHighlight: vi.fn(),
  onRefresh: vi.fn(), onAdd: vi.fn(), onRemove: vi.fn(), onWorktree: vi.fn(), onReview: vi.fn(), onSource: vi.fn(), onFindFile: vi.fn(),
})

let root: Root
let host: HTMLElement
const render = (p: ComponentProps<typeof FoldShelf>) => act(() => root.render(createElement(FoldShelf, p)))
const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!
const click = (selector: string) => act(() => button(selector).click())
beforeEach(() => {
  setLangPref('en')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Fold shelf', () => {
  it('scopes the switcher to the folder, with approvals before running and pinned chats', () => {
    const items = [chat('old'), chat('here'), chat('child', { parentId: 'old' }), chat('away', { cwd: '/p2' }),
      chat('hidden', { archivedAt: timestamp }), chat('pin', { pinnedAt: timestamp }), chat('busy', { busy: true }),
      chat('wait', { attention: 'approval' })]
    expect(recentInFolder(items, '/p/', 'here').map((s) => s.id)).toEqual(['wait', 'busy', 'pin', 'old'])
    expect(recentInFolder([chat('pc', { cwd: 'C:/a' })], 'c:\\A')).toHaveLength(1)
    const p = props()
    render(p)
    expect(host.textContent).not.toContain('other')
    expect(host.querySelector('[data-view=changes]')).toBeNull()
    click('.fold-session-row')
    expect(p.onSession).toHaveBeenCalledWith('old')
  })

  it('keeps manual selection, distinguishes a draft from a read and routes individual actions', () => {
    const p = props()
    const updates = { ...p, files: [{ name: 'draft.txt', id: 'f' }], sources: [{ path: 'a/read.txt', action: 'read' as const, toolId: 'r' }] }
    render(updates)
    expect(button('[aria-pressed=true]').dataset.view).toBe('files')
    click('.fs-pending button')
    expect(p.onRemove).toHaveBeenCalledWith('f')
    act(() => button('.fs-source').focus())
    expect(p.onHighlight).toHaveBeenCalledWith('a/read.txt')
    click('.fs-source')
    expect(p.onSource).toHaveBeenCalledWith('a/read.txt')
    click('[data-view=recent]')
    expect(p.onHighlight).toHaveBeenLastCalledWith()
    render({ ...updates, git })
    expect(button('[aria-pressed=true]').dataset.view).toBe('recent')
    click('.fs-expand')
    expect(button('.fs-expand').getAttribute('aria-expanded')).toBe('true')
  })

  it('uses workspace-relative review paths and keeps conflicting and partially staged files in Git', () => {
    const p = props()
    const mixed = { ...git, unstaged: [...git.unstaged, ...git.staged], conflicted: [{ path: 'src/conflict.ts', kind: 'conflicted' as const }] }
    expect(shelfChanges(mixed)).toHaveLength(3)
    render({ ...p, cwd: '/p/src', git: mixed })
    expect(button('[aria-pressed=true]').dataset.view).toBe('changes')
    expect(host.textContent).not.toContain('+10')
    click('[title^="src/conflict.ts"]')
    click('[title^="src/one.ts"]')
    expect(p.onGit).toHaveBeenCalledTimes(2)
    click('[title^="src/two.ts"]')
    expect(p.onReview).toHaveBeenCalledWith('two.ts')
    click('[aria-label="New task in a worktree…"]')
    expect(p.onWorktree).toHaveBeenCalledOnce()
    render({ ...p, git: null, todos: [{ status: 'in_progress', content: 'Run tests' }] })
    expect(host.querySelector('[data-view=changes]')).toBeNull()
    click('.fs-plan')
    expect(p.onPlan).toHaveBeenCalledOnce()
  })
})
