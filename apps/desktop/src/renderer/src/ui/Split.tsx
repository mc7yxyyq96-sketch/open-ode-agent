import { Fragment, useEffect, useRef, useState } from 'react'
import { Files, GitBranch, GitFork, RotateCw } from 'lucide-react'
import { CopyButton } from './Code'
import { localizeReport } from '../lib/core-text'
import { useFold } from '../lib/fold-mode'
import { maskCommand, maskOutput, maskText } from '../lib/mask'
import { foldPreview } from './FoldTool'
import './fold-split.css'
import type { SplitFileChange, SplitTaskState } from '@ode/core'
import type { AgentClient, ApiError } from '@ode/client'
import type { ToolItem } from '../lib/group'
import { t } from '../i18n'
import { useLocale } from '../i18n/react'
import { handoffState, waveLabel, waveSources } from '../lib/split-waves'
import { Handoff, RoundHeading, WaveBrief } from './SplitWave'
import { receiptSpec } from '../lib/visual-folds'
import { PreviewTask } from './VisualReceipt'
import { activeRetry, splitTasks } from '../lib/split-retries'
import type { SplitCheck } from '@ode/server'
import { appliesTo, canApply, checkIssue, sameBranches, SplitCheckPanel, VerifyButton } from './SplitCheck'
import { useSplitChecks } from './SplitChecksContext'
import { useSplitRetries } from './SplitRetryContext'
import { AttemptPicker, RetryControls, type Attempt } from './SplitAttempts'

const STATUS = { queued: 'Queued', running: 'Running', done: 'Done', failed: 'Failed', interrupted: 'Stopped' } as const
const FILE_STATUS = { added: 'Added', modified: 'Modified', deleted: 'Deleted' } as const
const TESTS = {
  passed: 'Tests: passed (child report)',
  failed: 'Tests: failed (child report)',
  'not-run': 'Tests: not run',
  'not-reported': 'Tests: not reported',
} as const

type Outcome = { kind: 'merged'; into: string; sha: string } | { kind: 'discarded' }

/** Only compare paths that were actually reported. Overlap is not proof of a Git conflict. */
function commonPaths(tasks: SplitTaskState[]) {
  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const task of tasks) {
    for (const path of new Set(task.changes?.map(change => change.path))) {
      if (seen.has(path)) shared.add(path)
      seen.add(path)
    }
  }
  return shared
}

export function SplitBrief({ item }: { item: ToolItem }) {
  if (item.input?.adaptive === true) return <WaveBrief item={item} />
  const tasks = item.input?.tasks
  const limit = item.input?.concurrency ?? 3
  if (!Array.isArray(tasks) || !tasks.length || !Number.isInteger(limit)
    || !tasks.every(r => typeof r?.description === 'string' && typeof r.prompt === 'string')) {
    return <pre className="out pad">{foldPreview(item)}</pre>
  }
  return <div className="split-brief">
    <p>{t('Each task starts from the last commit in its own Git worktree. Uncommitted changes stay here. Nothing is merged or pushed automatically.')}</p>
    <strong>{t('Up to {n} tasks at once', { n: Math.min(limit, tasks.length) })}</strong>
    <ol>{tasks.map((row, i) => (
      <li key={i}>
        <details>
          <summary>{maskText(row.description)} <code>{maskText(String(row.subagent_type ?? 'build'))}</code></summary>
          <pre>{maskCommand(row.prompt)}</pre>
        </details>
      </li>
    ))}</ol>
    <details><summary>{t('Original request')}</summary><pre>{foldPreview(item)}</pre></details>
  </div>
}

function fileLine(change: SplitFileChange, overlap?: ReadonlySet<string>) {
  const counts = change.binary
    ? t('Binary')
    : <><b>+{change.additions ?? 0}</b> / −{change.deletions ?? 0}</>
  return (
    <li key={change.path} className={`split-file ${change.status}`} data-testid="split-file">
      <span className="split-file-status">{t(FILE_STATUS[change.status])}</span>
      <code className="split-file-path" title={change.path}>{overlap?.has(change.path) && <span className="split-cross" role="img" aria-label={t('This file also changed on another branch')} title={t('This file also changed on another branch')}><Files size={12} /></span>}{change.path}</code>
      <span className="split-file-counts">{counts}</span>
    </li>
  )
}

