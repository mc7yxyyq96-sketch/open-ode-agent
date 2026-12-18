import { z } from 'zod'
import { defineTool } from '../tools/types'

export const SPLIT_TOOL = 'Split'
export const splitInput = z.object({
  tasks: z.array(z.object({
    description: z.string().min(1).max(120),
    prompt: z.string().min(1).max(30000),
    subagent_type: z.string().default('build'),
  })).min(2).max(6),
  concurrency: z.number().int().min(1).max(3).default(3),
})
export type SplitInput = z.infer<typeof splitInput>
/** One changed file in a Split child. Caps live in SPLIT_CHANGES_MAX. */
export interface SplitFileChange {
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions?: number
  deletions?: number
  binary?: boolean
}
/** Max files listed per child card (biggest first). */
export const SPLIT_CHANGES_MAX = 40
/** Max unified-diff preview chars stored on the task (truncated with a note). */
export const SPLIT_DIFF_MAX_CHARS = 6000
/** Trusted handoff metadata is constructed by the scheduler, never parsed from model parameters. */
export interface SplitHandoff {
  from: string[]
  tips: string[]
  reports: string[]
}
/** Signed differences in the source unit. Absence is distinct from zero. */
export interface WorkInsight {
  path: string
  sheet?: string
  groupBy: string
  metric: string
  beforeDigest: string
  digest: string
  rows: {
    key: string
    before: string | number | null
    after: string | number | null
    delta: string | number | null
  }[]
  verified: boolean
}
export interface SplitTaskState {
  /** Independent browser evidence bound to this task's committed assets. */
  visual?: import('../live-types').VisualReport
  /** A failed layout check was followed by a model repair turn and another audit. */
  visualRetest?: true
  insight?: WorkInsight
  /** Host-assigned roles, never read from the planner's tool parameters. */
  council?: 'propose' | 'challenge' | 'resolve' | 'audit'
  verdict?: 'support' | 'object' | 'resolved' | 'revise' | 'accept' | 'block'
  /** One-based evidence task challenged by the reviewing reader. */
  objection?: number
  draft?: { title: string; summary: string; digest: string }
  workKind?: 'file' | 'table' | 'web' | 'browser' | 'review'
  long?: true
  /** Upper bound for the current wave, after applying the user's parallelism setting. */
  concurrency?: number
  transientRetries?: number
  repair?: true
  /** Original task replaced by a scope-preserving retry after a column mismatch. */
  recoveredFrom?: string
  superseded?: true
  sourceRefs?: string[]
  /** A checkpoint match requires re-reading the sources and reproducing each calculation. */
  reused?: true
  rechecked?: true
  wave?: number
  from?: string[]
  tips?: string[]
  baseSha?: string
  headSha?: string
  subagent_type?: string
  decision?: string
  reserve?: string[]
  retired?: string[]
  review?: 'planning' | 'complete' | 'blocked'
  reviewNote?: string
  id: string
  description: string
  /** Saved for adaptive assignments and re-runs. Plain Split uses the original tool input. */
  prompt?: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted'
  branch?: string
  path?: string
  files?: number
  additions?: number
  deletions?: number
  /** Per-file +/- list for the Parallel run card. */
  changes?: SplitFileChange[]
  /** Capped unified diff preview for the Parallel run card. */
  diff?: string
  tests: 'not-reported' | 'passed' | 'failed' | 'not-run'
  report?: string
  error?: string
  cleaned?: boolean
}
export const createSplitTool = () => defineTool({
  name: SPLIT_TOOL,
  kind: 'exec',
  description: 'Plan 2–6 independent coding briefs with test instructions. Task children use isolated worktrees from committed HEAD (no dirty parent files), capped by concurrency/writer limits. Returns reports, diff/test stats and branches. Snapshots/cleans worktrees; failures retained for recovery. Never merges/pushes; use Task for dependencies.',
  inputSchema: splitInput,
  preview: (input) => ('adaptive' in input && input.adaptive ? 'Autonomous development: the main model may add assignments after each batch (up to 3 batches, 6 tasks total). Child permissions still apply.\n' : '') + `Split ${input.tasks.length} independent tasks (up to ${input.concurrency} in parallel):\n${input.tasks.map((task, i) => `${i + 1}. ${task.description} [${task.subagent_type}]`).join('\n')}\nSnapshot changes on isolated branches, clean worktrees; never merge or push.`,
  subject: () => ({ tool: SPLIT_TOOL, kind: 'exec', command: 'Split independent tasks into isolated git worktrees', paths: [] }),
  async execute() { return { output: 'Split requires an agent session.', isError: true } },
})
