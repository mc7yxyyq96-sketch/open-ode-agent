import { useMemo, useState } from 'react'
import { GitFork } from 'lucide-react'
import type { SplitFileChange, SplitTaskState } from '@ode/core'
import type { AgentClient, ApiError } from '@ode/client'
import type { ToolItem } from '../lib/group'
import { t } from '../i18n'

const STATUS = { queued: 'Queued', running: 'Running', done: 'Done', failed: 'Failed', interrupted: 'Stopped' } as const
const FILE_STATUS = { added: 'Added', modified: 'Modified', deleted: 'Deleted' } as const
const TESTS = {
  passed: 'Tests: passed (child report)',
  failed: 'Tests: failed (child report)',
  'not-run': 'Tests: not run',
  'not-reported': 'Tests: not reported',
} as const

type Outcome = { kind: 'merged'; into: string; sha: string } | { kind: 'discarded' }

function fileLine(change: SplitFileChange) {
  const counts = change.binary
    ? t('Binary')
    : <><b>+{change.additions ?? 0}</b> / −{change.deletions ?? 0}</>
  return (
    <li key={change.path} className={`split-file ${change.status}`} data-testid="split-file">
      <span className="split-file-status">{t(FILE_STATUS[change.status])}</span>
      <code className="split-file-path" title={change.path}>{change.path}</code>
      <span className="split-file-counts">{counts}</span>
    </li>
  )
}

function TaskCard({
  task,
  outcome,
  busy,
  canAct,
  onMerge,
  onDiscard,
  onRerun,
  rerunning,
  previous,
}: {
  task: SplitTaskState
  outcome?: Outcome
  busy?: boolean
  canAct?: boolean
  onMerge?: () => void
  onDiscard?: () => void
  /** BL-310c-rerun: set only when the card knows the child's brief */
  onRerun?: () => void
  rerunning?: boolean
  /** branch this card was re-run from (kept until the user discards it) */
  previous?: string
}) {
  const changes = task.changes ?? []
  const more = task.files !== undefined && task.files > changes.length ? task.files - changes.length : 0
  const showActions = canAct && !!task.branch && !outcome && !rerunning && task.status !== 'queued' && task.status !== 'running'
  const status = rerunning ? 'running' : task.status
  return (
    <article className={`split-task ${status}${outcome ? ` outcome-${outcome.kind}` : ''}`} data-testid="split-task" aria-busy={rerunning || undefined}>
      <div className="split-task-title">
        <strong>{task.description}</strong>
        <span role="status">{rerunning ? t('Re-running…') : t(STATUS[task.status])}</span>
      </div>
      {task.branch && <code data-testid="split-branch">{task.branch}</code>}
      {previous && (
        <small className="split-rerun-note" data-testid="split-rerun-note">{t('Re-run of {branch} · old branch kept until you discard it', { branch: previous })}</small>
      )}
      {rerunning && <p className="split-rerun-progress" data-testid="split-rerun-progress">{t('Re-running in a fresh worktree from HEAD…')}</p>}
      <div className="split-stats">
        {task.files !== undefined
          ? <span>{t('{n} changed files', { n: task.files })} · <b>+{task.additions ?? 0}</b> / −{task.deletions ?? 0}</span>
          : t('Waiting for diff')}
        <span>{t(TESTS[task.tests])}</span>
      </div>
      {changes.length > 0 && (
        <details className="split-files" open={changes.length <= 8} data-testid="split-files">
          <summary>{t('Changed files')}</summary>
          <ul>{changes.map(fileLine)}</ul>
          {more > 0 && <small className="split-files-more">{t('and {n} more', { n: more })}</small>}
        </details>
      )}
      {task.diff && (
        <details className="split-diff" data-testid="split-diff">
          <summary>{t('Diff preview')}</summary>
          <pre>{task.diff}</pre>
        </details>
      )}
      {task.cleaned !== undefined && (
        <small>{task.cleaned ? t('Worktree cleaned · branch retained') : t('Worktree retained for recovery')}</small>
      )}
      {task.error && <p className="err">{task.error}</p>}
      {task.report && (
        <details>
          <summary>{t('Report')}</summary>
          <pre>{task.report}</pre>
        </details>
      )}
      {outcome?.kind === 'merged' && (
        <p className="split-outcome" data-testid="split-merged">{t('Merged into {into} · {sha}', { into: outcome.into, sha: outcome.sha })}</p>
      )}
      {outcome?.kind === 'discarded' && (
        <p className="split-outcome" data-testid="split-discarded">{t('Branch discarded')}</p>
      )}
      {showActions && (
        <div className="split-actions" role="group" aria-label={t('Branch actions')}>
          {task.status === 'done' && (
            <button type="button" className="split-btn primary" disabled={busy} data-testid="split-merge" onClick={onMerge}>{t('Merge')}</button>
          )}
          {onRerun && (
            <button type="button" className="split-btn" disabled={busy} data-testid="split-rerun" title={t('Run this task again in a fresh worktree')} onClick={onRerun}>{t('Re-run')}</button>
          )}
          <button type="button" className="split-btn" disabled={busy} data-testid="split-discard" onClick={onDiscard}>{t('Discard')}</button>
        </div>
      )}
    </article>
  )
}

