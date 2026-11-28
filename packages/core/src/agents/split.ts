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
/** One changed file in a Split child (BL-310b). Caps live in SPLIT_CHANGES_MAX. */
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
export interface SplitTaskState {
  id: string
  description: string
  /** Child brief on re-run results only (BL-310c-rerun); Split cards read it from the tool input. */
  prompt?: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted'
  branch?: string
  path?: string
  files?: number
  additions?: number
  deletions?: number
  /** Per-file +/- list for the Parallel run card (BL-310b). */
  changes?: SplitFileChange[]
  /** Capped unified diff preview for the Parallel run card (BL-310b). */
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
  preview: (input) => `Split ${input.tasks.length} independent tasks (up to ${input.concurrency} in parallel):\n${input.tasks.map((task, i) => `${i + 1}. ${task.description} [${task.subagent_type}]`).join('\n')}\nSnapshot changes on isolated branches, clean worktrees; never merge or push.`,
  subject: () => ({ tool: SPLIT_TOOL, kind: 'exec', command: 'Split independent tasks into isolated git worktrees', paths: [] }),
  async execute() { return { output: 'Split requires an agent session.', isError: true } },
})
