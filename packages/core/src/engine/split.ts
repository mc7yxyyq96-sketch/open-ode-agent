// BL-310a/b: isolated Task orchestration + per-file diff preview; merge/discard of retained branches = BL-310c (UI/API; tool itself never merges).
import { randomUUID } from 'node:crypto'
import { createWorktree, type WorktreeInfo } from '../git/worktree'
import { runGit } from '../git'
import { mergeGenerators } from '../agents/merge'
import { Slots } from '../agents/task'
import { SPLIT_CHANGES_MAX, SPLIT_DIFF_MAX_CHARS, type SplitFileChange, type SplitInput, type SplitTaskState } from '../agents/split'
import type { AgentEvent } from '../events'
import type { TaskInput } from '../agents'


/** Parse `git diff --numstat` + `--name-status` (newline form) into a capped file list. */
export function splitChangesFromGit(numstat: string, nameStatus: string): SplitFileChange[] {
  const status = new Map<string, SplitFileChange['status']>()
  for (const line of nameStatus.split('\n')) {
    const m = /^([AMD])\t(.+)$/.exec(line)
    if (!m) continue
    status.set(m[2]!, m[1] === 'A' ? 'added' : m[1] === 'D' ? 'deleted' : 'modified')
  }
  const list: SplitFileChange[] = []
  for (const row of numstat.split('\n')) {
    if (!row) continue
    const parts = row.split('\t')
    if (parts.length < 3) continue
    const [a, d, path] = parts
    if (!path) continue
    const binary = a === '-' || d === '-'
    list.push({
      path,
      status: status.get(path) ?? 'modified',
      ...(binary ? { binary: true } : { additions: Number(a) || 0, deletions: Number(d) || 0 }),
    })
  }
  const size = (f: SplitFileChange) => (f.additions ?? 0) + (f.deletions ?? 0)
  list.sort((x, y) => size(y) - size(x) || x.path.localeCompare(y.path))
  return list.slice(0, SPLIT_CHANGES_MAX)
}

export function capSplitDiff(patch: string): string | undefined {
  const trimmed = patch.trimEnd()
  if (!trimmed) return undefined
  if (trimmed.length <= SPLIT_DIFF_MAX_CHARS) return trimmed
  return `${trimmed.slice(0, SPLIT_DIFF_MAX_CHARS)}\n… (${trimmed.length - SPLIT_DIFF_MAX_CHARS} more bytes truncated)`
}

type Result = { output: string; isError: boolean }
export type IsolatedTask = (id: string, task: TaskInput, worktree: WorktreeInfo) => AsyncGenerator<AgentEvent, Result>

