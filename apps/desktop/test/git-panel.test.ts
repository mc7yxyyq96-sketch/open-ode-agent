import { describe, expect, it } from 'vitest'
import type { GitStatus } from '@ode/server'
import { parseUnifiedDiff } from '@ode/client'
import { branchChip, changeCount, commitPlan, lineTotals, sections, splitPath, subjectInfo } from '../src/renderer/src/lib/git'

// BL-040: pure helpers behind the Git panel.
const st = (over: Partial<GitStatus> = {}): GitStatus => ({
  root: '/r',
  branch: 'main',
  head: 'abc1234',
  detached: false,
  upstream: 'origin/main',
  ahead: 2,
  behind: 1,
  staged: [{ path: 'src/cart.js', kind: 'modified', adds: 2, dels: 1 }],
  unstaged: [
    { path: 'src/cart.js', kind: 'modified', adds: 1, dels: 0 },
    { path: 'README.md', kind: 'deleted', adds: 0, dels: 3 },
  ],
  untracked: [{ path: 'test/a.test.js', kind: 'untracked', adds: 5 }],
  conflicted: [],
  stashes: 0,
  ...over,
})

describe('git panel helpers', () => {
  it('counts distinct paths and line totals', () => {
    expect(changeCount(st())).toBe(3)
    expect(changeCount(null)).toBe(0)
    expect(lineTotals(st().unstaged)).toEqual({ adds: 1, dels: 3 })
    expect(splitPath('src/ui/a.tsx')).toEqual({ name: 'a.tsx', dir: 'src/ui' })
    expect(splitPath('a')).toEqual({ name: 'a', dir: '' })
    expect(sections(st()).map((s) => s.kind)).toEqual(['staged', 'unstaged', 'untracked'])
    expect(sections(st({ conflicted: [{ path: 'x', kind: 'conflicted' }] }))[0]!.kind).toBe('conflicted')
  })

  it('plans the commit button', () => {
    expect(commitPlan(st(), '')).toMatchObject({ enabled: false, all: false, label: 'Commit 1 file', hint: 'Write or draft a message' })
    expect(commitPlan(st(), 'Fix')).toMatchObject({ enabled: true, all: false, hint: '2 other changes stay uncommitted' })
    expect(commitPlan(st({ unstaged: [], untracked: [] }), 'Fix').hint).toBe('All 1 change staged')
    expect(commitPlan(st({ staged: [] }), 'Fix')).toMatchObject({ enabled: true, all: true, label: 'Commit all 3' })
    expect(commitPlan(st({ conflicted: [{ path: 'x', kind: 'conflicted' }] }), 'Fix')).toMatchObject({ enabled: false, hint: 'Resolve 1 conflict first' })
    expect(commitPlan(st({ staged: [], unstaged: [], untracked: [] }), 'Fix')).toMatchObject({ enabled: false, hint: 'Nothing to commit' })
    expect(commitPlan(st(), 'Fix', true)).toMatchObject({ enabled: false, hint: 'Working…' })
    expect(commitPlan(null, 'Fix').enabled).toBe(false)
  })

  it('checks the subject line', () => {
    expect(subjectInfo('Add cart discount')).toMatchObject({ subject: 'Add cart discount', length: 17, tone: 'ok', needsBlank: false })
    expect(subjectInfo('x'.repeat(60)).tone).toBe('long')
    expect(subjectInfo('x'.repeat(73)).tone).toBe('over')
    expect(subjectInfo('Subject\nbody right away').needsBlank).toBe(true)
    expect(subjectInfo('Subject\n\nbody').needsBlank).toBe(false)
    expect(subjectInfo('修复购物车').length).toBe(5)
  })

  it('describes the branch chip', () => {
    expect(branchChip(st())).toMatchObject({ label: 'main', ahead: 2, behind: 1, dirty: 3, warn: false, title: 'On main · 2 ahead, 1 behind origin/main · 3 changed files' })
    expect(branchChip(st({ branch: undefined, detached: true, upstream: undefined, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [] }))).toMatchObject({
      label: 'abc1234 (detached)',
      title: 'Detached at abc1234 · clean working tree',
    })
    expect(branchChip(st({ upstream: undefined, operation: 'merge' }))!.title).toBe('On main · no upstream · 3 changed files · merge in progress')
    expect(branchChip(st({ operation: 'rebase' }))!.warn).toBe(true)
    expect(branchChip(null)).toBeNull()
  })

  it('parses git unified diffs into numbered rows with hunk gaps', () => {
    const d = [
      'diff --git a/a.js b/a.js',
      'index 1..2 100644',
      '--- a/a.js',
      '+++ b/a.js',
      '@@ -1,3 +1,3 @@',
      ' one',
      '-two',
      '+TWO',
      ' three',
      '@@ -10,2 +10,3 @@ function tail() {',
      ' ten',
      '+ten-and-a-half',
      ' eleven',
      '\\ No newline at end of file',
      '',
    ].join('\n')
    const rows = parseUnifiedDiff(d)
    expect(rows.map((r) => `${r.n}${r.sign}${r.text}`)).toEqual(['1 one', '2-two', '2+TWO', '3 three', '…@@ function tail() {', '10 ten', '11+ten-and-a-half', '12 eleven'])
    const created = parseUnifiedDiff('diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+a\n+b\n')
    expect(created).toEqual([
      { n: '1', sign: '+', text: 'a' },
      { n: '2', sign: '+', text: 'b' },
    ])
    expect(parseUnifiedDiff('@@ -5,1 +5,1 @@\n-x\n+y\n')[0]).toEqual({ n: '', sign: '…', text: '…' })
  })
})
