import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveStarters, inspectWorkspace, type WorkspaceProfile } from '../src'

function dir(files: Record<string, string>) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-profile-'))
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
    fs.writeFileSync(path.join(d, f), t)
  }
  return d
}
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', a, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, stdio: 'pipe' })

const base: WorkspaceProfile = {
  name: 'p',
  stack: [],
  commands: {},
  todos: { count: 0, sample: [] },
  hasReadme: true,
  hasTests: true,
  fileCount: 10,
}

describe('inspectWorkspace', () => {
  it('profiles a pnpm TypeScript repo: stack, scripts, git changes and comment TODOs', async () => {
    const d = dir({
      'package.json': JSON.stringify({ name: 'tiny', description: 'A tiny lib', scripts: { test: 'vitest run', lint: 'eslint .', typecheck: 'tsc' }, devDependencies: { typescript: '5', vitest: '1', react: '19' } }),
      'pnpm-lock.yaml': '',
      'README.md': '# tiny\nTODO: not counted, docs are skipped',
      'src/a.ts': 'export const a = 1 // TODO tidy\nconst s = "TODO in a string is not a comment"\n',
      'src/b.test.ts': '# FIXME later\n',
    })
    git(d, 'init', '-q', '-b', 'main')
    git(d, 'add', '.')
    git(d, 'commit', '-qm', 'first commit')
    fs.writeFileSync(path.join(d, 'src/a.ts'), 'export const a = 2 // TODO tidy\n')
    const p = await inspectWorkspace(d)
    expect(p.name).toBe('tiny')
    expect(p.description).toBe('A tiny lib')
    expect(p.packageManager).toBe('pnpm')
    expect(p.stack).toEqual(expect.arrayContaining(['TypeScript', 'React', 'Vitest']))
    expect(p.commands.test).toBe('pnpm test')
    expect(p.commands.lint).toBe('pnpm lint')
    expect(p.git).toMatchObject({ branch: 'main', changed: ['src/a.ts'], lastCommit: 'first commit' })
    expect(p.todos.count).toBe(2)
    expect(p.todos.sample.every((s) => !s.startsWith('./') && !s.startsWith('README'))).toBe(true)
    expect(p.hasReadme).toBe(true)
    expect(p.hasTests).toBe(true)
  })

  it('profiles a Python project without git and ignores the npm placeholder test script', async () => {
    const py = dir({ 'pyproject.toml': '[project]\nname = "weather"\ndescription = "Forecasts"\ndependencies = ["fastapi"]\n[tool.pytest.ini_options]\n', 'weather/__init__.py': '' })
    const p = await inspectWorkspace(py)
    expect(p.name).toBe('weather')
    expect(p.stack).toEqual(expect.arrayContaining(['Python', 'FastAPI']))
    expect(p.commands.test).toContain('pytest')
    expect(p.git).toBeUndefined()
    expect(p.hasReadme).toBe(false)

    const npm = dir({ 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'echo "Error: no test specified" && exit 1' } }) })
    const q = await inspectWorkspace(npm)
    expect(q.commands.test).toBeUndefined()
    expect(q.packageManager).toBe('npm')
  })

  it('handles an empty folder', async () => {
    const p = await inspectWorkspace(dir({}))
    expect(p.fileCount).toBe(0)
    expect(deriveStarters(p).map((s) => s.id)).toEqual(['scaffold', 'plan'])
  })
})

describe('deriveStarters', () => {
  it('orders repo-specific starters and caps them, ending with a draft plan when there is room', () => {
    const full: WorkspaceProfile = {
      ...base,
      commands: { test: 'pnpm test', lint: 'pnpm lint' },
      git: { branch: 'main', changed: ['a.ts', 'b.ts'], lastCommit: 'x' },
      todos: { count: 3, sample: ['a.ts:1'] },
      hasReadme: false,
    }
    expect(deriveStarters(full).map((s) => s.id)).toEqual(['explain', 'review', 'tests', 'todos'])
    expect(deriveStarters(full, 9).map((s) => s.id)).toEqual(['explain', 'review', 'tests', 'todos', 'lint', 'readme', 'plan'])
    const tests = deriveStarters(full).find((s) => s.id === 'tests')!
    expect(tests.prompt).toContain('pnpm test')
    expect(tests.detail).toContain('pnpm test')
    const plan = deriveStarters(base).at(-1)!
    expect(plan).toMatchObject({ id: 'plan', draft: true })
  })

  it('suggests setting up tests when there are none', () => {
    const ids = deriveStarters({ ...base, hasTests: false }).map((s) => s.id)
    expect(ids).toContain('setup-tests')
    expect(ids).not.toContain('tests')
    expect(ids).not.toContain('review')
  })
})