export async function* runSplit(toolCallId: string, input: SplitInput, cwd: string, signal: AbortSignal | undefined, runTask: IsolatedTask, o: { namePrefix?: string } = {}): AsyncGenerator<AgentEvent, Result> {
  const namePrefix = o.namePrefix ?? 'split'
  const slots = new Slots(input.concurrency)
  const base = (await runGit(cwd, ['rev-parse', 'HEAD'])).trim()
  const states: SplitTaskState[] = input.tasks.map((task, i) => ({ id: `${toolCallId}:${i}`, description: task.description, status: 'queued', tests: 'not-reported' }))
  const update = (task: SplitTaskState): AgentEvent => ({ type: 'split.task', toolCallId, task: { ...task } })
  for (const state of states) yield update(state)
  async function* one(i: number): AsyncGenerator<AgentEvent, void> {
    const state = states[i]!
    if (!(await slots.acquire(signal))) {
      state.status = 'interrupted'
      yield update(state)
      return
    }
    let wt: WorktreeInfo | undefined
    try {
      if (signal?.aborted) { state.status = 'interrupted'; return }
      wt = await createWorktree(cwd, { name: o.namePrefix ? `${namePrefix}-${randomUUID().replace(/-/g, '').slice(0, 12)}` : `split-${randomUUID().slice(0, 12)}`, base })
      state.branch = wt.branch
      state.path = wt.path
      if (signal?.aborted) { state.status = 'interrupted'; return }
      state.status = 'running'
      yield update(state)
      const task: TaskInput = { ...input.tasks[i]!, prompt: input.tasks[i]!.prompt + '\n\nWork only in this isolated worktree. Do not merge, push, change branches, or remove the worktree. Run appropriate tests and report the command and result explicitly. End with a line Tests: passed, Tests: failed, or Tests: not-run.' }
      // Synthetic Task rows retain the existing approval/transcript UX for each child.
      yield { type: 'tool.call', toolCallId: state.id, name: 'Task', input: task }
      const result = yield* runTask(state.id, task, wt)
      yield { type: 'tool.result', toolCallId: state.id, name: 'Task', ...result }
      state.report = result.output
      // This is a report, not an independently verified test verdict.
      state.tests = (result.output.match(/^Tests: (passed|failed|not-run)\b/im)?.[1]?.toLowerCase() as SplitTaskState['tests']) ?? 'not-reported'
      state.status = signal?.aborted ? 'interrupted' : result.isError ? 'failed' : 'done'
    } catch (e) {
      state.status = signal?.aborted ? 'interrupted' : 'failed'
      state.error = e instanceof Error ? e.message : String(e)
    } finally {
      if (wt) {
        try {
          // Preserve all changes before cleanup, including files the child never committed.
          // Normal hooks remain enabled. A failed hook leaves the worktree intact.
          await runGit(wt.path, ['add', '-A'])
          const dirty = (await runGit(wt.path, ['diff', '--cached', '--name-only'])).trim()
          if (dirty) {
            const [uName, uEmail] = await Promise.all([
              runGit(wt.path, ['config', 'user.name']).catch(() => ''),
              runGit(wt.path, ['config', 'user.email']).catch(() => ''),
            ])
            const ident = [
              ...(uName.trim() ? [] : ['-c', 'user.name=Ode Agent']),
              ...(uEmail.trim() ? [] : ['-c', 'user.email=agent@local']),
            ]
            await runGit(wt.path, [...ident, 'commit', '-m', `Split: ${state.description}`])
          }
          const [nums, names, patch] = await Promise.all([
            runGit(wt.path, ['diff', '--numstat', wt.baseSha, 'HEAD']),
            runGit(wt.path, ['diff', '--name-status', wt.baseSha, 'HEAD']),
            runGit(wt.path, ['diff', '--no-color', wt.baseSha, 'HEAD']),
          ])
          const rows = nums.trim().split('\n').filter(Boolean)
          state.files = rows.length
          state.additions = rows.reduce((n, row) => n + (Number(row.split('\t')[0]) || 0), 0)
          state.deletions = rows.reduce((n, row) => n + (Number(row.split('\t')[1]) || 0), 0)
          const changes = splitChangesFromGit(nums, names)
          if (changes.length) state.changes = changes
          const capped = capSplitDiff(patch)
          if (capped) state.diff = capped
          // Retain branch even for failed/aborted children; no force removal or branch deletion.
          await runGit(wt.root, ['worktree', 'remove', wt.path])
          const { unlink } = await import('node:fs/promises')
          await unlink(`${wt.path}.json`).catch(() => {})
          state.cleaned = true
        } catch (e) {
          state.cleaned = false
          state.error = `${state.error ? state.error + '; ' : ''}Recovery worktree retained: ${e instanceof Error ? e.message : String(e)}`
          if (state.status === 'done') state.status = 'failed'
        }
      }
      slots.release()
      yield update(state)
    }
  }
  for await (const e of mergeGenerators(states.map((_, i) => one(i)))) if (!e.done) yield e.event
  return { output: JSON.stringify({ tasks: states, note: 'Branches retained for review. No merge or push. Test status is child-reported, not independently verified.' }), isError: states.some((s) => s.status !== 'done') }
}
