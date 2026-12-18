import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { generateText, type LanguageModel } from 'ai'

/**
 * Local git service for the Git panel: status, stage/unstage, per-file diff, commit and an
 * AI-drafted commit message. Git always runs with an argv array (never a shell), with prompts and
 * optional locks off. There is deliberately no push, pull, reset or discard here.
 */

export type GitChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflicted'

export interface GitFile {
  /** path relative to the repo root (forward slashes) */
  path: string
  /** rename/copy source */
  from?: string
  kind: GitChangeKind
  /** lines added/removed (undefined for binary files or when unknown) */
  adds?: number
  dels?: number
  binary?: boolean
}

export interface GitStatus {
  root: string
  /** branch name; undefined when detached */
  branch?: string
  /** short HEAD sha; undefined before the first commit */
  head?: string
  detached: boolean
  upstream?: string
  ahead: number
  behind: number
  staged: GitFile[]
  unstaged: GitFile[]
  untracked: GitFile[]
  conflicted: GitFile[]
  /** stash entries */
  stashes: number
  /** last commit subject on HEAD */
  lastCommit?: { sha: string; subject: string; at: string }
  /** an operation in progress (merge, rebase, cherry-pick, revert, bisect) */
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect'
}

export type GitErrorCode =
  | 'not-a-repo'
  | 'bad-path'
  | 'nothing-staged'
  | 'empty-message'
  | 'conflicts'
  | 'failed'
  // worktrees
  | 'not-found'
  | 'no-commits'
  | 'dirty'
  | 'dirty-target'
  | 'unmerged'
  | 'verification-required'
  | 'verification-stale'
  | 'nothing-to-merge'
  | 'busy'

export class GitError extends Error {
  constructor(
    message: string,
    public code: GitErrorCode = 'failed',
    /** extra detail for the UI (e.g. the conflicting files of a worktree merge) */
    public files?: string[],
  ) {
    super(message)
  }
}

const MAX_BUFFER = 20_000_000
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LC_ALL: 'C' }

interface RunOpts {
  input?: string
  /** exit codes that are not errors (git diff --no-index exits 1 when files differ) */
  ok?: number[]
  timeoutMs?: number
}

export function runGit(cwd: string, args: string[], o: RunOpts = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args],
      { cwd, timeout: o.timeoutMs ?? 15_000, maxBuffer: MAX_BUFFER, windowsHide: true, env: { ...process.env, ...GIT_ENV } },
      (err, stdout, stderr) => {
        const code = err ? ((err as { code?: unknown }).code ?? 1) : 0
        if (!err || (typeof code === 'number' && o.ok?.includes(code))) return resolve(stdout)
        const msg = (stderr || (err as Error).message || '').trim().split('\n').filter(Boolean).slice(-3).join('\n')
        reject(new GitError(msg || `git ${args[0]} failed`))
      },
    )
    // a command that exits without reading its input must not crash the server (EPIPE on stdin)
    child.stdin?.on('error', () => {})
    if (o.input !== undefined) child.stdin?.end(o.input)
  })
}

/** Repo root for a folder, or undefined when it is not inside a work tree. */
export async function gitRoot(cwd: string): Promise<string | undefined> {
  try {
    const out = (await runGit(cwd, ['rev-parse', '--show-toplevel'])).trim()
    return out ? path.resolve(out) : undefined
  } catch {
    return undefined
  }
}

async function requireRoot(cwd: string) {
  const root = await gitRoot(cwd)
  if (!root) throw new GitError(`not a git repository: ${cwd}`, 'not-a-repo')
  return root
}

const KIND: Record<string, GitChangeKind> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'typechange' }

