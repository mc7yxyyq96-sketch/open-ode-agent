import fs from 'node:fs'
import path from 'node:path'
import { GitError, runGit } from './index'

/**
 * Task worktrees: give a session its own checkout so the agent can work on a branch without
 * touching the user's working tree. Layout: `<repo>/.ode/worktrees/<id>` on branch `agent/<id>`,
 * with `<repo>/.ode/worktrees/<id>.json` as a small sidecar (base branch, title, merge record).
 * `.ode/worktrees/` goes into the repo's local exclude file, never into .gitignore.
 *
 * Safety rules: git always runs with argv arrays; a dirty worktree is never merged or removed
 * without an explicit choice; a branch with unmerged commits is never deleted; merges are checked
 * for conflicts with `git merge-tree` before anything in the main checkout is touched, and nothing
 * here pushes, resets or rewrites published history.
 */

export const WORKTREE_DIR = '.ode/worktrees'
export const WORKTREE_BRANCH_PREFIX = 'agent/'

export type MergeStrategy = 'merge' | 'squash' | 'rebase'
export const MERGE_STRATEGIES: MergeStrategy[] = ['merge', 'squash', 'rebase']

export interface WorktreeMeta {
  id: string
  branch: string
  /** branch (or commit when detached) the worktree started from; the merge target by default */
  base: string
  baseSha: string
  createdAt: string
  /** free-form label (the task name as typed, CJK kept) */
  title?: string
  /** last merge back into the main checkout */
  merged?: { at: string; strategy: MergeStrategy; into: string; sha: string; /** branch head that was merged */ head: string }
}

export interface WorktreeInfo extends WorktreeMeta {
  path: string
  /** main checkout (repo root) the worktree belongs to */
  root: string
  /** short HEAD sha of the worktree */
  head?: string
  /** uncommitted files (tracked changes + untracked) */
  dirty: number
  /** commits on the branch that the base does not have */
  ahead: number
  /** commits on the base that the branch does not have */
  behind: number
  /** everything on the branch is already in the base (or was merged by squash/rebase and not changed since) */
  mergedUp: boolean
  /** the directory is gone (git will prune it) */
  missing: boolean
  /** one-line subjects of the commits ahead, newest first (≤ 20) */
  commits: string[]
}

/** Slug for ids/branches: lowercase ascii words joined by `-`; non-ascii-only names fall back to `task`. */
export function worktreeSlug(name: string | undefined): string {
  const s = (name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return s || 'task'
}

/** Parse `git worktree list --porcelain` (records separated by blank lines). Exported for tests. */
export function parseWorktreeList(out: string): Array<{ path: string; head?: string; branch?: string; detached: boolean; bare: boolean; prunable: boolean; locked: boolean }> {
  const recs: ReturnType<typeof parseWorktreeList> = []
  for (const block of out.split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean)
    if (!lines.length || !lines[0]!.startsWith('worktree ')) continue
    const r = { path: lines[0]!.slice(9), head: undefined as string | undefined, branch: undefined as string | undefined, detached: false, bare: false, prunable: false, locked: false }
    for (const l of lines.slice(1)) {
      if (l.startsWith('HEAD ')) r.head = l.slice(5)
      else if (l.startsWith('branch ')) r.branch = l.slice(7).replace(/^refs\/heads\//, '')
      else if (l === 'detached') r.detached = true
      else if (l === 'bare') r.bare = true
      else if (l.startsWith('prunable')) r.prunable = true
      else if (l.startsWith('locked')) r.locked = true
    }
    recs.push(r)
  }
  return recs
}

/** The main checkout of the repo that `cwd` belongs to (also when `cwd` is inside a linked worktree). */
export async function mainRoot(cwd: string): Promise<string> {
  let out: string
  try {
    out = await runGit(cwd, ['worktree', 'list', '--porcelain'])
  } catch {
    throw new GitError(`not a git repository: ${cwd}`, 'not-a-repo')
  }
  const first = parseWorktreeList(out)[0]
  if (!first || first.bare) throw new GitError(`not a git repository with a work tree: ${cwd}`, 'not-a-repo')
  return fs.realpathSync(first.path)
}

const dirOf = (root: string) => path.join(root, ...WORKTREE_DIR.split('/'))
const metaFile = (root: string, id: string) => path.join(dirOf(root), `${id}.json`)
const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/

function readMeta(root: string, id: string): WorktreeMeta | undefined {
  try {
    const m = JSON.parse(fs.readFileSync(metaFile(root, id), 'utf8')) as WorktreeMeta
    return m && m.id === id ? m : undefined
  } catch {
    return undefined
  }
}
function writeMeta(root: string, m: WorktreeMeta) {
  fs.mkdirSync(dirOf(root), { recursive: true })
  fs.writeFileSync(metaFile(root, m.id), JSON.stringify(m, null, 2) + '\n')
}

/** Add `.ode/worktrees/` to `<common git dir>/info/exclude` once (local only; .gitignore is untouched). */
export async function ensureExcluded(root: string) {
  const common = path.resolve(root, (await runGit(root, ['rev-parse', '--git-common-dir'])).trim())
  const file = path.join(common, 'info', 'exclude')
  const line = `/${WORKTREE_DIR}/`
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {}
  if (text.split(/\r?\n/).some((l) => l.trim() === line)) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text + (text && !text.endsWith('\n') ? '\n' : '') + `# agent task worktrees\n${line}\n`)
}

