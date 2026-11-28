import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { listWorkspaceFiles } from '../tools/files'
import { runRg } from '../tools/util'

/** What a quick, read-only look at a project folder tells us (for repo-derived starter prompts). */
export interface WorkspaceProfile {
  /** package / crate / project name, or the folder name */
  name: string
  description?: string
  /** languages, frameworks and test runners, most important first (max 6) */
  stack: string[]
  packageManager?: string
  /** shell commands to run the project's own scripts */
  commands: { test?: string; lint?: string; typecheck?: string; build?: string }
  git?: { branch?: string; changed: string[]; lastCommit?: string }
  todos: { count: number; sample: string[] }
  hasReadme: boolean
  hasTests: boolean
  /** number of listed (non-ignored) files, capped */
  fileCount: number
}

export type StarterKind = 'explain' | 'review' | 'tests' | 'setup-tests' | 'todos' | 'lint' | 'readme' | 'scaffold' | 'plan'

export interface Starter {
  id: StarterKind
  title: string
  /** full prompt; when `draft` is true it is put in the composer for the user to finish instead of being sent */
  prompt: string
  /** short evidence shown on the card, e.g. "pnpm test" or "3 files changed" */
  detail?: string
  draft?: boolean
}

const MAX_FILES = 5000
const readText = (f: string) => {
  try {
    const st = fs.statSync(f)
    return st.isFile() && st.size < 512_000 ? fs.readFileSync(f, 'utf8') : undefined
  } catch {
    return undefined
  }
}
const exists = (cwd: string, f: string) => fs.existsSync(path.join(cwd, f))

function git(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 3000, maxBuffer: 1_000_000, windowsHide: true }, (err, stdout) => resolve(err ? undefined : stdout))
  })
}

function runScript(pm: string, script: string) {
  if (script === 'test' && pm !== 'bun') return `${pm} test`
  return pm === 'npm' || pm === 'bun' ? `${pm} run ${script}` : `${pm} ${script}`
}

const JS_STACK: [string, string][] = [
  ['next', 'Next.js'],
  ['react', 'React'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
  ['electron', 'Electron'],
  ['express', 'Express'],
  ['hono', 'Hono'],
  ['vite', 'Vite'],
  ['vitest', 'Vitest'],
  ['jest', 'Jest'],
]

function inspectNode(cwd: string, p: WorkspaceProfile) {
  const raw = readText(path.join(cwd, 'package.json'))
  if (raw === undefined) return false
  let pkg: any = {}
  try {
    pkg = JSON.parse(raw)
  } catch {
    pkg = {}
  }
  if (typeof pkg.name === 'string' && pkg.name) p.name = pkg.name
  if (typeof pkg.description === 'string' && pkg.description) p.description = pkg.description
  const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }
  const pmField = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : undefined
  p.packageManager =
    pmField && ['pnpm', 'npm', 'yarn', 'bun'].includes(pmField)
      ? pmField
      : exists(cwd, 'pnpm-lock.yaml')
        ? 'pnpm'
        : exists(cwd, 'yarn.lock')
          ? 'yarn'
          : exists(cwd, 'bun.lockb') || exists(cwd, 'bun.lock')
            ? 'bun'
            : 'npm'
  p.stack.push(deps.typescript || exists(cwd, 'tsconfig.json') ? 'TypeScript' : 'JavaScript')
  for (const [dep, label] of JS_STACK) if (deps[dep]) p.stack.push(label)
  const scripts: Record<string, string> = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
  const pm = p.packageManager!
  // npm's placeholder test script is not a real test command
  if (scripts.test && !/no test specified/.test(scripts.test)) p.commands.test = runScript(pm, 'test')
  if (scripts.lint) p.commands.lint = runScript(pm, 'lint')
  if (scripts.typecheck) p.commands.typecheck = runScript(pm, 'typecheck')
  if (scripts.build) p.commands.build = runScript(pm, 'build')
  return true
}

