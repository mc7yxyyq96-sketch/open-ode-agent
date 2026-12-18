import type { SplitBranchStates, SplitTaskState, VisualReport, VisualSpec } from '@ode/core'

export type SplitCheckStatus = 'preparing' | 'conflict' | 'coordinating' | 'repairing' | 'awaiting_tool' | 'awaiting_test' | 'testing' | 'retesting' | 'passed' | 'failed' | 'stopped' | 'error' | 'merging' | 'merged' | 'stale'
export interface StartSplitCheckBody {
  requestId: string
  toolCallId: string
  branches: string[]
  command: string
  maxRepairs: number
  /** The gate is inherited from the development turn, even if omitted here. */
  visual?: VisualSpec
}
export interface SplitCheckEvent {
  at: number
  status: SplitCheckStatus
  attempt: number
  branch?: string
  files?: string[]
  message?: string
  exitCode?: number | null
  childSessionId?: string
  candidate?: string
  visualReport?: VisualReport
}
export interface SplitCheck extends StartSplitCheckBody {
  id: string
  sessionId: string
  status: SplitCheckStatus
  active: boolean
  createdAt: number
  updatedAt: number
  taskIds: string[]
  repairs: number
  files: string[]
  events: SplitCheckEvent[]
  exitCode: number | null
  output: string
  candidate?: string
  /** The session's visual reviewer pinned for this approval. Never supplied by a client. */
  visualModel?: string
  visualCandidate?: string
  visualReport?: VisualReport
  visualRunning?: boolean
  diff?: string
  base?: string
  into?: string
  branch?: string
  approvalId?: string
  childSessionId?: string
  recoveryPath?: string
  error?: string
}
export interface SplitCheckList {
  checks: SplitCheck[]
  commands: string[]
}

/** Retry a settled Split task using the original stored brief in a new isolated checkout. */
export interface SplitRetryBody {
  toolCallId: string
  taskId: string
  /** Stable client nonce. Repeating a request returns the same attempt. */
  requestId: string
}

export interface SplitRetry extends SplitRetryBody {
  id: string
  sessionId: string
  previous?: string
  childSessionId?: string
  status: 'queued' | 'running' | 'awaiting' | 'stopping' | 'done' | 'failed' | 'interrupted'
  /** Uses the original task id. Never includes the input prompt. */
  task: Omit<SplitTaskState, 'prompt'>
  /** Milliseconds since epoch. */
  createdAt: number
  updatedAt: number
}

export interface SplitRetryList {
  /** Newest first, including active attempts even when older than the recent history. */
  retries: SplitRetry[]
  /** A detached retry transcript can return to its parent after reload. */
  parent?: Pick<SplitRetry, 'sessionId' | 'toolCallId' | 'taskId'> & { check?: boolean }
}

/** POST /api/split/states — read the ancestry of up to six retained tips relative to HEAD. */
export interface SplitBranchStatesBody {
  cwd: string
  branches: string[]
}
export type SplitBranchStatesResponse = SplitBranchStates

/** POST /api/split/merge — apply a verified candidate. */
export interface MergeSplitBranchBody {
  checkId?: string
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
/** POST /api/split/merge-ordered — apply a verified combination atomically. */
export interface MergeSplitOrderedBody {
  checkId?: string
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
/** POST /api/split/rerun — re-run one Split child in a fresh `agent/split-rerun-*` worktree from HEAD.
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