/** Parse `git status --porcelain=v2 --branch --show-stash -z` output. Exported for tests. */
export function parsePorcelainV2(out: string) {
  const r = {
    branch: undefined as string | undefined,
    oid: undefined as string | undefined,
    upstream: undefined as string | undefined,
    ahead: 0,
    behind: 0,
    stashes: 0,
    staged: [] as GitFile[],
    unstaged: [] as GitFile[],
    untracked: [] as GitFile[],
    conflicted: [] as GitFile[],
  }
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!
    if (!line) continue
    if (line.startsWith('# ')) {
      const [, key, ...rest] = line.split(' ')
      const v = rest.join(' ')
      if (key === 'branch.oid') r.oid = v === '(initial)' ? undefined : v
      else if (key === 'branch.head') r.branch = v === '(detached)' ? undefined : v
      else if (key === 'branch.upstream') r.upstream = v
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(v)
        if (m) ((r.ahead = Number(m[1])), (r.behind = Number(m[2])))
      } else if (key === 'stash') r.stashes = Number(v) || 0
      continue
    }
    const t = line[0]
    if (t === '?') r.untracked.push({ path: line.slice(2), kind: 'untracked' })
    else if (t === '1' || t === '2') {
      // 1 XY sub mH mI mW hH hI path | 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const f = line.split(' ')
      const xy = f[1]!
      const p = f.slice(t === '1' ? 8 : 9).join(' ')
      const from = t === '2' ? parts[++i] : undefined
      const x = xy[0]!
      const y = xy[1]!
      if (x !== '.') r.staged.push({ path: p, kind: KIND[x] ?? 'modified', ...(from && (x === 'R' || x === 'C') ? { from } : {}) })
      if (y !== '.') r.unstaged.push({ path: p, kind: KIND[y] ?? 'modified', ...(from && x === '.' && (y === 'R' || y === 'C') ? { from } : {}) })
    } else if (t === 'u') {
      const f = line.split(' ')
      r.conflicted.push({ path: f.slice(10).join(' '), kind: 'conflicted' })
    }
  }
  return r
}

/** Parse `git diff --numstat -z` into path → counts (renames keyed by the new path). Exported for tests. */
export function parseNumstat(out: string): Map<string, { adds?: number; dels?: number; binary?: boolean }> {
  const m = new Map<string, { adds?: number; dels?: number; binary?: boolean }>()
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!
    if (!rec) continue
    const mm = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(rec)
    if (!mm) continue
    let p = mm[3]!
    // rename: empty path, then old and new as separate NUL fields
    if (!p) {
      i += 2
      p = parts[i] ?? ''
    }
    const binary = mm[1] === '-'
    m.set(p, binary ? { binary } : { adds: Number(mm[1]), dels: Number(mm[2]) })
  }
  return m
}

const MAX_COUNT_BYTES = 2_000_000
function countLines(file: string): { adds?: number; binary?: boolean } {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > MAX_COUNT_BYTES) return {}
    const buf = fs.readFileSync(file)
    if (buf.subarray(0, 8000).includes(0)) return { binary: true }
    if (!buf.length) return { adds: 0 }
    let n = 0
    for (const b of buf) if (b === 10) n++
    return { adds: buf[buf.length - 1] === 10 ? n : n + 1 }
  } catch {
    return {}
  }
}

async function detectOperation(root: string): Promise<GitStatus['operation']> {
  let gitDir: string
  try {
    gitDir = path.resolve(root, (await runGit(root, ['rev-parse', '--git-dir'])).trim())
  } catch {
    return undefined
  }
  const has = (f: string) => fs.existsSync(path.join(gitDir, f))
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase'
  if (has('MERGE_HEAD')) return 'merge'
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (has('REVERT_HEAD')) return 'revert'
  if (has('BISECT_LOG')) return 'bisect'
  return undefined
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
  const root = await requireRoot(cwd)
  const [st, unstagedNum, stagedNum, last, operation] = await Promise.all([
    runGit(root, ['status', '--porcelain=v2', '--branch', '--show-stash', '--untracked-files=all', '-z']),
    runGit(root, ['diff', '--numstat', '-z', '-M']).catch(() => ''),
    runGit(root, ['diff', '--cached', '--numstat', '-z', '-M']).catch(() => ''),
    runGit(root, ['log', '-1', '--format=%h%x00%s%x00%cI']).catch(() => ''),
    detectOperation(root),
  ])
  const p = parsePorcelainV2(st)
  const un = parseNumstat(unstagedNum)
  const sn = parseNumstat(stagedNum)
  for (const f of p.staged) Object.assign(f, sn.get(f.path))
  for (const f of p.unstaged) Object.assign(f, un.get(f.path))
  for (const f of p.untracked.slice(0, 500)) Object.assign(f, countLines(path.join(root, f.path)))
  const [sha, subject, at] = last.trim().split('\0')
  return {
    root,
    branch: p.branch,
    head: p.oid?.slice(0, 7),
    detached: !p.branch && !!p.oid,
    upstream: p.upstream,
    ahead: p.ahead,
    behind: p.behind,
    staged: p.staged,
    unstaged: p.unstaged,
    untracked: p.untracked,
    conflicted: p.conflicted,
    stashes: p.stashes,
    ...(sha && subject !== undefined ? { lastCommit: { sha, subject, at: at ?? '' } } : {}),
    ...(operation ? { operation } : {}),
  }
}