const tomlString = (text: string, key: string) => text.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"\\n]*)"`, 'm'))?.[1]

function inspectPython(cwd: string, p: WorkspaceProfile, files: string[]) {
  const pyproject = readText(path.join(cwd, 'pyproject.toml'))
  const reqs = readText(path.join(cwd, 'requirements.txt')) ?? ''
  if (pyproject === undefined && !exists(cwd, 'setup.py') && !exists(cwd, 'requirements.txt')) return false
  const text = (pyproject ?? '') + '\n' + reqs
  if (pyproject) {
    p.name = tomlString(pyproject, 'name') ?? p.name
    p.description = tomlString(pyproject, 'description') ?? p.description
  }
  p.packageManager = exists(cwd, 'uv.lock') ? 'uv' : exists(cwd, 'poetry.lock') ? 'poetry' : 'pip'
  p.stack.push('Python')
  for (const [re, label] of [
    [/\bdjango\b/i, 'Django'],
    [/\bfastapi\b/i, 'FastAPI'],
    [/\bflask\b/i, 'Flask'],
  ] as const)
    if (re.test(text)) p.stack.push(label)
  const run = p.packageManager === 'uv' ? 'uv run ' : p.packageManager === 'poetry' ? 'poetry run ' : ''
  const pytest = /pytest/.test(text) || files.some((f) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(f)) || exists(cwd, 'pytest.ini')
  if (pytest) {
    p.stack.push('pytest')
    p.commands.test = `${run}pytest`
  }
  if (/\bruff\b/.test(text)) p.commands.lint = `${run}ruff check .`
  if (/\bmypy\b/.test(text)) p.commands.typecheck = `${run}mypy .`
  return true
}

function inspectRust(cwd: string, p: WorkspaceProfile) {
  const cargo = readText(path.join(cwd, 'Cargo.toml'))
  if (cargo === undefined) return false
  p.name = tomlString(cargo, 'name') ?? p.name
  p.description = tomlString(cargo, 'description') ?? p.description
  p.packageManager = 'cargo'
  p.stack.push('Rust')
  p.commands.test = 'cargo test'
  p.commands.lint = 'cargo clippy'
  p.commands.build = 'cargo build'
  return true
}

function inspectGo(cwd: string, p: WorkspaceProfile) {
  const mod = readText(path.join(cwd, 'go.mod'))
  if (mod === undefined) return false
  const m = mod.match(/^module\s+(\S+)/m)?.[1]
  if (m) p.name = m.split('/').pop() || p.name
  p.packageManager = 'go'
  p.stack.push('Go')
  p.commands.test = 'go test ./...'
  p.commands.lint = 'go vet ./...'
  p.commands.build = 'go build ./...'
  return true
}

/** a TODO-style marker right after a comment opener (`//`, `#`, `/*`, `*`, `--`, `;`, `<!--`), so prose and strings don't count */
const TODO_RE = '(//|#|/\\*|^\\s*\\*|--|;|<!--)\\s*(TODO|FIXME|XXX|HACK)\\b'

const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/

/**
 * Read-only look at a folder: manifest files, git state, TODO comments. Never throws and never runs project code
 * (only `git` and ripgrep); every probe is optional, so a plain folder still gets a profile.
 */
