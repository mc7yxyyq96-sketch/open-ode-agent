// BL-310c: Split retained-branch merge / discard protocol (split out of protocol-git.ts)
/** POST /api/split/merge — merge one retained Split branch into HEAD (--no-ff; never pushes) */
export interface MergeSplitBranchBody {
  cwd: string
  branch: string
  message?: string
}
export interface MergeSplitBranchResponse {
  branch: string
  into: string
  sha: string
  subject: string
  commits: number
  files: number
}
/** POST /api/split/discard — delete a retained Split branch after review */
export interface DiscardSplitBranchBody {
  cwd: string
  branch: string
}
export interface DiscardSplitBranchResponse {
  branch: string
  deleted: true
}
/** POST /api/split/merge-ordered — merge Split branches in order; stop on conflict with help */
export interface MergeSplitOrderedBody {
  cwd: string
  branches: string[]
  message?: string
}
export interface SplitConflictHelpDto {
  branch: string
  into: string
  files: string[]
  steps: string[]
}
export interface MergeSplitOrderedResponse {
  merged: MergeSplitBranchResponse[]
  conflict?: SplitConflictHelpDto
  remaining: string[]
}
/** BL-310c-rerun: POST /api/split/rerun — re-run one Split child in a fresh `agent/split-rerun-*` worktree from HEAD.
 *  The old branch is kept (Discard it separately). Never merges or pushes. Answers when the child finishes. */
export interface RerunSplitChildBody {
  cwd: string
  /** child brief (from the card / Split tool input) */
  prompt: string
  description?: string
  /** branch being re-run; validated (agent/ only), never deleted */
  branch?: string
  /** card id, echoed back so the UI swaps the card's branch pointer */
  id?: string
  /** optional permission mode for the re-run session (plan is refused) */
  mode?: 'default' | 'acceptEdits' | 'auto' | 'fullAccess'
}
export interface RerunSplitChildResponse {
  id: string
  previous?: string
  task: {
    id: string
    description: string
    prompt?: string
    status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted'
    branch?: string
    path?: string
    files?: number
    additions?: number
    deletions?: number
    changes?: Array<{ path: string; status: 'added' | 'modified' | 'deleted'; additions?: number; deletions?: number; binary?: boolean }>
    diff?: string
    tests: 'not-reported' | 'passed' | 'failed' | 'not-run'
    report?: string
    error?: string
    cleaned?: boolean
  }
}
