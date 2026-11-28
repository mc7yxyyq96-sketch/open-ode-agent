import { describe, expect, it } from 'vitest'
import type { WorkspaceProfile } from '@ode/core'
import type { SessionSummary } from '@ode/server'
import { FALLBACK_STARTERS, projectFacts, recentProjects, starterHotkey } from '../src/renderer/src/lib/workspace'

const sess = (cwd: string, updatedAt: string, title = cwd) => ({ cwd, updatedAt, createdAt: updatedAt, title }) as unknown as SessionSummary

describe('recent projects', () => {
  it('groups sessions by folder, newest first, counts them and excludes the current folder', () => {
    const r = recentProjects([sess('/a', '2026-01-01T00:00:00Z', 'old a'), sess('/b', '2026-01-03T00:00:00Z'), sess('/a', '2026-01-05T00:00:00Z', 'new a'), sess('/c', '2026-01-02T00:00:00Z')])
    expect(r.map((p) => p.cwd)).toEqual(['/a', '/b', '/c'])
    expect(r[0]).toMatchObject({ n: 2, title: 'new a', at: '2026-01-05T00:00:00Z' })
    expect(recentProjects([sess('/a', '2026-01-01T00:00:00Z'), sess('/b', '2026-01-02T00:00:00Z')], { exclude: '/b' }).map((p) => p.cwd)).toEqual(['/a'])
    expect(recentProjects([sess('/a', '2026-01-01T00:00:00Z'), sess('/b', '2026-01-02T00:00:00Z')], { limit: 1 })).toHaveLength(1)
  })
})

describe('project facts', () => {
  const p: WorkspaceProfile = { name: 'x', stack: ['TypeScript', 'React', 'Vite', 'Vitest', 'Tailwind'], packageManager: 'pnpm', commands: {}, git: { branch: 'main', changed: ['a', 'b'], lastCommit: 'fix' }, todos: { count: 0, sample: [] }, hasReadme: true, hasTests: true, fileCount: 3 }
  it('shows branch, change count, up to four stack items and the package manager', () => {
    expect(projectFacts(p).map((f) => `${f.kind}:${f.label}`)).toEqual(['branch:main', 'changed:2 changed', 'stack:TypeScript', 'stack:React', 'stack:Vite', 'stack:Vitest', 'pm:pnpm'])
    expect(projectFacts(p)[0].title).toContain('fix')
  })
  it('marks a clean tree and omits git facts outside a repo', () => {
    expect(projectFacts({ ...p, git: { branch: 'dev', changed: [], lastCommit: '' } })[1]).toMatchObject({ kind: 'clean' })
    expect(projectFacts({ ...p, git: undefined }).some((f) => f.kind === 'branch' || f.kind === 'clean')).toBe(false)
  })
})

describe('starter hotkeys', () => {
  const k = (code: string, o: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({ code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...o })
  it('Alt+digit works from the composer; bare digits only outside text fields', () => {
    expect(starterHotkey(k('Digit2', { altKey: true }), true, 4, true)).toBe(1)
    expect(starterHotkey(k('Digit2'), true, 4, true)).toBeUndefined()
    expect(starterHotkey(k('Numpad1'), false, 4, true)).toBe(0)
  })
  it('never fires with text in the composer, other modifiers, or out of range', () => {
    expect(starterHotkey(k('Digit1', { altKey: true }), true, 4, false)).toBeUndefined()
    expect(starterHotkey(k('Digit1', { ctrlKey: true }), false, 4, true)).toBeUndefined()
    expect(starterHotkey(k('Digit1', { altKey: true, shiftKey: true }), true, 4, true)).toBeUndefined()
    expect(starterHotkey(k('Digit5'), false, 4, true)).toBeUndefined()
    expect(starterHotkey(k('KeyA', { altKey: true }), true, 4, true)).toBeUndefined()
  })
  it('fallback starters end with a draft plan', () => {
    expect(FALLBACK_STARTERS).toHaveLength(4)
    expect(FALLBACK_STARTERS.at(-1)).toMatchObject({ id: 'plan', draft: true })
  })
})
