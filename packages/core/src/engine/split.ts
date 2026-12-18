// /b: isolated Task orchestration + per-file diff preview; merge/discard of retained branches = (UI/API; tool itself never merges).
import { randomUUID } from 'node:crypto'
import { realpath, unlink } from 'node:fs/promises'
import { createWorktree, type WorktreeInfo } from '../git/worktree'
import { runGit } from '../git'
import { mergeGenerators } from '../agents/merge'
import { Slots } from '../agents/task'
import { SPLIT_CHANGES_MAX, SPLIT_DIFF_MAX_CHARS, type SplitFileChange, type SplitHandoff, type SplitInput, type SplitTaskState } from '../agents/split'
import type { AgentEvent } from '../events'
import type { TaskInput } from '../agents'
import { checkSplitAncestry, composeSplitBase, splitHandoffContext } from './split-handoff'
import type { AuthorVisual } from './author-visual'
import type { VisualReport } from '../live-types'


/** The live path uses -z and --no-renames. Keep the newline form for existing callers. */
function splitStats(numstat: string, nameStatus: string) {
  const status = new Map<string, SplitFileChange['status']>()
  const mark = (kind: string, path: string) => status.set(path, kind === 'A' ? 'added' : kind === 'D' ? 'deleted' : 'modified')
  if (nameStatus.includes('\0')) {
    const fields = nameStatus.split('\0')
    for (let i = 0; i + 1 < fields.length; i += 2) mark(fields[i]!, fields[i + 1]!)
  } else {
    for (const line of nameStatus.split('\n')) {
      const m = /^([AMD])\t(.+)$/.exec(line)
      if (m) mark(m[1]!, m[2]!)
    }
  }
  const list: SplitFileChange[] = []
  let additions = 0
  let deletions = 0
  for (const row of numstat.split(numstat.includes('\0') ? '\0' : '\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(row)
    if (!m) continue
    const [, a, d, path] = m
    const binary = a === '-' || d === '-'
    if (!binary) {
      additions += Number(a)
      deletions += Number(d)
    }
    list.push({
      path: path!,
      status: status.get(path!) ?? 'modified',
      ...(binary ? { binary: true } : { additions: Number(a), deletions: Number(d) }),
    })
  }
  const size = (f: SplitFileChange) => (f.additions ?? 0) + (f.deletions ?? 0)
  list.sort((x, y) => size(y) - size(x) || x.path.localeCompare(y.path))
  return { files: list.length, additions, deletions, changes: list.slice(0, SPLIT_CHANGES_MAX) }
}

export function splitChangesFromGit(numstat: string, nameStatus: string): SplitFileChange[] {
  return splitStats(numstat, nameStatus).changes
}

export function capSplitDiff(patch: string): string | undefined {
  const trimmed = patch.replace(/\n$/, '')
  if (!trimmed.trim()) return undefined
  if (trimmed.length <= SPLIT_DIFF_MAX_CHARS) return trimmed
  // Never split a surrogate pair or remove meaningful spaces from the final changed line.
  const end = SPLIT_DIFF_MAX_CHARS - (/[\ud800-\udbff]/.test(trimmed[SPLIT_DIFF_MAX_CHARS - 1]!) ? 1 : 0)
  return `${trimmed.slice(0, end)}\n… (${Buffer.byteLength(trimmed.slice(end))} more bytes truncated)`
}

type Result = { output: string; isError: boolean }
export type IsolatedTaskResult = Result & { interrupted?: boolean; forCommit?: AuthorVisual['forCommit'] }
export type FailureUpdate = (visual: VisualReport) => AgentEvent
export type IsolatedTask = (id: string, task: TaskInput, worktree: WorktreeInfo, signal?: AbortSignal, failure?: FailureUpdate) => AsyncGenerator<AgentEvent, IsolatedTaskResult>

/** A child can mention earlier test results. Only its final verdict counts, before the Task footer. */
function testVerdict(output: string): SplitTaskState['tests'] {
  const report = output.trimEnd().replace(/\n\n\[[^\n]+ agent · (?:done|failed|interrupted) · [^\n]+\]$/, '').trimEnd()
  const verdict = report.slice(report.lastIndexOf('\n') + 1).trim().toLowerCase()
  if (verdict === 'tests: passed') return 'passed'
  if (verdict === 'tests: failed') return 'failed'
  if (verdict === 'tests: not-run') return 'not-run'
  return 'not-reported'
}

/** A checkout changed by a command or hook is not ours to stage, commit or remove. */
async function assertCheckout(wt: WorktreeInfo) {
  const [root, branch] = await Promise.all([
    runGit(wt.path, ['rev-parse', '--show-toplevel']),
    runGit(wt.path, ['symbolic-ref', '--quiet', 'HEAD'], { ok: [1] }),
  ])
  if (branch.trim() !== 'refs/heads/' + wt.branch || await realpath(root.trim()) !== await realpath(wt.path))
    throw new Error('The checkout no longer matches the assigned Split branch.')
}

/** Kernel-owned execution metadata. Never read checkout ids from a model tool call. */
export interface SplitRunOptions {
  namePrefix?: string
  offset?: number
  baseSha?: string
  wave?: number
  handoffs?: Array<SplitHandoff | undefined>
}

export async function* runSplit(toolCallId: string, input: SplitInput, cwd: string, parent: AbortSignal | undefined, runTask: IsolatedTask, o: SplitRunOptions = {}): AsyncGenerator<AgentEvent, Result> {
  const close = new AbortController()
  const signal = parent ? AbortSignal.any([parent, close.signal]) : close.signal
  const namePrefix = o.namePrefix ?? 'split'
  const slots = new Slots(input.concurrency)
  const { offset = 0, wave } = o
  const handoffs = structuredClone(o.handoffs ?? [])
  const tasks = input.tasks.map(({ prompt, description, subagent_type }) => ({ prompt, description, subagent_type }))
  const base = o.baseSha ?? (await runGit(cwd, ['rev-parse', 'HEAD'])).trim()
  const states: SplitTaskState[] = tasks.map((task, i) => ({
    id: `${toolCallId}:${offset + i}`, description: task.description, status: 'queued', tests: 'not-reported',
    ...(wave ? {
      wave, prompt: task.prompt, subagent_type: task.subagent_type,
      from: handoffs[i]?.from ?? [], tips: handoffs[i]?.tips ?? [],
    } : {}),
  }))
  const update = (task: SplitTaskState): AgentEvent => ({ type: 'split.task', toolCallId, task: structuredClone(task) })
  for (const state of states) yield update(state)
  async function* one(i: number): AsyncGenerator<AgentEvent, void> {
    const state = states[i]!
    if (!(await slots.acquire(signal))) {
      state.status = 'interrupted'
      yield update(state)
      return
    }
    let wt: WorktreeInfo | undefined
    let forCommit: IsolatedTaskResult['forCommit']
    let taskOpen = false
    try {
      if (signal.aborted) { state.status = 'interrupted'; return }
      const handoff = handoffs[i]
      const context = handoff ? splitHandoffContext(handoff) : ''
      const start = wave || handoff || o.baseSha !== undefined ? await composeSplitBase(cwd, base, handoff?.tips ?? [], signal) : base
      state.baseSha = start
      signal.throwIfAborted()
      wt = await createWorktree(cwd, { name: o.namePrefix ? `${namePrefix}-${randomUUID().replace(/-/g, '').slice(0, 12)}` : `split-${randomUUID().slice(0, 12)}`, base: start })
      state.branch = wt.branch
      state.path = wt.path
      if (signal.aborted) { state.status = 'interrupted'; return }
      state.status = 'running'
      yield update(state)
      const task: TaskInput = { ...tasks[i]!, prompt: tasks[i]!.prompt + context + '\n\nWork only in this isolated worktree. Do not merge, push, change branches, or remove the worktree. Run appropriate tests and report the command and result explicitly. End with a line Tests: passed, Tests: failed, or Tests: not-run.' }
      // Synthetic Task rows retain the existing approval/transcript UX for each child.
      taskOpen = true
      yield { type: 'tool.call', toolCallId: state.id, name: 'Task', input: task }
      signal.throwIfAborted()
      // During repair publish the measured problem on the working copy.
      // Only the snapshot check below can persist a final visual result.
      const result = yield* runTask(state.id, task, wt, signal, visual => update({ ...state, visual }))
      forCommit = result.forCommit
      state.report = result.output
      state.tests = testVerdict(result.output)
      state.status = signal.aborted || result.interrupted ? 'interrupted' : result.isError ? 'failed' : 'done'
      taskOpen = false
      yield { type: 'tool.result', toolCallId: state.id, name: 'Task', output: result.output, isError: state.status !== 'done' }
    } catch (e) {
      state.status = signal.aborted ? 'interrupted' : 'failed'
      state.error = e instanceof Error ? e.message : String(e)
      if (taskOpen) yield { type: 'tool.result', toolCallId: state.id, name: 'Task', output: state.error, isError: true }
    } finally {
      if (wt) {
        try {
          // Preserve all changes before cleanup, including files the child never committed.
          // Normal hooks remain enabled. A failed hook leaves the worktree intact.
          await assertCheckout(wt)
          if (wave) await checkSplitAncestry(wt.path, wt.baseSha, (await runGit(wt.path, ['rev-parse', 'HEAD'])).trim())
          await runGit(wt.path, ['add', '-A'])
          const dirty = await runGit(wt.path, ['diff', '--cached', '--name-only', '-z'])
          if (dirty) {
            const [uName, uEmail] = await Promise.all([
              runGit(wt.path, ['config', 'user.name']).catch(() => ''),
              runGit(wt.path, ['config', 'user.email']).catch(() => ''),
            ])
            const ident = [
              ...(uName.trim() ? [] : ['-c', 'user.name=Open Ode Agent']),
              ...(uEmail.trim() ? [] : ['-c', 'user.email=agent@local']),
            ]
            await runGit(wt.path, [...ident, 'commit', '-m', `Split: ${state.description}`])
            await assertCheckout(wt)
          }
          const tip = (await runGit(wt.path, ['rev-parse', 'HEAD'])).trim()
          if (wave) await checkSplitAncestry(wt.path, wt.baseSha, tip)
          state.headSha = tip
          if (forCommit && !signal.aborted && state.status === 'done') Object.assign(state, await forCommit(tip))
          const [nums, names, patch] = await Promise.all([
            runGit(wt.path, ['diff', '--no-renames', '--numstat', '-z', wt.baseSha, tip]),
            runGit(wt.path, ['diff', '--no-renames', '--name-status', '-z', wt.baseSha, tip]),
            runGit(wt.path, ['diff', '--no-renames', '--no-color', wt.baseSha, tip]),
          ])
          const { changes, ...counts } = splitStats(nums, names)
          Object.assign(state, counts)
          if (changes.length) state.changes = changes
          const capped = capSplitDiff(patch)
          if (capped) state.diff = capped
          // Retain branch even for failed/aborted children; no force removal or branch deletion.
          await runGit(wt.root, ['worktree', 'remove', wt.path])
          await unlink(`${wt.path}.json`).catch(() => {})
          state.cleaned = true
        } catch (e) {
          state.cleaned = false
          state.error = `${state.error ? state.error + '; ' : ''}Recovery worktree retained: ${e instanceof Error ? e.message : String(e)}`
          if (state.status === 'done') state.status = 'failed'
        }
      }
      if (state.status !== 'done' && state.tests === 'passed') state.tests = 'not-reported'
      slots.release()
      yield update(state)
    }
  }
  const workers = states.map((_, i) => one(i))
  let drained = false
  try {
    for await (const e of mergeGenerators(workers)) if (!e.done) yield e.event
    drained = true
  } finally {
    // mergeGenerators prefetches one event. An early return must cancel queued
    // workers and wait for any in-flight worktree cleanup before returning.
    if (!drained) {
      close.abort()
      await Promise.allSettled(workers.map(worker => worker.return()))
    }
  }
  return { output: JSON.stringify({ tasks: states, note: 'Branches retained for review. No merge or push. Test status is child-reported, not independently verified.' }), isError: states.some((s) => s.status !== 'done') }
}
