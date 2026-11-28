import { describe, expect, it } from 'vitest'
import { clampMenu, cleanTitle, sessionActions, sessionSections, type ListSession } from '../src/renderer/src/lib/sessions'

const NOW = new Date(2026, 9, 29, 15, 0).getTime()
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
const s = (id: string, h: number, extra: Partial<ListSession> = {}): ListSession => ({ id, title: id, createdAt: ago(h + 1), updatedAt: ago(h), ...extra })

describe('sidebar sections', () => {
  const list = [
    s('a', 1),
    s('b', 2, { pinnedAt: ago(0.5) }),
    s('c', 30),
    s('d', 3, { archivedAt: ago(0.2) }),
    s('e', 200, { pinnedAt: ago(0.1) }),
    s('f', 0.5, { archivedAt: ago(0.1) }),
  ]
  it('puts pinned first (newest pin first), then date groups, then a foldable Archived', () => {
    const g = sessionSections(list, { now: NOW })
    expect(g.map((x) => x.key)).toEqual(['pinned', 'Today', 'Yesterday', 'archived'])
    expect(g[0]!.items.map((x) => x.id)).toEqual(['e', 'b'])
    expect(g[1]!.items.map((x) => x.id)).toEqual(['a'])
    expect(g[2]!.items.map((x) => x.id)).toEqual(['c'])
    expect(g[3]).toMatchObject({ label: 'Archived', collapsible: true })
    expect(g[3]!.items.map((x) => x.id)).toEqual(['f', 'd'])
    expect(g.slice(0, 3).every((x) => !x.collapsible)).toBe(true)
  })
  it('an archived session that was pinned only shows under Archived', () => {
    const g = sessionSections([s('x', 1, { pinnedAt: ago(1), archivedAt: ago(0) })], { now: NOW })
    expect(g.map((x) => x.key)).toEqual(['archived'])
  })
  it('search keeps server order in date groups and leaves archived hits in place', () => {
    const g = sessionSections(list, { searching: true, now: NOW })
    expect(g.every((x) => x.label.endsWith('· matches'))).toBe(true)
    expect(g.find((x) => x.key === 'Today')!.items.map((x) => x.id)).toEqual(['a', 'b', 'd', 'f'])
    expect(g.some((x) => x.key === 'pinned' || x.key === 'archived')).toBe(false)
  })
  it('empty lists give no sections', () => {
    expect(sessionSections([], { now: NOW })).toEqual([])
  })
})

describe('session context menu', () => {
  const ids = (x: ReturnType<typeof sessionActions>) => x.map((a) => a.id)
  it('offers open/rename/pin/fork, share, then archive/delete', () => {
    const a = sessionActions(s('a', 1))
    expect(ids(a)).toEqual(['open', 'rename', 'pin', 'fork', 'export-md', 'export-json', 'copy-md', 'archive', 'delete'])
    expect(a.find((x) => x.id === 'rename')!.hint).toBe('F2')
    expect(a.find((x) => x.id === 'delete')).toMatchObject({ danger: true, section: 'manage' })
    expect(a.find((x) => x.id === 'delete')!.disabled).toBeUndefined()
    expect([...new Set(a.map((x) => x.section))]).toEqual(['session', 'share', 'manage'])
  })
  it('hides Open for the active session and flips pin / archive labels', () => {
    expect(ids(sessionActions(s('a', 1, { pinnedAt: ago(0) }), { active: true }))).toEqual(['rename', 'unpin', 'fork', 'export-md', 'export-json', 'copy-md', 'archive', 'delete'])
    const arch = sessionActions(s('a', 1, { archivedAt: ago(0) }))
    expect(ids(arch)).not.toContain('pin')
    expect(arch.find((x) => x.id === 'unarchive')!.label).toBe('Restore from archive')
  })
  it('a running session cannot be deleted', () => {
    const del = sessionActions(s('a', 1, { busy: true })).find((x) => x.id === 'delete')!
    expect(del).toMatchObject({ disabled: true, reason: 'Stop the running turn first' })
  })
})

describe('rename and menu placement helpers', () => {
  it('cleanTitle collapses whitespace and skips empty, overlong or unchanged titles', () => {
    expect(cleanTitle('  New   title\t', 'Old')).toBe('New title')
    expect(cleanTitle('   ', 'Old')).toBeUndefined()
    expect(cleanTitle('Old ', 'Old')).toBeUndefined()
    expect(cleanTitle('x'.repeat(201))).toBeUndefined()
    expect(cleanTitle('x'.repeat(200))).toHaveLength(200)
    expect(cleanTitle('修复重试')).toBe('修复重试')
  })
  it('clampMenu keeps the menu inside the window and flips it above the pointer near the bottom', () => {
    expect(clampMenu(100, 100, 200, 300, 1200, 800)).toEqual({ left: 100, top: 100 })
    expect(clampMenu(1150, 100, 200, 300, 1200, 800)).toEqual({ left: 992, top: 100 })
    expect(clampMenu(100, 700, 200, 300, 1200, 800)).toEqual({ left: 100, top: 400 })
    expect(clampMenu(-20, 200, 200, 300, 1200, 400)).toEqual({ left: 8, top: 8 })
  })
})