export async function inspectWorkspace(cwd: string, o: { signal?: AbortSignal } = {}): Promise<WorkspaceProfile> {
  const p: WorkspaceProfile = { name: path.basename(cwd) || cwd, stack: [], commands: {}, todos: { count: 0, sample: [] }, hasReadme: false, hasTests: false, fileCount: 0 }
  const [listing, gitOut, todoOut] = await Promise.all([
    listWorkspaceFiles(cwd, { limit: MAX_FILES, signal: o.signal }),
    (async () => {
      const top = await git(cwd, ['rev-parse', '--show-toplevel'])
      if (top === undefined) return undefined
      const [branch, status, last] = await Promise.all([
        git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
        git(cwd, ['status', '--porcelain=v1', '--untracked-files=normal', '--', '.']),
        git(cwd, ['log', '-1', '--format=%s']),
      ])
      return { branch, status, last }
    })(),
    runRg(['--no-heading', '--no-require-git', '--line-number', '--max-columns', '200', '--max-filesize', '1M', '--glob', '!.git/', '--glob', '!*.{md,mdx,txt,rst,lock,svg,json}', '-e', TODO_RE, '.'], cwd, o.signal).catch(() => undefined),
  ])
  const files = listing.files
  p.fileCount = files.length
  p.hasReadme = files.some((f) => /^readme(\.[a-z]+)?$/i.test(f))
  p.hasTests = files.some((f) => TEST_FILE.test(f))
  if (!inspectNode(cwd, p) && !inspectPython(cwd, p, files) && !inspectRust(cwd, p)) inspectGo(cwd, p)
  // a Makefile `test:` target is a reasonable fallback for projects without a manifest-defined test command
  if (!p.commands.test && /^test:/m.test(readText(path.join(cwd, 'Makefile')) ?? '')) p.commands.test = 'make test'
  if (p.commands.test) p.hasTests = true
  p.stack = [...new Set(p.stack)].slice(0, 6)
  if (gitOut) {
    const changed = (gitOut.status ?? '')
      .split('\n')
      .filter((l) => l.length > 3)
      .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop()!)
    const branch = gitOut.branch?.trim()
    p.git = { branch: branch && branch !== 'HEAD' ? branch : undefined, changed, lastCommit: gitOut.last?.trim() || undefined }
  }
  if (todoOut && todoOut.code === 0) {
    const lines = todoOut.stdout.split('\n').filter(Boolean)
    p.todos = { count: lines.length, sample: lines.slice(0, 3).map((l) => l.split(':').slice(0, 2).join(':').replace(/\\/g, '/').replace(/^\.\//, '')) }
  }
  return p
}

const list = (xs: string[], n = 3) => xs.slice(0, n).join(', ') + (xs.length > n ? `, +${xs.length - n} more` : '')
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Up to `max` starter prompts that fit this project, most useful first. Pure; the desktop and CLI share it. */
export function deriveStarters(p: WorkspaceProfile, max = 4): Starter[] {
  const out: Starter[] = []
  if (p.fileCount === 0) {
    out.push({ id: 'scaffold', title: 'Start a new project', prompt: 'Set up a new project in this empty folder: ', detail: 'Empty folder', draft: true })
  } else {
    const what = p.stack.length ? ` (${p.stack.slice(0, 3).join(', ')})` : ''
    out.push({
      id: 'explain',
      title: `Explain ${p.name}`,
      prompt: `Give me a tour of ${p.name}${what}: what it does, the main modules and how they fit together, how to build and run it, and where I should start reading.`,
      detail: p.stack[0] ? p.stack.slice(0, 2).join(' · ') : plural(p.fileCount, 'file'),
    })
  }
  const changed = p.git?.changed ?? []
  if (changed.length)
    out.push({
      id: 'review',
      title: 'Review my changes',
      prompt: `Review my ${plural(changed.length, 'uncommitted change')} (${list(changed)}) for bugs, missing tests and edge cases. Don't edit anything yet; list findings by severity with file and line.`,
      detail: `${plural(changed.length, 'file')} changed`,
    })
  if (p.commands.test)
    out.push({
      id: 'tests',
      title: 'Run the tests and fix failures',
      prompt: `Run \`${p.commands.test}\`. If anything fails, find the root cause, fix it, and rerun until the suite passes. Don't weaken or skip tests.`,
      detail: p.commands.test,
    })
  else if (p.fileCount > 0 && !p.hasTests)
    out.push({
      id: 'setup-tests',
      title: 'Set up tests',
      prompt: `This project has no tests yet. Pick a test setup that fits${p.stack.length ? ` the ${p.stack.slice(0, 2).join(' + ')} stack` : ' it'}, add it with a test script, and write first tests for the most important module.`,
      detail: 'No tests found',
    })
  if (p.todos.count)
    out.push({
      id: 'todos',
      title: 'Work through TODOs',
      prompt: `There ${p.todos.count === 1 ? 'is 1 TODO/FIXME comment' : `are ${p.todos.count} TODO/FIXME comments`} in the code (e.g. ${p.todos.sample.join(', ')}). List them grouped by file with a one-line assessment each, then propose which to tackle first.`,
      detail: `${p.todos.count} in code`,
    })
  const check = p.commands.lint ?? p.commands.typecheck
  if (check)
    out.push({
      id: 'lint',
      title: p.commands.lint ? 'Fix lint warnings' : 'Fix type errors',
      prompt: `Run \`${check}\` and fix what it reports, starting with real bugs. Keep each fix minimal and rerun until it is clean.`,
      detail: check,
    })
  if (p.fileCount > 0 && !p.hasReadme)
    out.push({ id: 'readme', title: 'Write a README', prompt: `Write a README.md for ${p.name}: what it is, how to install, build, run and test it, and the project layout. Base every command on the actual files.`, detail: 'No README' })
  out.push({ id: 'plan', title: 'Plan a change', prompt: 'Before changing anything, propose a step-by-step plan for: ', draft: true })
  // the plan card is the catch-all, so keep it last and only when there is room
  const body = out.filter((s) => s.id !== 'plan').slice(0, max)
  return body.length < max ? [...body, out[out.length - 1]!] : body
}