export type SplitCardProps = {
  item: ToolItem
  client?: AgentClient | null
  cwd?: string
  onNotice?: (msg: string) => void
  /** fixtures/tests: cards already re-run (card id → new state) */
  initialReruns?: Record<string, Rerun>
}

type Rerun = { previous?: string; task: SplitTaskState }

/** BL-310c Parallel run view: file list + diff + merge / discard / ordered merge with conflict help; BL-310c-rerun: re-run one child. */
export function SplitCard({ item, client, cwd, onNotice, initialReruns }: SplitCardProps) {
  let base: SplitTaskState[] = item.parallel ?? []
  let problem: string | undefined
  if (!base.length && item.output) {
    try { base = JSON.parse(item.output).tasks ?? [] } catch { problem = item.output }
  }
  if (!base.length && Array.isArray(item.input?.tasks)) {
    base = item.input.tasks.map((task: { description: string }, i: number) => ({
      id: String(i),
      description: task.description,
      status: item.status === 'denied' ? 'interrupted' : item.status === 'error' ? 'failed' : 'queued',
      tests: 'not-reported',
    }))
  }

  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({})
  const [reruns, setReruns] = useState<Record<string, Rerun>>(initialReruns ?? {})
  const [rerunningId, setRerunningId] = useState<string | undefined>()
  const tasks = base.map((task) => reruns[task.id]?.task ?? task)
  const briefOf = (task: SplitTaskState, i: number): string | undefined => {
    const fromInput = Array.isArray(item.input?.tasks) ? item.input.tasks[i]?.prompt : undefined
    return task.prompt ?? (typeof fromInput === 'string' && fromInput.trim() ? fromInput : undefined)
  }
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<{ branch: string; into: string; files: string[]; steps: string[] } | null>(null)
  const [error, setError] = useState<string | undefined>()

  const canAct = !!(client && cwd && item.status !== 'running' && item.status !== 'awaiting')
  const mergeable = useMemo(
    () => tasks.filter((task) => task.status === 'done' && task.branch && !outcomes[task.id]),
    [tasks, outcomes],
  )

  async function run(action: () => Promise<void>) {
    if (!client || !cwd || busy) return
    setBusy(true)
    setError(undefined)
    setConflict(null)
    try {
      await action()
    } catch (e) {
      const err = e as ApiError
      if (err?.code === 'conflicts' && Array.isArray(err.files)) {
        setConflict({
          branch: String((err as { branch?: string }).branch ?? ''),
          into: 'HEAD',
          files: err.files,
          steps: String(err.message || '').split('\n').filter(Boolean),
        })
      } else {
        setError(err?.message || String(e))
      }
      onNotice?.(err?.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  const mergeOne = (task: SplitTaskState) => run(async () => {
    const r = await client!.mergeSplitBranch(cwd!, task.branch!, { message: `Merge Split: ${task.description}` })
    setOutcomes((o) => ({ ...o, [task.id]: { kind: 'merged', into: r.into, sha: r.sha } }))
    onNotice?.(t('Merged into {into} · {sha}', { into: r.into, sha: r.sha }))
  })

  const discardOne = (task: SplitTaskState) => run(async () => {
    if (!window.confirm(t('Discard branch {branch}? The commits stay until git garbage-collects them.', { branch: task.branch! }))) return
    await client!.discardSplitBranch(cwd!, task.branch!)
    setOutcomes((o) => ({ ...o, [task.id]: { kind: 'discarded' } }))
    onNotice?.(t('Branch discarded'))
  })

  const rerunOne = (task: SplitTaskState, prompt: string) => run(async () => {
    if (!window.confirm(t('Re-run this task in a fresh worktree? The old branch stays until you Discard it.'))) return
    setRerunningId(task.id)
    try {
      const r = await client!.rerunSplitChild({ cwd: cwd!, prompt, description: task.description, id: task.id, ...(task.branch ? { branch: task.branch } : {}) })
      setReruns((prev) => ({ ...prev, [task.id]: { previous: r.previous ?? task.branch, task: { ...r.task, id: task.id } as SplitTaskState } }))
      setOutcomes(({ [task.id]: _drop, ...rest }) => rest)
      onNotice?.(r.task.status === 'done'
        ? t('Re-run finished on {branch}', { branch: r.task.branch ?? '' })
        : t('Re-run ended: {status}', { status: t(STATUS[r.task.status]) }))
    } finally {
      setRerunningId(undefined)
    }
  })

  const mergeAll = () => run(async () => {
    const branches = mergeable.map((task) => task.branch!)
    if (!branches.length) return
    const r = await client!.mergeSplitOrdered(cwd!, branches)
    const byBranch = new Map(mergeable.map((task) => [task.branch!, task.id]))
    setOutcomes((prev) => {
      const next = { ...prev }
      for (const m of r.merged) {
        const id = byBranch.get(m.branch)
        if (id) next[id] = { kind: 'merged', into: m.into, sha: m.sha }
      }
      return next
    })
    if (r.conflict) {
      setConflict(r.conflict)
      onNotice?.(t('Stopped at conflict on {branch}', { branch: r.conflict.branch }))
    } else {
      onNotice?.(t('Merged {n} branches in order', { n: r.merged.length }))
    }
  })

  return (
    <section className="split-card" aria-label={t('Parallel run')} data-testid="split-card">
      <header>
        <GitFork size={16} />
        <strong>{t('Parallel run')}</strong>
        <span>{t('Isolated branches · merge or discard after review')}</span>
      </header>
      <div className="split-tasks">
        {tasks.map((task, i) => {
          const prompt = briefOf(task, i)
          return (
            <TaskCard
              key={task.id}
              task={task}
              outcome={outcomes[task.id]}
              busy={busy}
              canAct={canAct}
              onMerge={() => void mergeOne(task)}
              onDiscard={() => void discardOne(task)}
              onRerun={prompt && client?.rerunSplitChild ? () => void rerunOne(task, prompt) : undefined}
              rerunning={rerunningId === task.id}
              previous={reruns[task.id]?.previous}
            />
          )
        })}
      </div>
      {problem && <p role="alert" className="err">{problem}</p>}
      {error && <p role="alert" className="err" data-testid="split-error">{error}</p>}
      {conflict && (
        <aside className="split-conflict" role="alert" data-testid="split-conflict">
          <strong>{t('Merge conflict help')}</strong>
          <p>{t('Stopped before changing the tree. Conflicting files:')}</p>
          <ul>{conflict.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul>
          <pre>{conflict.steps.join('\n')}</pre>
        </aside>
      )}
      <footer className="split-footer">
        <span>{t('Review branches before merging. Test results are child-reported.')}</span>
        {canAct && mergeable.length > 1 && (
          <button type="button" className="split-btn primary" disabled={busy} data-testid="split-merge-all" onClick={() => void mergeAll()}>
            {t('Merge all in order')}
          </button>
        )}
      </footer>
    </section>
  )
}
