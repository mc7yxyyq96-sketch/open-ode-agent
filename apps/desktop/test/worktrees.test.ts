import { describe, expect, it } from 'vitest'
import type { WorktreeInfo } from '@ode/server'
import { worktreeSlug } from '@ode/core'
import { isDone, mergePlan, removePlan, sessionFor, slugPreview, worktreeBadges, worktreeChip } from '../src/renderer/src/lib/worktrees'

const wt = (o: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
  id: 'fix-typo',
  branch: 'agent/fix-typo',
  base: 'main',
  baseSha: 'abc1234',
  createdAt: '2026-10-29T16:00:00Z',
  path: '/r/.ode/worktrees/fix-typo',
  root: '/r',
  dirty: 0,
  ahead: 0,
  behind: 0,
  mergedUp: true,
  missing: false,
  commits: [],
  ...o,
})
const merged = { at: '2026-10-29T16:10:00Z', strategy: 'squash' as const, into: 'main', sha: 'deadbeefcafe', head: 'f00' }

describe('slugPreview', () => {
  it('matches the core worktree slug rule', () => {
    for (const n of ['Fix typo', '  Add a discount to the cart total!  ', 'Café crème', '修复登录', '', 'a'.repeat(60), 'x---y--', 'Ünïcödé 42'])
      expect(slugPreview(n)).toBe(worktreeSlug(n))
    expect(slugPreview('修复登录')).toBe('task')
  })
})

describe('worktreeBadges', () => {
  it('shows "no changes yet" for a fresh worktree', () => {
    expect(worktreeBadges(wt()).map((b) => b.kind)).toEqual(['clean'])
  })
  it('shows ahead, dirty and behind', () => {
    const b = worktreeBadges(wt({ ahead: 2, dirty: 1, behind: 3, mergedUp: false }))
    expect(b.map((x) => [x.kind, x.text])).toEqual([['ahead', '↑2'], ['dirty', '±1'], ['behind', '↓3']])
    expect(b[1].title).toBe('1 uncommitted file in the worktree')
  })
  it('a squashed task reads "squashed" and hides ahead/behind', () => {
    const b = worktreeBadges(wt({ ahead: 2, behind: 1, merged, mergedUp: true }))
    expect(b.map((x) => [x.kind, x.text])).toEqual([['merged', 'squashed']])
    expect(b[0].title).toContain('deadbee')
  })
  it('new commits after a merge are ahead again', () => {
    expect(worktreeBadges(wt({ ahead: 3, merged, mergedUp: false })).map((x) => x.kind)).toEqual(['ahead'])
  })
  it('flags a missing folder', () => {
    expect(worktreeBadges(wt({ missing: true }))[0].kind).toBe('missing')
  })
})

describe('mergePlan', () => {
  it('enables merging commits ahead with a strategy label', () => {
    const p = mergePlan(wt({ ahead: 2, mergedUp: false }), 'squash', false)
    expect(p).toMatchObject({ enabled: true, label: 'Squash into main' })
    expect(p.hint).toContain('2 commits')
  })
  it('needs the commit box for uncommitted files, then counts one extra commit', () => {
    const w = wt({ ahead: 1, dirty: 2, mergedUp: false })
    expect(mergePlan(w, 'merge', false).enabled).toBe(false)
    const p = mergePlan(w, 'merge', true)
    expect(p.enabled).toBe(true)
    expect(p.hint).toContain('2 commits')
  })
  it('is disabled when there is nothing to merge, already merged, missing or busy', () => {
    expect(mergePlan(wt(), 'merge', false)).toMatchObject({ enabled: false, hint: 'No commits to merge yet' })
    expect(mergePlan(wt({ ahead: 2, merged }), 'rebase', false).hint).toContain('Already merged')
    expect(mergePlan(wt({ missing: true, ahead: 1 }), 'merge', false).enabled).toBe(false)
    expect(mergePlan(wt({ ahead: 1, mergedUp: false }), 'merge', false, true)).toMatchObject({ enabled: false, hint: 'Working…' })
  })
})

describe('removePlan / isDone', () => {
  it('removes a merged worktree and its branch without force', () => {
    const p = removePlan(wt({ ahead: 2, merged }))
    expect(p).toMatchObject({ force: false, keepsBranch: false })
    expect(p.warning).toContain('in main')
  })
  it('keeps the branch of unmerged work and needs force', () => {
    const p = removePlan(wt({ ahead: 1, mergedUp: false }))
    expect(p).toMatchObject({ force: true, keepsBranch: true })
    expect(p.warning).toContain('1 unmerged commit stay')
  })
  it('warns about uncommitted files', () => {
    const p = removePlan(wt({ dirty: 3 }))
    expect(p).toMatchObject({ force: true, keepsBranch: false })
    expect(p.warning).toContain('3 uncommitted files will be lost')
  })
  it('isDone only when merged, unchanged and clean', () => {
    expect(isDone(wt({ merged }))).toBe(true)
    expect(isDone(wt({ merged, dirty: 1 }))).toBe(false)
    expect(isDone(wt({ merged, mergedUp: false }))).toBe(false)
    expect(isDone(wt())).toBe(false)
  })
})

describe('sessionFor / worktreeChip', () => {
  it('picks the newest session in the same repo worktree', () => {
    const w = wt()
    const meta = { id: 'fix-typo', branch: 'agent/fix-typo', root: '/r', base: 'main' }
    const sessions = [
      { id: 'a', updatedAt: '2026-10-29T10:00:00Z', worktree: meta },
      { id: 'b', updatedAt: '2026-10-29T12:00:00Z', worktree: meta },
      { id: 'c', updatedAt: '2026-10-29T13:00:00Z', worktree: { ...meta, root: '/other' } },
      { id: 'd', updatedAt: '2026-10-29T14:00:00Z' },
    ]
    expect(sessionFor(sessions, w)?.id).toBe('b')
    expect(sessionFor(sessions, wt({ id: 'nope' }))).toBeUndefined()
  })
  it('shortens long ids and explains the checkout stays untouched', () => {
    expect(worktreeChip({})).toBeNull()
    const c = worktreeChip({ worktree: { id: 'add-a-discount-to-the-cart-total', branch: 'agent/x', root: '/r', base: 'main' } })!
    expect(c.label).toBe('add-a-discount-…')
    expect(c.title).toContain('untouched')
    expect(worktreeChip({ worktree: { id: 'short', branch: 'agent/short', root: '/r', base: 'main' } })!.label).toBe('short')
  })
})
