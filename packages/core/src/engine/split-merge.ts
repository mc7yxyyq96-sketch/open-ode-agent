// BL-310c: merge / discard retained Split branches (worktrees already cleaned). Never pushes.
import fs from 'node:fs'
import path from 'node:path'
import { runGit, GitError } from '../git'
import { mergeConflicts, WORKTREE_BRANCH_PREFIX } from '../git/worktree'

/** Only agent-owned branches from Split / task worktrees. */
export function isSplitBranch(branch: string): boolean {
  return typeof branch === 'string' && branch.startsWith(WORKTREE_BRANCH_PREFIX) && !branch.includes('..') && !branch.startsWith('-')
}

export interface SplitMergeResult {
  branch: string
  into: string
  sha: string
  subject: string
  commits: number
  files: number
}

export interface SplitConflictHelp {
  branch: string
  into: string
  files: string[]
  /** Short, actionable steps (English; UI translates known phrases). */
  steps: string[]
}

export function splitConflictHelp(branch: string, into: string, files: string[]): SplitConflictHelp {
  const list = files.length ? files.map((f) => `  - ${f}`).join('\n') : '  - (unknown paths)'
  return {
    branch,
    into,
    files: [...files],
    steps: [
      `Merging ${branch} into ${into} conflicts in ${files.length || '?'} file(s):`,
      list,
      `Resolve on a throwaway checkout, or merge by hand:`,
      `  git checkout ${into}`,
      `  git merge --no-ff ${branch}`,
      `  # fix conflicts, then: git add -A && git commit`,
      `Or discard this branch after review: git branch -D ${branch}`,
    ],
  }
}

async function trackedChanges(dir: string): Promise<number> {
  const out = await runGit(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=no'])
  return out.split('\0').filter((row) => row && /^[ MADRCTU?!]{2} /.test(row)).length
}

async function aheadCount(root: string, into: string, branch: string): Promise<number> {
  const out = (await runGit(root, ['rev-list', '--left-right', '--count', `${into}...${branch}`])).trim()
  const right = Number(out.split(/\s+/)[1] ?? 0)
  return Number.isFinite(right) ? right : 0
}

async function assertReady(root: string, branch: string): Promise<{ into: string }> {
  if (!isSplitBranch(branch)) throw new GitError(`not an agent Split branch: ${branch}`, 'bad-path')
  const into = (await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim()
  if (!into) throw new GitError('the main checkout is on a detached HEAD; check out a branch first', 'dirty-target')
  if (into === branch) throw new GitError(`the main checkout has ${branch} checked out`, 'dirty-target')
  const tip = await runGit(root, ['rev-parse', '--verify', `${branch}^{commit}`]).catch(() => '')
  if (!tip.trim()) throw new GitError(`branch not found: ${branch}`, 'not-found')
  const gitDir = path.resolve(root, (await runGit(root, ['rev-parse', '--git-dir'])).trim())
  if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => fs.existsSync(path.join(gitDir, f))))
    throw new GitError('the main checkout has a merge/rebase in progress', 'dirty-target')
  const changed = await trackedChanges(root)
  if (changed) throw new GitError(`the main checkout (${into}) has ${changed} uncommitted change${changed === 1 ? '' : 's'}; commit or stash them first`, 'dirty-target')
  return { into }
}

/** Merge one retained Split branch into HEAD with `--no-ff`. Refuses on conflict (lists files + help). Never pushes. */
export async function mergeSplitBranch(cwd: string, branch: string, o: { message?: string } = {}): Promise<SplitMergeResult> {
  const root = (await runGit(cwd, ['rev-parse', '--show-toplevel'])).trim()
  const { into } = await assertReady(root, branch)
  const ahead = await aheadCount(root, into, branch)
  if (!ahead) throw new GitError(`${into} already has everything from ${branch}`, 'nothing-to-merge')
  const conflicts = await mergeConflicts(root, into, branch)
  if (conflicts.length) {
    const help = splitConflictHelp(branch, into, conflicts)
    throw new GitError(help.steps.join('\n'), 'conflicts', conflicts)
  }
  const files = (await runGit(root, ['diff', '--name-only', `${into}...${branch}`]).catch(() => '')).split('\n').filter(Boolean).length
  const msg = o.message?.trim() || `Merge ${branch}`
  await runGit(root, ['merge', '-q', '--no-ff', '--no-edit', '-m', msg, branch], { timeoutMs: 120_000 })
  const [sha, subject] = (await runGit(root, ['log', '-1', '--format=%h%x00%s'])).trim().split('\0')
  return { branch, into, sha: sha!, subject: subject ?? '', commits: ahead, files }
}

/** Delete a retained Split branch after review. Refuses if checked out. Commits stay unreachable only after GC. */
export async function discardSplitBranch(cwd: string, branch: string): Promise<{ branch: string; deleted: true }> {
  const root = (await runGit(cwd, ['rev-parse', '--show-toplevel'])).trim()
  if (!isSplitBranch(branch)) throw new GitError(`not an agent Split branch: ${branch}`, 'bad-path')
  const into = (await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim()
  if (into === branch) throw new GitError(`cannot discard ${branch} while it is checked out`, 'dirty-target')
  const tip = await runGit(root, ['rev-parse', '--verify', `${branch}^{commit}`]).catch(() => '')
  if (!tip.trim()) throw new GitError(`branch not found: ${branch}`, 'not-found')
  await runGit(root, ['branch', '-q', '-D', branch])
  return { branch, deleted: true }
}

export interface SplitOrderedMergeResult {
  merged: SplitMergeResult[]
  conflict?: SplitConflictHelp
  /** Branches not attempted after a stop (includes the conflicting one). */
  remaining: string[]
}

/** Merge Split branches in card order; stop on first conflict with help (no partial conflict left in the tree). */
export async function mergeSplitOrdered(cwd: string, branches: string[], o: { message?: string } = {}): Promise<SplitOrderedMergeResult> {
  const merged: SplitMergeResult[] = []
  for (let i = 0; i < branches.length; i++) {
    const branch = branches[i]!
    try {
      merged.push(await mergeSplitBranch(cwd, branch, {
        message: o.message?.trim() || `Merge Split ${i + 1}/${branches.length}: ${branch}`,
      }))
    } catch (e) {
      if (e instanceof GitError && e.code === 'conflicts') {
        const into = (await runGit(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim() || 'HEAD'
        return {
          merged,
          conflict: splitConflictHelp(branch, into, e.files ?? []),
          remaining: branches.slice(i),
        }
      }
      throw e
    }
  }
  return { merged, remaining: [] }
}
