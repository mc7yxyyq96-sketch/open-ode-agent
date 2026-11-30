/**
 * The harness package under evolution: a separate local git repository at `~/.ode/harness-evolve/` in plugin layout
 * (`.ode-plugin/plugin.json`, `skills/<name>/SKILL.md`, `agents/<name>.md`). It has no remote and is never pushed.
 * Branch `evolve/main` holds the accepted generations; each candidate is drafted on its own branch `cand/<id>` in a
 * worktree under `.evolve/worktrees/` (ignored by the repo), and only a winner is fast-forwarded onto `evolve/main`.
 * Nothing here touches the app's install folder, the user's projects or the running app: the repo only becomes the
 * agent's harness when the user installs a reviewed commit as a plugin version (adopt.ts).
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { SelfImproveError } from '../selfimprove/common'

const run = promisify(execFile)

export const HARNESS_PLUGIN = 'ode-harness'
export const EVOLVE_BRANCH = 'evolve/main'
export const MAX_EDIT_LINES = 80
export const MAX_FILE_CHARS = 12_000

export const evolveDir = (home: string) => path.join(home, '.ode', 'harness-evolve')
/** working state next to the repo's files, ignored by git: history, status, STOP file, candidate worktrees */
export const evolveStateDir = (home: string) => path.join(evolveDir(home), '.evolve')
export const stopFile = (home: string) => path.join(evolveStateDir(home), 'STOP')

/** git with a fixed identity, no hooks, no signing, no prompts, never the network */
export async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Open Ode Agent', GIT_AUTHOR_EMAIL: 'harness-evolve@localhost', GIT_COMMITTER_NAME: 'Open Ode Agent', GIT_COMMITTER_EMAIL: 'harness-evolve@localhost' }
  const { stdout } = await run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always', ...args], { cwd, env, timeout: 30_000, maxBuffer: 16 << 20 })
  return stdout.trim()
}

const SEED_SKILL = `---
name: working-notes
description: Working habits for coding tasks in this workspace. Read before starting a change.
---

1. Read the files you will change and the tests that cover them before editing.
2. Make the smallest change that solves the task.
3. Run the project's check or test command and read its output before saying you are done.
`

/** a harness file path the evolution may write: skills/<name>/SKILL.md or agents/<name>.md */
export function isHarnessPath(rel: string): boolean {
  const p = rel.replace(/\\/g, '/')
  return /^skills\/[a-z0-9][a-z0-9-]{0,47}\/SKILL\.md$/.test(p) || /^agents\/[a-z0-9][a-z0-9-]{0,47}\.md$/.test(p)
}

export interface HarnessFile {
  path: string
  text: string
}

/** the harness files of a checkout (only the paths the evolution may write) */
export function harnessFiles(dir: string): HarnessFile[] {
  const out: HarnessFile[] = []
  const skills = path.join(dir, 'skills')
  if (fs.existsSync(skills)) for (const s of fs.readdirSync(skills).sort()) {
    const rel = `skills/${s}/SKILL.md`
    if (isHarnessPath(rel) && fs.existsSync(path.join(dir, rel))) out.push({ path: rel, text: fs.readFileSync(path.join(dir, rel), 'utf8') })
  }
  const agents = path.join(dir, 'agents')
  if (fs.existsSync(agents)) for (const a of fs.readdirSync(agents).sort()) {
    const rel = `agents/${a}`
    if (isHarnessPath(rel)) out.push({ path: rel, text: fs.readFileSync(path.join(dir, rel), 'utf8') })
  }
  return out
}

/** refuse to work in a repo that has a remote (it must stay local) */
export async function assertLocalOnly(dir: string): Promise<void> {
  const remotes = await git(dir, ['remote'])
  if (remotes) throw new SelfImproveError(`${dir} has a git remote (${remotes.split('\n')[0]}). Harness evolution only works on a local repository; remove the remote first.`, 'unsafe')
}

/** create the repo with a small seed harness, or return the existing one */
export async function ensureHarnessRepo(home: string): Promise<string> {
  const dir = evolveDir(home)
  if (fs.existsSync(path.join(dir, '.git'))) {
    await assertLocalOnly(dir)
    return dir
  }
  fs.mkdirSync(path.join(dir, 'skills', 'working-notes'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.ode-plugin'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.ode-plugin', 'plugin.json'), `${JSON.stringify({ name: HARNESS_PLUGIN, version: '0.1.0', description: 'Skills and sub-agent roles evolved on this computer (Open Ode Agent harness evolution).' }, null, 2)}\n`)
  fs.writeFileSync(path.join(dir, 'skills', 'working-notes', 'SKILL.md'), SEED_SKILL)
  fs.writeFileSync(path.join(dir, 'agents', '.gitkeep'), '')
  fs.writeFileSync(path.join(dir, '.gitignore'), '.evolve/\n')
  await git(dir, ['init', '-q', '-b', EVOLVE_BRANCH])
  await git(dir, ['add', '-A'])
  await git(dir, ['commit', '-q', '-m', 'seed harness'])
  return dir
}

export async function headOf(dir: string, ref = EVOLVE_BRANCH): Promise<string> {
  return git(dir, ['rev-parse', ref])
}

export function pluginVersion(dir: string): string {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(dir, '.ode-plugin', 'plugin.json'), 'utf8')).version ?? '0.1.0')
  } catch {
    return '0.1.0'
  }
}