async function refExists(root: string, ref: string) {
  try {
    await runGit(root, ['rev-parse', '--verify', '-q', ref])
    return true
  } catch {
    return false
  }
}

async function countDirty(dir: string): Promise<number> {
  const out = await runGit(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  let n = 0
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    if (!p) continue
    n++
    if (p[0] === 'R' || p[0] === 'C') i++ // rename source follows
  }
  return n
}

/** tracked changes only (staged or not); untracked files don't block a merge unless git says so */
async function trackedChanges(dir: string): Promise<number> {
  const out = await runGit(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=no'])
  return out.split('\0').filter((p) => p && /^[ MADRCTU?!]{2} /.test(p)).length
}

async function aheadBehind(root: string, base: string, branch: string): Promise<{ ahead: number; behind: number }> {
  try {
    const [behind, ahead] = (await runGit(root, ['rev-list', '--left-right', '--count', `${base}...${branch}`])).trim().split(/\s+/).map(Number)
    return { ahead: ahead || 0, behind: behind || 0 }
  } catch {
    return { ahead: 0, behind: 0 }
  }
}

async function info(root: string, rec: ReturnType<typeof parseWorktreeList>[number]): Promise<WorktreeInfo | undefined> {
  const id = path.basename(rec.path)
  if (!ID_RE.test(id)) return undefined
  const meta = readMeta(root, id)
  const branch = rec.branch ?? meta?.branch ?? `${WORKTREE_BRANCH_PREFIX}${id}`
  const base = meta?.base ?? 'HEAD'
  const missing = rec.prunable || !fs.existsSync(rec.path)
  const baseRef = (await refExists(root, base)) ? base : (meta?.baseSha ?? 'HEAD')
  const branchRef = rec.branch ? rec.branch : (rec.head ?? branch)
  const [{ ahead, behind }, dirty, log] = await Promise.all([
    aheadBehind(root, baseRef, branchRef),
    missing ? Promise.resolve(0) : countDirty(rec.path).catch(() => 0),
    runGit(root, ['log', '-20', '--format=%s', `${baseRef}..${branchRef}`]).catch(() => ''),
  ])
  const head = rec.head?.slice(0, 7)
  const mergedUp = ahead === 0 || (!!meta?.merged && !!rec.head && rec.head.startsWith(meta.merged.head))
  return {
    id,
    branch,
    base,
    baseSha: meta?.baseSha ?? '',
    createdAt: meta?.createdAt ?? '',
    ...(meta?.title ? { title: meta.title } : {}),
    ...(meta?.merged ? { merged: meta.merged } : {}),
    path: rec.path,
    root,
    ...(head ? { head } : {}),
    dirty,
    ahead,
    behind,
    mergedUp,
    missing,
    commits: log.split('\n').filter(Boolean),
  }
}

/** Agent-managed worktrees of the repo `cwd` belongs to (other linked worktrees are left out). */
export async function listWorktrees(cwd: string): Promise<{ root: string; worktrees: WorktreeInfo[] }> {
  const root = await mainRoot(cwd)
  const under = dirOf(root) + path.sep
  const recs = parseWorktreeList(await runGit(root, ['worktree', 'list', '--porcelain'])).filter((r) => {
    const p = fs.existsSync(r.path) ? fs.realpathSync(r.path) : path.resolve(r.path)
    return p.startsWith(under) && !p.slice(under.length).includes(path.sep)
  })
  const worktrees = (await Promise.all(recs.map((r) => info(root, { ...r, path: fs.existsSync(r.path) ? fs.realpathSync(r.path) : r.path })))).filter((w): w is WorktreeInfo => !!w)
  worktrees.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || a.id.localeCompare(b.id))
  return { root, worktrees }
}