type Snapshot = Awaited<ReturnType<AgentClient['splitBranchStates']>>

// Only the branch tip's ancestry can tell whether this checkout already contains it.
// In particular this does not infer a successful merge from the worker's report.
function useBranchCheck(client: AgentClient | null | undefined, cwd: string | undefined, branches: string[]) {
  const [request, refresh] = useState(0)
  const [result, setResult] = useState<{ key: string; client: AgentClient; snapshot?: Snapshot }>()
  const key = client?.splitBranchStates && cwd && branches.length ? JSON.stringify([cwd, request, branches]) : ''
  useEffect(() => {
    if (!key || !client || !cwd) return
    let stale = false
    const names: string[] = JSON.parse(key)[2]
    void client.splitBranchStates(cwd, names).then(
      snapshot => { if (!stale) setResult({ key, client, snapshot }) },
      () => { if (!stale) setResult({ key, client }) },
    )
    return () => { stale = true }
  }, [key, client, cwd])
  const current = result?.key === key && result.client === client ? result : undefined
  return { enabled: !!key, loading: !!key && !current, failed: !!current && !current.snapshot, snapshot: current?.snapshot, refresh: () => refresh(v => v + 1) }
}

function TaskCard({
  team,
  snapshot,
  wave,
  attempt,
  task,
  index,
  overlap,
  outcome,
  busy,
  canAct,
  onVerify,
  hasVerification,
  blockVerification,
  onDiscard,
  onRerun,
  rerunning,
  previous,
}: {
  team: string
  snapshot?: Snapshot
  wave?: { originals: SplitTaskState[]; toolId: string; joint: boolean; previous: boolean }
  attempt?: Attempt
  task: SplitTaskState
  index: number
  overlap?: ReadonlySet<string>
  outcome?: Outcome
  busy?: boolean
  canAct?: boolean
  onVerify?: () => void
  hasVerification?: boolean
  blockVerification?: boolean
  onDiscard?: () => void
  /** set only when the card knows the child's brief */
  onRerun?: () => void
  rerunning?: boolean
  /** branch this card was re-run from (kept until the user discards it) */
  previous?: string
}) {
  const fold = useFold()
  const changes = task.changes ?? []
  const more = task.files !== undefined && task.files > changes.length ? task.files - changes.length : 0
  const gitState = task.branch ? snapshot?.states[task.branch] : undefined
  const retry = attempt?.selected
  const active = retry && activeRetry(retry)
  const mayMerge = (!wave || task.files !== 0) && task.cleaned !== false && task.status === 'done' && !active && (!gitState || gitState === 'pending')
  const mayDiscard = task.cleaned !== false && gitState !== 'current' && gitState !== 'missing'
  const showActions = canAct && !!task.branch && !outcome && !rerunning && task.status !== 'queued' && task.status !== 'running' && (mayMerge || mayDiscard || !!onRerun)
  const status = rerunning ? 'running' : task.status
  const retryLabel = retry?.status === 'awaiting' ? t('Needs approval') : retry?.status === 'stopping' ? t('Stopping task…') : undefined
  const original = wave?.originals[index]
  const handoff = !!original && waveSources(original).length > 0
  const allowStart = !handoff && !!canAct && !active && !rerunning && status !== 'running' && status !== 'queued'
  return (
    <article className={`split-task ${status}${outcome ? ` outcome-${outcome.kind}` : ''}`} data-testid="split-task" data-split-task={task.id} data-retry={retry?.status} tabIndex={-1} aria-busy={status === 'running' || undefined}>
      <div className="split-task-title">
        {fold && <span className="split-leaf" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>}
        <strong>{wave ? waveLabel(task.description) : maskText(task.description)}</strong>
        <span role="status">{retryLabel ?? (rerunning ? t('Re-running…') : t(STATUS[task.status]))}</span>
      </div>
      {wave && original && <Handoff task={original} all={wave.originals} toolId={wave.toolId} joint={wave.joint} />}
      {attempt && <AttemptPicker attempt={attempt} />}
      {fold && gitState !== 'missing' && !outcome && !rerunning && !retry && <PreviewTask team={team} task={task} />}
      {task.branch && <code data-testid="split-branch">{fold && <GitBranch size={12} aria-hidden />}{task.branch}</code>}
      {previous && (
        <small className="split-rerun-note" data-testid="split-rerun-note">{t('Re-run of {branch} · old branch kept until you discard it', { branch: previous })}</small>
      )}
      {rerunning && <p className="split-rerun-progress" data-testid="split-rerun-progress">{t('Re-running in a fresh worktree from HEAD…')}</p>}
      {(fold || !!retry) && (status === 'running' || status === 'queued') ? (
        <p className="split-activity">{retry?.status === 'awaiting' ? t('Waiting for your decision in the retry session') : retry?.status === 'stopping' ? t('Saving the worktree before stopping') : status === 'running' && (task.branch || rerunning) ? t('Working in a separate worktree') : t('Waiting for a worktree')}</p>
      ) : !rerunning && <div className="split-stats">
        {task.files !== undefined
          ? <span>{t('{n} changed files', { n: task.files })} · <b>+{task.additions ?? 0}</b> / −{task.deletions ?? 0}</span>
          : task.cleaned === false ? t('The worktree may have unsaved changes.') : fold ? t('No changes recorded') : t('Waiting for diff')}
        <span data-result={task.tests}>{t(TESTS[task.tests])}</span>
      </div>}
      {!rerunning && changes.length > 0 && (
        <details className="split-files" open={changes.length <= 8 && !wave?.previous} data-testid="split-files">
          <summary>{t('Changed files')}</summary>
          <ul>{changes.map(change => fileLine(change, overlap))}</ul>
          {more > 0 && <small className="split-files-more">{t('and {n} more', { n: more })}</small>}
        </details>
      )}
      {!rerunning && task.diff && (
        <details className="split-diff" data-testid="split-diff">
          <summary>{t('Diff preview')}</summary>
          <pre>{maskOutput(task.diff)}</pre>
        </details>
      )}
      {!rerunning && outcome?.kind !== 'discarded' && gitState !== 'missing' && task.cleaned !== undefined && (
        <small>{task.cleaned ? t('Worktree cleaned · branch retained') : t('Worktree retained for recovery')}</small>
      )}
      {!rerunning && task.cleaned === false && task.path && <details data-testid="split-recovery-path">
        <summary>{t('Worktree path')}</summary>
        <div className="sr-path"><pre>{maskText(task.path)}</pre>
          {typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function' && <CopyButton text={task.path} label={t('Copy worktree path')} />}
        </div>
      </details>}
      {!rerunning && task.error && <p className="err">{wave ? waveLabel(task.error) : task.error === 'Retry interrupted when the server stopped.' ? t('Retry interrupted when the server stopped.') : maskOutput(task.error)}</p>}
      {!rerunning && task.report && (
        <details>
          <summary>{t('Report')}</summary>
          <pre>{maskOutput(localizeReport(task.report))}</pre>
        </details>
      )}
      {!active && !outcome && (gitState === 'included' || (wave && status === 'done')) && task.cleaned !== false && task.files === 0 && <span className="faint">{t('No changes to merge')}</span>}
      {!active && !outcome && gitState === 'included' && task.cleaned !== false && task.files !== 0 && (task.status === 'done' || !!task.files) && <p className="split-outcome" data-testid="split-included">{t('Already included in {into}', { into: snapshot!.into })}</p>}
      {!outcome && gitState === 'current' && <p className="split-outcome">{t('Checked out here')}</p>}
      {!outcome && gitState === 'missing' && <p className="faint">{t('Local branch not found')}</p>}
      {outcome?.kind === 'merged' && (
        <p className="split-outcome" data-testid="split-merged">{t('Merged into {into} · {sha}', { into: outcome.into, sha: outcome.sha })}</p>
      )}
      {outcome?.kind === 'discarded' && (
        <p className="split-outcome" data-testid="split-discarded">{t('Branch discarded')}</p>
      )}
      {attempt && <RetryControls key={String(status === 'running')} attempt={attempt} running={status === 'running'} disabled={!!busy} allowStart={allowStart} />}
      {showActions && !active && (
        <div className="split-actions" role="group" aria-label={t('Branch actions')}>
          {mayMerge && !wave?.joint && <VerifyButton disabled={!!busy || !!blockVerification} ready={hasVerification} onClick={onVerify} />}
          {onRerun && (
            <button type="button" className="split-btn" disabled={busy} data-testid="split-rerun" title={t('Run this task again in a fresh worktree')} onClick={onRerun}>{t('Re-run')}</button>
          )}
          {mayDiscard && <button type="button" className="split-btn" disabled={busy} data-testid="split-discard" onClick={onDiscard}>{t('Discard')}</button>}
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
  onGitChanged?: () => void
  /** fixtures/tests: cards already re-run (card id → new state) */
  initialReruns?: Record<string, Rerun>
}

type Rerun = { previous?: string; task: SplitTaskState }

/** Parallel run view: file list + diff + merge / discard / ordered merge with conflict help; re-run one child. */
export function SplitCard({ item, client, cwd, onNotice, onGitChanged, initialReruns }: SplitCardProps) {
  const fold = useFold()
  const zh = useLocale().locale === 'zh-CN'
  const hub = useSplitRetries()
  const gate = useSplitChecks()
  const [pick, select] = useState<{ branches: string[]; focus: number }>()
  const [starting, setStarting] = useState(false)
  const [rejected, setRejected] = useState<string>()
  const inFlight = useRef(false)
  let base = splitTasks(item)
  const adaptive = item.input?.adaptive === true || base.some(task => task.wave)
  const problem = !base.length && item.output
  const managed = hub && base.length && item.status !== 'denied' ? hub : undefined
  if (!base.length && Array.isArray(item.input?.tasks)) {
    base = item.input.tasks.map((task: { description: string }, i: number) => ({
      id: adaptive ? item.id + ':' + i : String(i),
      ...(adaptive ? { wave: 1 } : {}),
      description: task.description,
      status: item.status === 'error' ? 'failed' : item.status === 'running' || item.status === 'awaiting' ? 'queued' : 'interrupted',
      tests: 'not-reported',
    }))
  }

  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({})
  const [reruns, setReruns] = useState<Record<string, Rerun>>(initialReruns ?? {})
  const [rerunningId, setRerunningId] = useState<string | undefined>()
  const [choices, setChoices] = useState<Record<string, { latest: string; id: string }>>({})
  const attempts: (Attempt | undefined)[] = base.map(task => {
    if (!managed) return
    const history = managed.records.filter(record => record.toolCallId === item.id && record.taskId === task.id)
    const latest = history[0]?.id ?? ''
    const pick = choices[task.id]
    const selected = history.find(activeRetry) ?? (pick?.latest === latest ? history.find(r => r.id === pick.id) : history[0])
    return {
      originalId: task.id, toolId: item.id, history, selected,
      choose: id => setChoices(old => ({ ...old, [task.id]: { latest, id } })),
    }
  })
  const tasks = base.map((task, i) => attempts[i]?.selected?.task ?? reruns[task.id]?.task ?? task)
  const unsettled = managed && (managed.loading || managed.offline)
  const actionKey = (task: SplitTaskState) => JSON.stringify([task.id, task.branch])
  const briefOf = (task: SplitTaskState, i: number): string | undefined => {
    const fromInput = Array.isArray(item.input?.tasks) ? item.input.tasks[i]?.prompt : undefined
    return task.prompt ?? (typeof fromInput === 'string' && fromInput.trim() ? fromInput : undefined)
  }
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<{ branch: string; into: string; files: string[]; steps: string[] } | null>(null)
  const [error, setError] = useState<string | undefined>()

  const canAct = !!(client && cwd && item.status !== 'running' && item.status !== 'awaiting')
  const check = useBranchCheck(client, cwd, canAct && !unsettled ? tasks.flatMap(task =>
    task.branch && task.status !== 'queued' && task.status !== 'running' ? [task.branch] : []) : [])
  const mergeable = tasks.filter(task => (!adaptive || task.files !== 0) && task.status === 'done' && task.cleaned !== false && task.branch && !outcomes[actionKey(task)]
    && (!check.snapshot || check.snapshot.states[task.branch] === 'pending'))

  // Pin the panel to the active check. A historical result is eligible only
  // when all selected task versions match the exact tested branch order.
  const checks = (gate?.checks ?? []).filter(c => !hub || c.sessionId === hub.sid).sort((a, b) => b.createdAt - a.createdAt)
  const records = checks.filter(c => c.toolCallId === item.id)
  const running = records.find(c => c.active)
  const pending = mergeable.map(task => task.branch!)
  const { joined, missing, blocked: dependencyBlocked } = handoffState(base, tasks, pending, check.snapshot)
  const consistent = (branches: string[]) => branches.length === 1 ?
    !joined.has(branches[0]!) && !dependencyBlocked.has(branches[0]!)
    : !missing.size
  const eligible = (branches: string[]) => appliesTo(branches, pending) && consistent(branches)
  const belongs = (c: SplitCheck) => c.branches.length === c.taskIds.length && c.branches.every((branch, i) =>
    tasks.some(task => task.id === c.taskIds[i] && task.branch === branch))
  const matching = (branches: string[]) => records.find(c => sameBranches(c.branches, branches) && belongs(c))
  const reveal = (branches: string[]) => select(prev => ({ branches, focus: (prev?.focus ?? 0) + 1 }))
  const scope = running?.branches ?? (pick && eligible(pick.branches) ? pick.branches
    : records.find(c => belongs(c) && (eligible(c.branches) || c.status === 'merged'))?.branches)
  const current = running ?? (scope ? matching(scope) : undefined)
  // The server retires earlier results when a new check starts anywhere in
  // this session. Never offer an older pass while the refreshed list is in flight.
  const ready = !!current && current.id === checks[0]?.id && current.id !== rejected &&
    belongs(current) && consistent(current.branches) && canApply(current, pending)
  const receipt = current?.status === 'passed' && !ready ? { ...current, status: 'stale' as const } : current
  const hasRunningTasks = tasks.some(task => task.status === 'queued' || task.status === 'running')
  const otherCheck = checks.some(c => c.active && c.toolCallId !== item.id)
  const otherWork = otherCheck || hub?.records.some(activeRetry)
  const blocked = hub?.blockStart === 'plan' ? t('Leave plan mode to verify changes.')
    : hub?.blockStart || hasRunningTasks || otherWork ? t('Wait for the tasks to finish before verification.') : undefined
  const frozen = busy || check.loading || check.failed || !!unsettled
  const locked = !!(frozen || running || starting || gate?.loading || gate?.offline || otherCheck)
  const unavailable = !!(!canAct || blocked || gate?.loading || gate?.offline || !check.snapshot)
  const overlap = fold ? commonPaths(mergeable.filter(task => task.id !== rerunningId)) : undefined

  async function run(action: () => Promise<void>) {
    if (!client || !cwd || locked || inFlight.current) return
    inFlight.current = true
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
        setError(checkIssue(err?.message || String(e)))
      }
      if (err?.code === 'nothing-to-merge' || err?.code === 'not-found') check.refresh()
      onNotice?.(checkIssue(err?.message || String(e)))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const mergeOne = async (task: SplitTaskState, checkId: string) => {
    const r = await client!.mergeSplitBranch(cwd!, task.branch!, { checkId, message: `Merge Split: ${task.description}` })
    setOutcomes((o) => ({ ...o, [actionKey(task)]: { kind: 'merged', into: r.into, sha: r.sha } }))
    onGitChanged?.()
    onNotice?.(t('Merged into {into} · {sha}', { into: r.into, sha: r.sha }))
  }

  const discardOne = (task: SplitTaskState) => run(async () => {
    if (!window.confirm(t('Discard branch {branch}? The commits stay until git garbage-collects them.', { branch: task.branch! }))) return
    await client!.discardSplitBranch(cwd!, task.branch!)
    setOutcomes((o) => ({ ...o, [actionKey(task)]: { kind: 'discarded' } }))
    onNotice?.(t('Branch discarded'))
  })

  const rerunOne = (task: SplitTaskState, prompt: string) => run(async () => {
    if (!window.confirm(t('Re-run this task in a fresh worktree? The old branch stays until you Discard it.'))) return
    setRerunningId(task.id)
    try {
      const r = await client!.rerunSplitChild({ cwd: cwd!, prompt, description: task.description, id: task.id, ...(task.branch ? { branch: task.branch } : {}) })
      setReruns((prev) => ({ ...prev, [task.id]: { previous: r.previous ?? task.branch, task: { ...r.task, id: task.id } as SplitTaskState } }))
      setOutcomes(({ [actionKey(task)]: _drop, ...rest }) => rest)
      onNotice?.(r.task.status === 'done'
        ? t('Re-run finished on {branch}', { branch: r.task.branch ?? '' })
        : t('Re-run ended: {status}', { status: t(STATUS[r.task.status]) }))
    } finally {
      setRerunningId(undefined)
    }
  })

  const mergeAll = async (checkId: string) => {
    const r = await client!.mergeSplitOrdered(cwd!, pending, { checkId })
    const byBranch = new Map(mergeable.map((task) => [task.branch!, actionKey(task)]))
    setOutcomes((prev) => {
      const next = { ...prev }
      for (const m of r.merged) {
        const id = byBranch.get(m.branch)
        if (id) next[id] = { kind: 'merged', into: m.into, sha: m.sha }
      }
      return next
    })
    if (r.merged.length) onGitChanged?.()
    if (r.conflict) {
      setConflict(r.conflict)
      onNotice?.(t('Stopped at conflict on {branch}', { branch: r.conflict.branch }))
    } else {
      onNotice?.(t('Merged {n} branches in order', { n: r.merged.length }))
    }
  }

  const merge = (row: SplitCheck) => run(async () => {
    if (!gate || !ready || unavailable || receipt?.id !== row.id) return
    const first = mergeable.find(task => task.branch === row.branches[0])
    if (!first) return
    try {
      if (row.branches.length === 1) await mergeOne(first, row.id)
      else await mergeAll(row.id)
      gate.merged(row.id)
      check.refresh()
    } catch (e) {
      // Even a transport failure could mean the merge was applied elsewhere.
      // Never reuse this receipt until the repository is checked again.
      setRejected(row.id)
      gate.refresh()
      check.refresh()
      throw e
    }
  })

  return (
    <section className="split-card" data-split-call={item.id} aria-label={t('Parallel run')} data-testid="split-card">
      <header>
        <GitFork size={16} />
        <strong>{adaptive ? zh ? '自主开发' : 'Autonomous development' : fold ? t('Parallel coding') : t('Parallel run')}</strong>
        <span>{t('Isolated branches · merge or discard after review')}</span>
        {(check.enabled || (managed && canAct)) && <button className="icon-btn sm split-refresh" type="button" title={t('Recheck Git branches')} aria-label={t('Recheck Git branches')} disabled={busy || check.loading} onClick={() => {
          setOutcomes({})
          managed?.refresh()
          gate?.refresh()
          check.refresh()
        }}><RotateCw size={14} className={check.loading ? 'spin' : ''} /></button>}
      </header>
      {managed?.offline && <p className="faint" role="status">{t('Retry records unavailable. Refresh before making changes.')}</p>}
      {gate?.offline && <p className="faint" role="status">{t('Verification unavailable. Refresh before approving or merging.')}</p>}
      {check.failed && <p className="faint" role="status">{t('Could not verify local branches. Refresh to check again.')}</p>}
      {!!overlap?.size && <aside className="split-shared" role="status" aria-label={t('Check these files')}>
        <Files size={16} aria-hidden />
        <div>{t('Multiple branches edited the same files. Review the diffs before merging.')}
          <ul>{[...overlap].map(path => <li key={path}><code>{path}</code></li>)}</ul>
        </div>
      </aside>}
      <div className="split-tasks">
        {tasks.map((task, i) => {
          const prompt = briefOf(task, i)
          const original = base[i]!
          const joint = !!task.branch && joined.has(task.branch)
          const earlier = !!original.wave && original.wave !== base.at(-1)?.wave
          return (
            <Fragment key={original.id}>
              {!!original.wave && original.wave !== base[i - 1]?.wave &&
                <RoundHeading lead={original} count={base.filter(t => t.wave === original.wave).length} />}
              <TaskCard
                team={item.id}
                key={JSON.stringify([task.id, attempts[i]?.selected?.id])}
                wave={adaptive ? { originals: base, toolId: item.id, joint, previous: earlier } : undefined}
                attempt={attempts[i]}
                task={task}
                index={i}
                overlap={overlap}
                outcome={outcomes[actionKey(task)]}
                snapshot={check.snapshot}
                busy={locked}
                canAct={canAct}
                onVerify={gate && task.branch ? () => reveal([task.branch!]) : undefined}
                hasVerification={!!task.branch && !!matching([task.branch])}
                blockVerification={unavailable || (!!task.branch && !consistent([task.branch]))}
                onDiscard={() => void discardOne(task)}
                onRerun={!adaptive && !managed && !hub && prompt && client?.rerunSplitChild ? () => void rerunOne(task, prompt) : undefined}
                rerunning={rerunningId === task.id}
                previous={reruns[task.id]?.previous}
              />
            </Fragment>
          )
        })}
      </div>
      {problem && <p role="alert" className="err">{adaptive ? waveLabel(problem.startsWith('{') || problem.startsWith('Error: {')
        ? zh ? '任务记录不完整。' : 'Incomplete task record.' : problem) : maskOutput(problem)}</p>}
      {!!missing.size && !unavailable && <p role="alert" className="sw-warning" data-testid="wave-upstream">
        {zh ? '接力任务需要上游的首次执行版本。请切回原版本，并确认分支仍在。' :
          'Handoffs require original upstream versions. Select Original run and check that the branches still exist.'}
        {' '}{base.filter(task => missing.has(task.id)).map(task => waveLabel(task.description)).join(' · ')}
      </p>}
      {error && <p role="alert" className="err" data-testid="split-error">{error}</p>}
      {conflict && (
        <aside className="split-conflict" role="alert" data-testid="split-conflict">
          <strong>{t('Merge conflict help')}</strong>
          {conflict.branch && <p><code>{conflict.branch}</code></p>}
          <p>{Object.values(outcomes).some(o => o.kind === 'merged')
            ? t('Stopped at this branch. Earlier merges have been kept.')
            : t('Stopped before changing the tree. Conflicting files:')}</p>
          <ul>{conflict.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul>
          <pre>{conflict.steps.join('\n')}</pre>
        </aside>
      )}
      <footer className="split-footer">
        <span>{gate ? blocked || t('Verify selected changes before merging. Child reports are advisory.') : t('Review branches before merging. Test results are child-reported.')}</span>
        {canAct && !unsettled && pending.length > 1 && !hasRunningTasks && (
          <VerifyButton all disabled={locked || unavailable || !!missing.size} ready={!!matching(pending)} onClick={gate ? () => reveal(pending) : undefined} />
        )}
      </footer>
      {gate && scope && <SplitCheckPanel key={JSON.stringify([item.id, cwd, scope])} toolId={item.id} branches={scope}
        visualPlan={receiptSpec(item.output)} tasks={tasks} receipt={receipt} focus={pick?.focus ?? 0} busy={frozen || starting || !check.snapshot} blocked={blocked}
        ready={ready && !unavailable} onCancel={() => select(undefined)} onStarting={setStarting} onMerge={row => void merge(row)} />}
    </section>
  )
}
