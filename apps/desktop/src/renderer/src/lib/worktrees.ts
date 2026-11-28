import type { MergeStrategy, SessionSummary, WorktreeInfo } from '@ode/server'
import { t, tn } from '../i18n'

/** Pure helpers behind task worktrees in the Git panel and the header chip (BL-042). */

export const WT_STRATEGIES: MergeStrategy[] = ['merge', 'squash', 'rebase']
export const STRATEGY_INFO: Record<MergeStrategy, { label: string; done: string; hint: (base: string) => string }> = {
  // getters so the labels read in the current UI language (BL-107b)
  merge: { get label() { return t('Merge') }, get done() { return t('merged') }, hint: (b) => t('Keeps every commit and adds a merge commit on {base}', { base: b }) },
  squash: { get label() { return t('Squash') }, get done() { return t('squashed') }, hint: (b) => t('One new commit on {base} with all the changes', { base: b }) },
  rebase: { get label() { return t('Rebase') }, get done() { return t('rebased') }, hint: (b) => t('Replays the commits on top of {base}: linear history, no merge commit', { base: b }) },
}

/** Same rule as the server's worktree ids (core `worktreeSlug`), for the live preview while typing a task name. */
export function slugPreview(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return s || 'task'
}

const commits = (n: number) => tn(n, '{n} commit', '{n} commits')
const uncommitted = (n: number) => tn(n, '{n} uncommitted file', '{n} uncommitted files')
const unmergedC = (n: number) => tn(n, '{n} unmerged commit', '{n} unmerged commits')

export type BadgeKind = 'ahead' | 'dirty' | 'behind' | 'merged' | 'missing' | 'clean'
export interface Badge {
  kind: BadgeKind
  text: string
  title: string
}

/** Status badges for a worktree row, most important first. */
export function worktreeBadges(w: WorktreeInfo): Badge[] {
  const out: Badge[] = []
  if (w.missing) out.push({ kind: 'missing', text: t('folder missing'), title: t('{path} no longer exists; remove the entry to clean up', { path: w.path }) })
  const done = !!w.merged && w.mergedUp
  if (done && w.merged) out.push({ kind: 'merged', text: STRATEGY_INFO[w.merged.strategy].done, title: t('Merged into {into} as {sha} ({strategy})', { into: w.merged.into, sha: w.merged.sha.slice(0, 7), strategy: w.merged.strategy }) })
  if (w.ahead && !done) out.push({ kind: 'ahead', text: `↑${w.ahead}`, title: t('{commits} not on {base} yet', { commits: commits(w.ahead), base: w.base }) })
  if (w.dirty) out.push({ kind: 'dirty', text: `±${w.dirty}`, title: t('{files} in the worktree', { files: uncommitted(w.dirty) }) })
  if (w.behind && !done) out.push({ kind: 'behind', text: `↓${w.behind}`, title: t('{base} moved on by {commits} since this task branched', { base: w.base, commits: commits(w.behind) }) })
  if (!out.length) out.push({ kind: 'clean', text: t('no changes yet'), title: t('Same as {base}', { base: w.base }) })
  return out
}

export interface WtPlan {
  enabled: boolean
  label: string
  hint: string
}

/** What the merge button does for this worktree and strategy. */
export function mergePlan(w: WorktreeInfo, strategy: MergeStrategy, commitPending: boolean, busy = false): WtPlan {
  const label = t('{strategy} into {base}', { strategy: STRATEGY_INFO[strategy].label, base: w.base })
  if (w.missing) return { enabled: false, label, hint: t('The worktree folder is gone') }
  if (w.dirty && !commitPending) return { enabled: false, label, hint: t('{files}: commit them first (tick the box) or let the agent finish', { files: uncommitted(w.dirty) }) }
  if (w.merged && w.mergedUp && !w.dirty) return { enabled: false, label, hint: t('Already merged into {into} as {sha}', { into: w.merged.into, sha: w.merged.sha.slice(0, 7) }) }
  if (!w.ahead && !w.dirty) return { enabled: false, label, hint: t('No commits to merge yet') }
  if (busy) return { enabled: false, label, hint: t('Working…') }
  const n = w.ahead + (w.dirty && commitPending ? 1 : 0)
  return { enabled: true, label, hint: `${STRATEGY_INFO[strategy].hint(w.base)} · ${commits(n)} · ${t('checked for conflicts first, nothing is pushed')}` }
}

export interface RemovePlan {
  /** needs the force flag (uncommitted files or unmerged commits) */
  force: boolean
  /** the branch survives the removal */
  keepsBranch: boolean
  warning: string
}

export function removePlan(w: WorktreeInfo): RemovePlan {
  const unmerged = !w.mergedUp
  if (w.dirty)
    return { force: true, keepsBranch: unmerged, warning: t('{files} will be lost.', { files: uncommitted(w.dirty) }) + (unmerged ? ' ' + t('Branch {branch} is kept ({commits}).', { branch: w.branch, commits: unmergedC(w.ahead) }) : '') }
  if (unmerged) return { force: true, keepsBranch: true, warning: t('The folder goes; branch {branch} is kept so its {commits} stay reachable.', { branch: w.branch, commits: unmergedC(w.ahead) }) }
  return { force: false, keepsBranch: false, warning: w.merged ? t('Removes the folder and branch {branch}. Its work is in {into}.', { branch: w.branch, into: w.merged.into }) : t('Removes the folder and branch {branch}. Its work is already on {base}.', { branch: w.branch, base: w.base }) }
}

/** merged back and unchanged since: nothing left to merge */
export const isDone = (w: Pick<WorktreeInfo, 'merged' | 'mergedUp' | 'dirty'>) => !!w.merged && w.mergedUp && !w.dirty

/** The most recent session running in this worktree. */
export function sessionFor(sessions: Pick<SessionSummary, 'id' | 'worktree' | 'updatedAt'>[], w: Pick<WorktreeInfo, 'id' | 'root'>) {
  return sessions
    .filter((s) => s.worktree?.id === w.id && s.worktree.root === w.root)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0]
}

/** Header chip for a session that runs in a task worktree. */
export function worktreeChip(meta: { worktree?: { id: string; branch: string; root: string; base: string } }) {
  const wt = meta.worktree
  if (!wt) return null
  return {
    label: wt.id.length > 16 ? wt.id.slice(0, 15) + '…' : wt.id,
    title: t('Task worktree {branch} (from {base}). Your checkout at {root} is untouched until you merge from the Git panel.', { branch: wt.branch, base: wt.base, root: wt.root }),
  }
}