export async function getWorktree(cwd: string, id: string): Promise<WorktreeInfo> {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new GitError(`bad worktree id: ${id}`, 'bad-path')
  const { worktrees } = await listWorktrees(cwd)
  const w = worktrees.find((x) => x.id === id)
  if (!w) throw new GitError(`no agent worktree "${id}"`, 'not-found')
  return w
}

/** The managed worktree a folder lives in, if any (used to label sessions that run inside one). */
export async function worktreeOf(dir: string): Promise<WorktreeInfo | undefined> {
  try {
    const { worktrees } = await listWorktrees(dir)
    const real = fs.realpathSync(dir)
    return worktrees.find((w) => real === w.path || real.startsWith(w.path + path.sep))
  } catch {
    return undefined
  }
}

/**
 * Create `<root>/.ode/worktrees/<id>` on a new branch `agent/<id>` from `base` (default: the branch
 * checked out where `cwd` is). Uncommitted changes in the main checkout are not carried over.
 */
export async function createWorktree(cwd: string, o: { name?: string; base?: string } = {}): Promise<WorktreeInfo> {
  const root = await mainRoot(cwd)
  if (!(await refExists(root, 'HEAD'))) throw new GitError('the repository has no commits yet; commit once before starting a worktree', 'no-commits')
  let base = o.base?.trim()
  if (base) {
    if (base.startsWith('-') || !(await refExists(root, `${base}^{commit}`))) throw new GitError(`unknown base: ${base}`, 'bad-path')
  } else {
    base = (await runGit(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim() || (await runGit(cwd, ['rev-parse', 'HEAD'])).trim()
  }
  const baseSha = (await runGit(root, ['rev-parse', `${base}^{commit}`])).trim()
  const title = o.name?.replace(/\s+/g, ' ').trim().slice(0, 120) || undefined
  const slug = worktreeSlug(title)
  let id = slug
  for (let n = 2; fs.existsSync(path.join(dirOf(root), id)) || fs.existsSync(metaFile(root, id)) || (await refExists(root, `refs/heads/${WORKTREE_BRANCH_PREFIX}${id}`)); n++) {
    if (n > 200) throw new GitError('too many worktrees with this name')
    id = `${slug}-${n}`
  }
  const branch = `${WORKTREE_BRANCH_PREFIX}${id}`
  await runGit(root, ['check-ref-format', '--branch', branch]).catch(() => {
    throw new GitError(`bad branch name: ${branch}`, 'bad-path')
  })
  await ensureExcluded(root)
  fs.mkdirSync(dirOf(root), { recursive: true })
  const wtPath = path.join(dirOf(root), id)
  await runGit(root, ['worktree', 'add', '-q', '-b', branch, wtPath, baseSha], { timeoutMs: 120_000 })
  const meta: WorktreeMeta = { id, branch, base, baseSha, createdAt: new Date().toISOString(), ...(title ? { title } : {}) }
  writeMeta(root, meta)
  return getWorktree(root, id)
}

export interface MergeResult {
  strategy: MergeStrategy
  /** branch in the main checkout that received the work */
  into: string
  sha: string
  subject: string
  commits: number
  /** files touched by the merged work */
  files: number
  worktree: WorktreeInfo
}

/** Conflicting paths if `branch` were merged into `target` (nothing is written to any checkout). */
export async function mergeConflicts(root: string, target: string, branch: string): Promise<string[]> {
  const out = await runGit(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', target, branch], { ok: [1] })
  return [...new Set(out.split('\n').slice(1).map((l) => l.trim()).filter(Boolean))]
}

function squashMessage(w: WorktreeInfo) {
  const subject = (w.title ?? w.id).slice(0, 72)
  const list = w.commits.slice().reverse().map((s) => `- ${s}`)
  return `${subject}\n\n${list.length ? list.join('\n') + '\n\n' : ''}Squashed from ${w.branch}.`
}

/**
 * Bring a worktree's commits into the branch checked out in the main checkout.
 * - `merge`: a merge commit (`--no-ff`), history kept.
 * - `squash`: one new commit on the target; the worktree branch is left as it was.
 * - `rebase`: replay the branch onto the target inside the worktree, then fast-forward the target.
 * Refuses (and changes nothing) when the worktree has uncommitted changes (unless `commitPending`),
 * the main checkout has tracked changes or an operation in progress, or the merge would conflict.
 */
export async function mergeWorktree(cwd: string, id: string, o: { strategy?: MergeStrategy; message?: string; commitPending?: boolean } = {}): Promise<MergeResult> {
  const strategy = o.strategy ?? 'merge'
  if (!MERGE_STRATEGIES.includes(strategy)) throw new GitError(`bad strategy: ${strategy}`, 'bad-path')
  let w = await getWorktree(cwd, id)
  // Retained Split worktrees (including a failed verification repair) are for
  // recovery only. The ordinary worktree UI must not bypass the Split gate.
  if (/^split-(?:[a-f0-9]{8}-[a-f0-9]{3}|rerun-[a-f0-9]{12}|verify-[a-f0-9]{12}|check-[a-f0-9]{12})(?:-\d+)?$/.test(id))
    throw new GitError('Use Split verification before merging this worktree.', 'verification-required')
  const root = w.root
  if (w.missing) throw new GitError(`the worktree folder is gone: ${w.path}`, 'not-found')
  if (w.dirty) {
    if (!o.commitPending) throw new GitError(`${w.branch} has ${w.dirty} uncommitted file${w.dirty === 1 ? '' : 's'}; commit them first or choose "commit and merge"`, 'dirty')
    await runGit(w.path, ['add', '-A'])
    await runGit(w.path, ['commit', '-q', '--no-verify', '-F', '-'], { input: `${(w.title ?? w.id).slice(0, 60)}: work in progress\n`, timeoutMs: 120_000 })
    w = await getWorktree(root, id)
  }
  const into = (await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim()
  if (!into) throw new GitError('the main checkout is on a detached HEAD; check out a branch first', 'dirty-target')
  if (into === w.branch) throw new GitError(`the main checkout has ${w.branch} checked out`, 'dirty-target')
  const gitDir = path.resolve(root, (await runGit(root, ['rev-parse', '--git-dir'])).trim())
  if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => fs.existsSync(path.join(gitDir, f))))
    throw new GitError('the main checkout has a merge/rebase in progress', 'dirty-target')
  const changed = await trackedChanges(root)
  if (changed) throw new GitError(`the main checkout (${into}) has ${changed} uncommitted change${changed === 1 ? '' : 's'}; commit or stash them first`, 'dirty-target')
  const { ahead } = await aheadBehind(root, into, w.branch)
  if (!ahead) throw new GitError(`${into} already has everything from ${w.branch}`, 'nothing-to-merge')
  const conflicts = await mergeConflicts(root, into, w.branch)
  if (conflicts.length) throw new GitError(`merging ${w.branch} into ${into} would conflict in ${conflicts.length} file${conflicts.length === 1 ? '' : 's'}`, 'conflicts', conflicts)
  const files = (await runGit(root, ['diff', '--name-only', `${into}...${w.branch}`]).catch(() => '')).split('\n').filter(Boolean).length
  const msg = o.message?.trim()
  if (strategy === 'merge') {
    await runGit(root, ['merge', '-q', '--no-ff', '--no-edit', '-m', msg || `Merge ${w.branch}${w.title ? `: ${w.title}` : ''}`, w.branch], { timeoutMs: 120_000 })
  } else if (strategy === 'squash') {
    await runGit(root, ['merge', '-q', '--squash', w.branch], { timeoutMs: 120_000 })
    await runGit(root, ['commit', '-q', '--cleanup=strip', '-F', '-'], { input: (msg || squashMessage(w)) + '\n', timeoutMs: 120_000 })
  } else {
    try {
      await runGit(w.path, ['rebase', '-q', into], { timeoutMs: 120_000 })
    } catch (e) {
      await runGit(w.path, ['rebase', '--abort']).catch(() => {})
      throw new GitError(`rebasing ${w.branch} onto ${into} stopped: ${(e as Error).message}`, 'conflicts')
    }
    await runGit(root, ['merge', '-q', '--ff-only', w.branch], { timeoutMs: 120_000 })
  }
  const [sha, subject] = (await runGit(root, ['log', '-1', '--format=%h%x00%s'])).trim().split('\0')
  const branchHead = (await runGit(root, ['rev-parse', w.branch])).trim()
  const meta = readMeta(root, id) ?? { id, branch: w.branch, base: into, baseSha: w.baseSha, createdAt: w.createdAt }
  writeMeta(root, { ...meta, merged: { at: new Date().toISOString(), strategy, into, sha: sha!, head: branchHead } })
  return { strategy, into, sha: sha!, subject: subject ?? '', commits: ahead, files, worktree: await getWorktree(root, id) }
}

export interface RemoveResult {
  id: string
  path: string
  branch: string
  /** the branch was kept because it has commits that were never merged */
  keptBranch: boolean
}

/**
 * Remove a worktree folder and (when its work is merged) its branch. Without `force` this refuses a
 * worktree with uncommitted files or unmerged commits. Even with `force`, a branch with unmerged
 * commits is kept so no commit becomes unreachable.
 */
export async function removeWorktree(cwd: string, id: string, o: { force?: boolean } = {}): Promise<RemoveResult> {
  const w = await getWorktree(cwd, id)
  const root = w.root
  if (!o.force) {
    if (w.dirty) throw new GitError(`${w.branch} has ${w.dirty} uncommitted file${w.dirty === 1 ? '' : 's'}`, 'dirty')
    if (!w.mergedUp) throw new GitError(`${w.branch} has ${w.ahead} commit${w.ahead === 1 ? '' : 's'} that ${w.ahead === 1 ? 'is' : 'are'} not merged`, 'unmerged')
  }
  if (w.missing) await runGit(root, ['worktree', 'prune'])
  else await runGit(root, ['worktree', 'remove', ...(o.force ? ['--force'] : []), w.path], { timeoutMs: 120_000 })
  let keptBranch = !w.mergedUp
  if (!keptBranch) await runGit(root, ['branch', '-q', '-D', w.branch]).catch(() => (keptBranch = true))
  try {
    fs.rmSync(metaFile(root, id), { force: true })
  } catch {}
  return { id, path: w.path, branch: w.branch, keptBranch }
}

/**
 * Throw a worktree away without losing anything ("discard the other tries"): uncommitted files are
 * first committed to its branch as a snapshot, then the folder is removed. A branch holding commits that
 * were never merged is kept (`keptBranch`), so the work can still be found with `git log <branch>`.
 */
export async function discardWorktree(cwd: string, id: string, o: { message?: string } = {}): Promise<RemoveResult & { snapshot?: string }> {
  const w = await getWorktree(cwd, id)
  let snapshot: string | undefined
  if (!w.missing && w.dirty) {
    await runGit(w.path, ['add', '-A'])
    await runGit(w.path, ['commit', '-q', '--no-verify', '-F', '-'], { input: `${(o.message ?? `${w.title ?? w.id}: snapshot before discard`).slice(0, 200)}\n`, timeoutMs: 120_000 })
    snapshot = (await runGit(w.path, ['rev-parse', '--short', 'HEAD'])).trim()
  }
  const r = await removeWorktree(w.root, id, { force: true })
  return { ...r, ...(snapshot ? { snapshot } : {}) }
}