/** Validate repo-relative paths: no absolute paths, no escaping the root, no option look-alikes. */
export function checkPaths(root: string, paths: unknown): string[] {
  if (!Array.isArray(paths) || !paths.length) throw new GitError('paths must be a non-empty array', 'bad-path')
  if (paths.length > 2000) throw new GitError('too many paths', 'bad-path')
  return paths.map((p) => {
    if (typeof p !== 'string' || !p || p.includes('\0')) throw new GitError('bad path', 'bad-path')
    if (path.isAbsolute(p)) throw new GitError(`path must be relative to the repo: ${p}`, 'bad-path')
    const abs = path.resolve(root, p)
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new GitError(`path is outside the repo: ${p}`, 'bad-path')
    return path.relative(root, abs).split(path.sep).join('/') || '.'
  })
}

async function hasHead(root: string) {
  try {
    await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD'])
    return true
  } catch {
    return false
  }
}

/** Stage paths (new, modified and deleted files alike). */
export async function gitStage(cwd: string, paths: unknown) {
  const root = await requireRoot(cwd)
  const ps = checkPaths(root, paths)
  await runGit(root, ['add', '-A', '--', ...ps])
  return gitStatus(root)
}

/** Unstage paths; the working tree is left untouched. Works before the first commit too. */
export async function gitUnstage(cwd: string, paths: unknown) {
  const root = await requireRoot(cwd)
  const ps = checkPaths(root, paths)
  if (await hasHead(root)) await runGit(root, ['restore', '--staged', '--', ...ps])
  else await runGit(root, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...ps])
  return gitStatus(root)
}

const MAX_DIFF = 400_000

export interface GitDiff {
  path: string
  staged: boolean
  /** unified diff text (no color), clipped */
  diff: string
  truncated: boolean
  binary: boolean
}

/** Unified diff of one file: staged (index vs HEAD) or unstaged (worktree vs index; untracked vs nothing). */
export async function gitDiff(cwd: string, file: string, staged = false): Promise<GitDiff> {
  const root = await requireRoot(cwd)
  const [p] = checkPaths(root, [file])
  let out: string
  if (staged) out = await runGit(root, ['diff', '--cached', '--no-ext-diff', '-M', '--', p!])
  else {
    const tracked = await runGit(root, ['ls-files', '--', p!]).then((s) => !!s.trim())
    out = tracked
      ? await runGit(root, ['diff', '--no-ext-diff', '--', p!])
      : await runGit(root, ['diff', '--no-ext-diff', '--no-index', '--', '/dev/null', p!], { ok: [1] })
  }
  const binary = /^Binary files .* differ$/m.test(out)
  const truncated = out.length > MAX_DIFF
  return { path: p!, staged, diff: truncated ? out.slice(0, MAX_DIFF) : out, truncated, binary }
}

export interface CommitResult {
  sha: string
  subject: string
  files: number
  status: GitStatus
}

/** Commit what is staged (or stage everything first with `all`). Hooks run as usual. Never pushes. */
export async function gitCommit(cwd: string, o: { message: string; all?: boolean; amend?: boolean }): Promise<CommitResult> {
  const root = await requireRoot(cwd)
  const message = cleanMessage(o.message ?? '')
  if (!message) throw new GitError('commit message is empty', 'empty-message')
  if (message.length > 20_000) throw new GitError('commit message is too long', 'empty-message')
  const before = await gitStatus(root)
  if (before.conflicted.length) throw new GitError('resolve the merge conflicts first', 'conflicts')
  if (o.all) await runGit(root, ['add', '-A'])
  const staged = o.all ? (await gitStatus(root)).staged : before.staged
  if (!staged.length && !o.amend) throw new GitError('nothing staged to commit', 'nothing-staged')
  await runGit(root, ['commit', '-q', '--cleanup=strip', ...(o.amend ? ['--amend'] : []), '-F', '-'], { input: message + '\n', timeoutMs: 120_000 })
  const [sha, subject] = (await runGit(root, ['log', '-1', '--format=%h%x00%s'])).trim().split('\0')
  return { sha: sha!, subject: subject ?? '', files: staged.length, status: await gitStatus(root) }
}

