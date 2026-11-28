// git, side chat, reviews, worktrees, best-of, activity (BL-342: split out of protocol.ts; types only, re-exported by protocol.ts)
import type { ReviewList, ReviewDiff, ReviewFile, ReviewScope, ReviewTurn, GitStatus, GitFile, GitDiff, WorktreeInfo, MergeStrategy, RemoveResult, JobInfo, HelperInfo, McpServerStatus, ThinkingLevel } from '@ode/core'

/** GET /api/git/status?cwd= — `status: null` outside a git work tree */
export interface GitStatusResponse {
  cwd: string
  status: GitStatus | null
}

/** POST /api/git/stage and /api/git/unstage (paths relative to the repo root) */
export interface GitPathsBody {
  cwd: string
  paths: string[]
}

/** GET /api/git/diff?cwd=&path=&staged=1 */
export type GitDiffResponse = GitDiff

/** POST /api/git/commit — commits the index (or everything with `all`); never pushes */
export interface GitCommitBody {
  cwd: string
  message: string
  all?: boolean
}
export interface GitCommitResponse {
  sha: string
  subject: string
  files: number
  status: GitStatus
}

/** POST /api/sessions/:id/git/draft — a commit message drafted by the session's model from the staged diff */
export interface GitDraftResponse {
  message: string
  scope: 'staged' | 'all'
  model: string
  costUSD?: number
}

/**
 * POST /api/sessions/:id/side-chat (BL-114) — a quick question about the chat that is not added to it.
 * Works while a turn runs. The answer streams back as SSE `message` events carrying `SideChatEvent`s.
 */
export interface SideChatBody {
  question: string
  /** earlier side turns, oldest first (the server keeps nothing) */
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
}
export type SideChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string; model: string; aborted?: boolean; costUSD?: number; inputTokens?: number; outputTokens?: number }
  | { type: 'error'; error: string }

/** GET /api/sessions/:id/review?scope=turn|session|tree&index= — changed files for the review panel (BL-041) */
export type ReviewListResponse = ReviewList
/** GET /api/sessions/:id/review/diff?scope=&index=&path= — one file's diff with the whole file as context */
export type ReviewDiffResponse = ReviewDiff

/** GET /api/worktrees?cwd= — agent task worktrees of the repo (BL-042); `root: null` outside a repo */
export interface WorktreesResponse {
  root: string | null
  worktrees: WorktreeInfo[]
}
/** POST /api/worktrees — create one (no session) */
export interface CreateWorktreeBody {
  cwd: string
  name?: string
  base?: string
}
/** POST /api/worktrees/:id/merge */
export interface MergeWorktreeBody {
  cwd: string
  strategy?: MergeStrategy
  message?: string
  /** commit uncommitted files in the worktree first */
  commitPending?: boolean
}
export interface MergeWorktreeResponse {
  strategy: MergeStrategy
  into: string
  sha: string
  subject: string
  commits: number
  files: number
  worktree: WorktreeInfo
}
/** POST /api/worktrees/:id/remove — refuses dirty/unmerged worktrees unless `force` (an unmerged branch is kept even then) */
export interface RemoveWorktreeBody {
  cwd: string
  force?: boolean
}
export type RemoveWorktreeResponse = RemoveResult

export type { WorktreeInfo, MergeStrategy }

export type { JobInfo, HelperInfo, McpServerStatus, ThinkingLevel, GitStatus, GitFile, ReviewFile, ReviewScope, ReviewTurn }

/** what a waiting turn needs from the user */
export type AttentionKind = 'approval' | 'question'
/** INV-7g: how a wait was answered (allow once, always allow, deny, approved after editing the draft, answered, skipped) */
export type ResumedHow = 'allow' | 'always' | 'deny' | 'edited' | 'answered' | 'skipped'

/**
 * Cross-session activity (BL-084), streamed by `GET /api/activity`: one line per moment a person may care about,
 * so a client can notify about sessions it is not showing.
 */
export type ActivityEvent = {
  /** empty for a line about no single session (`archived`, `secrets`) */
  sessionId: string
  title?: string
  cwd: string
  at: string
} & (
  | { kind: 'turn.start' }
  /** the turn is blocked on the user; `agent` is the sub-agent role when a child asked */
  | { kind: 'waiting'; attention: AttentionKind; requestId: string; text: string; agent?: string }
  /** the wait ended (answered, denied or aborted); INV-7g: `how` it was answered */
  | { kind: 'resumed'; requestId: string; how?: ResumedHow }
  /** `summary`: the start of the turn's last answer; `error`: the error message when it failed */
  | { kind: 'turn.done'; reason: 'stop' | 'max_steps' | 'aborted' | 'error' | 'blocked' | 'loop'; durationMs: number; summary?: string; error?: string }
  /** BL-149: a chat's mode / model / thinking level was changed. Lists refresh; nothing to notify. */
  | { kind: 'settings' }
  | { kind: 'archived'; by: 'auto' | 'restore'; count: number } /* AR-a: 自动归档 moved chats or some came back; lists refresh */ | { kind: 'secrets' } // INV-7j: a key was saved (vault / connection): the desktop reloads its secret hints
)