const bump = (v: string) => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '0.1.1'
}

export interface HarnessEdit {
  /** skills/<name>/SKILL.md or agents/<name>.md */
  path: string
  /** the whole new file ('' = delete it) */
  text: string
  /** why this should help (recorded with the result) */
  hypothesis: string
}

/** a candidate checkout */
export interface Draft {
  id: string
  branch: string
  dir: string
  base: string
}

/** a new worktree on `cand/<id>` from the current `evolve/main` */
export async function draftCandidate(home: string, id: string): Promise<Draft> {
  const repo = evolveDir(home)
  const base = await headOf(repo)
  const dir = path.join(evolveStateDir(home), 'worktrees', id)
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  await git(repo, ['worktree', 'add', '-q', '-b', `cand/${id}`, dir, base])
  return { id, branch: `cand/${id}`, dir, base }
}

/** count changed lines between two texts (a small, line-based LCS bound) */
export function changedLines(a: string, b: string): number {
  const x = a ? a.split('\n') : []
  const y = b ? b.split('\n') : []
  const n = x.length
  const m = y.length
  if (n * m > 4_000_000) return n + m
  let prev = new Array(m + 1).fill(0)
  for (let i = 1; i <= n; i++) {
    const cur = new Array(m + 1).fill(0)
    for (let j = 1; j <= m; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    prev = cur
  }
  return n + m - 2 * prev[m]
}

/** why an edit is refused before anything is written, or undefined */
export function editProblem(e: HarnessEdit, current: string | undefined): string | undefined {
  if (!isHarnessPath(e.path)) return `${e.path} is not a harness file (skills/<name>/SKILL.md or agents/<name>.md)`
  if (!e.hypothesis?.trim()) return 'it has no hypothesis'
  if (e.text.length > MAX_FILE_CHARS) return `the file is longer than ${MAX_FILE_CHARS} characters`
  if (e.text === (current ?? '')) return 'it changes nothing'
  if (!e.text && current === undefined) return 'it deletes a file that does not exist'
  if (e.text && e.path.startsWith('skills/') && !/^---\s*\n[\s\S]*?\n---/.test(e.text)) return 'a skill needs front matter (--- name / description ---)'
  const n = changedLines(current ?? '', e.text)
  if (n > MAX_EDIT_LINES) return `it changes ${n} lines; one step may change at most ${MAX_EDIT_LINES}`
  return undefined
}

/** write one edit into a draft, bump the plugin version and commit; returns the commit */
export async function commitEdit(d: Draft, e: HarnessEdit): Promise<string> {
  const file = path.join(d.dir, e.path)
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined
  const bad = editProblem(e, cur)
  if (bad) throw new SelfImproveError(bad, 'bad-input')
  if (e.text) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, e.text)
  } else fs.rmSync(file)
  const pj = path.join(d.dir, '.ode-plugin', 'plugin.json')
  const manifest = JSON.parse(fs.readFileSync(pj, 'utf8'))
  manifest.version = bump(String(manifest.version ?? '0.1.0'))
  fs.writeFileSync(pj, `${JSON.stringify(manifest, null, 2)}\n`)
  await git(d.dir, ['add', '-A'])
  await git(d.dir, ['commit', '-q', '-m', `${e.path}: ${e.hypothesis.replace(/\s+/g, ' ').slice(0, 200)}`])
  return git(d.dir, ['rev-parse', 'HEAD'])
}

/** fast-forward `evolve/main` to the winner (the repo's own checkout stays on evolve/main) */
export async function promote(home: string, d: Draft): Promise<string> {
  const repo = evolveDir(home)
  const head = await headOf(repo)
  if (head !== d.base) throw new SelfImproveError('evolve/main moved while the candidate was evaluated', 'state')
  await git(repo, ['merge', '-q', '--ff-only', d.branch])
  return headOf(repo)
}

/** remove a draft's worktree and branch */
export async function discard(home: string, d: Draft): Promise<void> {
  const repo = evolveDir(home)
  await git(repo, ['worktree', 'remove', '--force', d.dir]).catch(() => fs.rmSync(d.dir, { recursive: true, force: true }))
  await git(repo, ['worktree', 'prune']).catch(() => {})
  await git(repo, ['branch', '-D', d.branch]).catch(() => {})
}

/** the accepted generations, newest first */
export async function generations(home: string, limit = 50): Promise<Array<{ commit: string; at: string; subject: string; version?: string }>> {
  const repo = evolveDir(home)
  if (!fs.existsSync(path.join(repo, '.git'))) return []
  // the repo may be in the middle of being created
  const out = await git(repo, ['log', `-${limit}`, '--format=%H%x09%cI%x09%s', EVOLVE_BRANCH]).catch(() => '')
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [commit, at, ...s] = l.split('\t')
      return { commit: commit!, at: at!, subject: s.join('\t') }
    })
}

/** reset evolve/main to an earlier accepted generation (local repo only; the commits stay reachable in the reflog) */
export async function resetTo(home: string, commit: string): Promise<string> {
  const repo = evolveDir(home)
  if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new SelfImproveError('Give a commit id.', 'bad-input')
  await git(repo, ['merge-base', '--is-ancestor', commit, EVOLVE_BRANCH]).catch(() => {
    throw new SelfImproveError(`${commit} is not an earlier generation of evolve/main.`, 'bad-input')
  })
  await git(repo, ['reset', '-q', '--hard', commit])
  return headOf(repo)
}