/** Trim trailing whitespace and surrounding blank lines; drop a wrapping code fence a model may add. */
export function cleanMessage(s: string) {
  let t = s.replace(/\r\n/g, '\n').trim()
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(t)
  if (fence) t = fence[1]!.trim()
  t = t.replace(/^(commit message|message)\s*:\s*/i, '')
  return t
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const COMMIT_SYSTEM_PROMPT =
  'You are writing a git commit message for the staged changes below. Reply with the message only: ' +
  'a subject line of at most 72 characters in the imperative mood ("Add …", "Fix …"), no trailing period, ' +
  'then, only if it helps, a blank line and a short body (wrapped at 72 columns) that says what changed and why. ' +
  "Match the language and style of the repository's recent commits. No code fences, no quotes, no preamble."

const MAX_PROMPT_DIFF = 24_000

/** The material a commit-message draft is based on: the staged diff (or the whole working tree when nothing is staged). */
export async function commitContext(cwd: string): Promise<{ scope: 'staged' | 'all'; files: GitFile[]; stat: string; diff: string; recent: string[] }> {
  const root = await requireRoot(cwd)
  const st = await gitStatus(root)
  const scope = st.staged.length ? 'staged' : 'all'
  const files = scope === 'staged' ? st.staged : [...st.unstaged, ...st.untracked]
  const statArgs = scope === 'staged' ? ['diff', '--cached', '--stat=100', '-M'] : ['diff', '--stat=100', '-M']
  const diffArgs = scope === 'staged' ? ['diff', '--cached', '--no-ext-diff', '-M', '-U2'] : ['diff', '--no-ext-diff', '-M', '-U2']
  const [stat, diff, log] = await Promise.all([
    runGit(root, statArgs).catch(() => ''),
    runGit(root, diffArgs).catch(() => ''),
    runGit(root, ['log', '-8', '--format=%s']).catch(() => ''),
  ])
  let full = diff
  if (scope === 'all') for (const f of st.untracked.slice(0, 20)) full += (await gitDiff(root, f.path).catch(() => undefined))?.diff ?? ''
  return {
    scope,
    files,
    stat: stat.trim(),
    diff: full.length > MAX_PROMPT_DIFF ? full.slice(0, MAX_PROMPT_DIFF) + '\n… (diff clipped)' : full,
    recent: log.split('\n').filter(Boolean),
  }
}

export interface DraftResult {
  message: string
  scope: 'staged' | 'all'
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; reasoningTokens?: number; durationMs: number }
}

/** Ask the model for a commit message for the staged changes. The user edits it before committing. */
export async function draftCommitMessage(cwd: string, model: LanguageModel, o: { signal?: AbortSignal } = {}): Promise<DraftResult> {
  const ctx = await commitContext(cwd)
  if (!ctx.files.length) throw new GitError('no changes to describe', 'nothing-staged')
  const list = ctx.files.map((f) => `${f.kind} ${f.from ? `${f.from} → ` : ''}${f.path}`).join('\n')
  const t0 = Date.now()
  const r = await generateText({
    model,
    system: COMMIT_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content:
          (ctx.recent.length ? `Recent commits:\n${ctx.recent.map((s) => `- ${s}`).join('\n')}\n\n` : '') +
          `Files (${ctx.scope === 'staged' ? 'staged' : 'nothing staged yet, so all changes'}):\n${list}\n\n` +
          (ctx.stat ? `Stat:\n${ctx.stat}\n\n` : '') +
          `Diff:\n${ctx.diff}`,
      },
    ],
    abortSignal: o.signal,
    maxRetries: 1,
  })
  const message = cleanMessage(r.text)
  if (!message) throw new GitError('the model returned an empty message')
  return {
    message,
    scope: ctx.scope,
    usage: {
      inputTokens: r.usage.inputTokens ?? 0,
      outputTokens: r.usage.outputTokens ?? 0,
      cacheReadTokens: r.usage.inputTokenDetails?.cacheReadTokens,
      reasoningTokens: r.usage.outputTokenDetails?.reasoningTokens,
      durationMs: Date.now() - t0,
    },
  }
}

export * from './worktree'
