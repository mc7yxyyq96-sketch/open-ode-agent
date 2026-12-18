// re-run one retained Split child in a fresh worktree from current HEAD.
// Reuses runSplit (same IsolatedTask path, same snapshot/cleanup/branch retention). Never merges,
// never pushes, and never deletes the old branch (the user can Discard it).
import { randomUUID } from 'node:crypto'
import { runGit, GitError } from '../git'
import { runSplit, type IsolatedTask } from './split'
import { isSplitBranch } from './split-merge'
import type { SplitTaskState } from '../agents/split'
import type { AgentEvent } from '../events'

/** Branch name prefix (under `agent/`) for re-runs: `agent/split-rerun-<id>`. */
export const SPLIT_RERUN_NAME = 'split-rerun'

export interface SplitRerunInput {
  /** The child's original brief (from SplitTaskState / the card). Required. */
  prompt: string
  description?: string
  /** The branch being re-run (kept as-is). Optional, validated when given. */
  branch?: string
  /** Original card id; echoed back so the UI can swap the card's branch pointer. */
  id?: string
  subagent_type?: string
}

export interface SplitRerunResult {
  /** Original card id (or a new one). */
  id: string
  /** The branch that was re-run (still exists). */
  previous?: string
  /** New child state: fresh `agent/split-rerun-*` branch, report, changes, diff. */
  task: SplitTaskState
}

export const SPLIT_RERUN_PROMPT_MAX = 30000

/** Validate the request before touching git (cheap, shared by API + core). */
export function checkSplitRerun(input: Partial<SplitRerunInput>): string | undefined {
  if (typeof input.prompt !== 'string' || !input.prompt.trim()) return 'prompt is required'
  if (input.prompt.length > SPLIT_RERUN_PROMPT_MAX) return 'prompt is too long'
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 120)) return 'description must be ≤ 120 characters'
  if (input.branch !== undefined && (typeof input.branch !== 'string' || !isSplitBranch(input.branch))) return `not an agent Split branch: ${String(input.branch)}`
  return undefined
}

/** Runs one Split child again via runSplit with a single task; yields the same split.task / Task events. */
export async function* rerunSplitChild(cwd: string, input: SplitRerunInput, runTask: IsolatedTask, signal?: AbortSignal): AsyncGenerator<AgentEvent, SplitRerunResult> {
  const bad = checkSplitRerun(input)
  if (bad) throw new GitError(bad, 'bad-path')
  const root = (await runGit(cwd, ['rev-parse', '--show-toplevel'])).trim()
  if (input.branch) {
    const tip = await runGit(root, ['show-ref', '--verify', '--hash', 'refs/heads/' + input.branch]).catch(() => '')
    if (!tip.trim()) throw new GitError(`branch not found: ${input.branch}`, 'not-found')
  }
  const description = (input.description?.trim() || input.prompt.trim().split('\n')[0]!.slice(0, 80)).slice(0, 120)
  const callId = `rerun-${randomUUID().slice(0, 8)}`
  // Delegate return/throw as well as next, so a disconnected listener closes the worktree.
  const out = yield* runSplit(callId, { tasks: [{ description, prompt: input.prompt, subagent_type: input.subagent_type ?? 'build' }], concurrency: 1 }, root, signal, runTask, { namePrefix: SPLIT_RERUN_NAME })
  const task = (JSON.parse(out.output).tasks as SplitTaskState[])[0]!
  return { id: input.id ?? task.id, ...(input.branch ? { previous: input.branch } : {}), task: { ...task, id: input.id ?? task.id, prompt: input.prompt } }
}

/** Drain rerunSplitChild (for HTTP routes); `onEvent` sees live child events. */
export async function rerunSplitChildToEnd(cwd: string, input: SplitRerunInput, runTask: IsolatedTask, o: { signal?: AbortSignal; onEvent?: (e: AgentEvent) => void } = {}): Promise<SplitRerunResult> {
  const gen = rerunSplitChild(cwd, input, runTask, o.signal)
  for (;;) {
    const next = await gen.next()
    if (next.done) return next.value
    try { o.onEvent?.(next.value) } catch (error) {
      await gen.throw(error)
      throw error
    }
  }
}
