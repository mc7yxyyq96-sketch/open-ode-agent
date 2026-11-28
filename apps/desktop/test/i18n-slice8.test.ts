import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { deriveStarters, type WorkspaceProfile } from '../../../packages/core/src/context/workspace'
import { FALLBACK_STARTERS, localStarters, rebuildStarter } from '../src/renderer/src/lib/workspace'

afterEach(() => _resetLocale({ pref: 'en' }))

const base: WorkspaceProfile = {
  name: 'shop-web',
  stack: ['TypeScript', 'React', 'Vitest', 'Vite'],
  commands: { test: 'pnpm test', lint: 'pnpm lint' },
  git: { changed: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'] },
  todos: { count: 3, sample: ['src/a.ts:4', 'src/b.ts:9'] },
  hasReadme: false,
  hasTests: true,
  fileCount: 42,
}
const profiles: WorkspaceProfile[] = [
  base,
  { ...base, stack: [], commands: { typecheck: 'npm run typecheck' }, git: { changed: ['x.go'] }, todos: { count: 1, sample: ['x.go:1'] }, hasTests: false, fileCount: 1 },
  { ...base, commands: {}, hasTests: false, git: undefined, todos: { count: 0, sample: [] } },
  { ...base, fileCount: 0, stack: [], commands: {}, git: undefined, todos: { count: 0, sample: [] } },
]
const all = (p: WorkspaceProfile) => deriveStarters(p, 99)

describe('starters in the UI language (BL-107b slice 8)', () => {
  it('rebuilding in English reproduces the server text word for word (templates have not drifted)', () => {
    for (const p of profiles) for (const s of all(p)) expect(rebuildStarter(s, p)).toEqual(s)
  })
  it('English passes the server list through untouched', () => {
    const list = all(base)
    expect(localStarters(list, base)).toBe(list)
  })
  it('Chinese rebuilds title, prompt and evidence, keeping commands and file names', () => {
    _resetLocale({ pref: 'zh-CN' })
    for (const p of profiles)
      for (const s of all(p)) {
        const z = rebuildStarter(s, p)
        expect(z.id).toBe(s.id)
        expect(z.draft).toBe(s.draft)
        expect(z.prompt, s.id).not.toBe(s.prompt)
        expect(z.prompt, s.id).toMatch(/[\u4e00-\u9fff]/)
        expect(z.title, s.id).toMatch(/[\u4e00-\u9fff]/)
        if (s.detail && /^(Empty folder|No README|No tests found|\d+ (in code|files? changed|files?))$/.test(s.detail)) expect(z.detail, s.id).toMatch(/[\u4e00-\u9fff]/)
        else expect(z.detail).toBe(s.detail)
      }
    const [explain, review, tests] = localStarters(all(base), base)
    expect(explain!.title).toBe('讲解 shop-web')
    expect(explain!.prompt).toContain('shop-web（TypeScript、React、Vitest）')
    expect(review!.prompt).toContain('src/a.ts、src/b.ts、src/c.ts 等另外 1 个')
    expect(review!.detail).toBe('4 个文件有改动')
    expect(tests!.prompt).toContain('`pnpm test`')
    const scaffold = localStarters(all(profiles[3]!), profiles[3])[0]!
    expect(scaffold).toMatchObject({ id: 'scaffold', prompt: '在这个空文件夹中搭建一个新项目：', detail: '空文件夹', draft: true })
  })
  it('the offline fallback cards translate without a profile', () => {
    _resetLocale({ pref: 'zh-CN' })
    for (const s of localStarters(FALLBACK_STARTERS)) {
      expect(s.title).toMatch(/[\u4e00-\u9fff]/)
      expect(s.prompt).toMatch(/[\u4e00-\u9fff]/)
    }
  })
})

