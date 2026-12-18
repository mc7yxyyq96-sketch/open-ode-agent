import { runGit, GitError } from '../git'
import { applyVerifiedSplit, validSplitBranch, type SplitMergeProof } from './split-verification'

/** Only agent-owned branches from Split / task worktrees. */
export function isSplitBranch(branch: string): boolean {
  return validSplitBranch(branch)
}

export interface SplitBranchStates {
  into: string
  states: Record<string, 'included' | 'pending' | 'missing' | 'current'>
}

/** Inspect retained tips without touching the index or working tree. Inclusion is ancestry, not merge history. */
export async function splitBranchStates(cwd: string, branches: string[]): Promise<SplitBranchStates> {
  if (!Array.isArray(branches) || !branches.length || branches.length > 6)
    throw new GitError('expected one to six Split branches', 'bad-path')
  for (const branch of branches) {
    // Generated worktrees have a single slug under agent/. Never accept ref patterns or revisions.
    if (!isSplitBranch(branch)) throw new GitError('invalid Split branch', 'bad-path')
  }
  const refs = [...new Set(branches)].map((branch) => 'refs/heads/' + branch)
  const into = (await runGit(cwd, ['symbolic-ref', '--quiet', 'HEAD'], { ok: [1] })).trim().replace(/^refs\/heads\//, '') || 'HEAD'
  // Literal for-each-ref arguments can also match descendants. Compare exact full names and
  // object IDs, so neither a nested branch nor a different tip can count as included.
  const list = async (merged: boolean) => {
    const output = await runGit(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)', ...(merged ? ['--merged=HEAD'] : []), '--', ...refs])
    const tips = new Map<string, string>()
    for (const line of output.split('\n')) {
      const [ref, oid] = line.split('\0')
      if (ref && oid && refs.includes(ref)) tips.set(ref, oid)
    }
    return tips
  }
  const present = await list(false)
  const included = present.size ? await list(true) : undefined
  const states: SplitBranchStates['states'] = {}
  for (const branch of branches) {
    const ref = 'refs/heads/' + branch
    const tip = present.get(ref)
    states[branch] = !tip ? 'missing' : branch === into ? 'current' : included?.get(ref) === tip ? 'included' : 'pending'
  }
  return { into, states }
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

export interface SplitMergeOptions {
  proof?: SplitMergeProof
  /** Kept for source compatibility. Commit messages must be chosen before verification. */
  message?: string
}

/** Only the exact, independently tested merge commit may be installed. */
export async function mergeSplitBranch(cwd: string, branch: string, o: SplitMergeOptions = {}): Promise<SplitMergeResult> {
  return (await applyVerifiedSplit(cwd, [branch], o.proof))[0]!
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

/**
 * A batch is prepared and tested in order, then applied with a single fast-forward.
 * Unresolved conflicts are reported by verifySplitCandidate before any main-branch move.
 */
export async function mergeSplitOrdered(cwd: string, branches: string[], o: SplitMergeOptions = {}): Promise<SplitOrderedMergeResult> {
  return { merged: await applyVerifiedSplit(cwd, branches, o.proof), remaining: [] }
}
