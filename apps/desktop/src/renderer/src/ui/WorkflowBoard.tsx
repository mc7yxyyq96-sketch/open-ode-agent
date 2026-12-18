// Interactive multi-stage gated Workflow Board component.
import type { WorkflowActionBody, WorkflowStage, WorkflowState, WorkflowTask, WorkflowTaskStatus } from '@ode/client'
import {
  AlertTriangle,
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  FolderCode,
  Hand,
  Hourglass,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Workflow,
} from 'lucide-react'
import { useState } from 'react'
import { t } from '../i18n'
import { shortModel } from '../lib/agents'
import { teamRoleOf } from '../lib/fold-team'
import { acceptanceMet, waitsFor } from '../lib/plan'
import { detectWriteScopeOverlaps, WORKFLOW_STATUS_LABEL, workflowProgressView } from '../lib/workflow'
import { roleName } from './Agent'
import { RoleBadge } from './Agents'
import { Spinner } from './Tool'
import './workflow-board.css'

export function WorkflowStatePill({ status }: { status: WorkflowTaskStatus }) {
  const icon =
    status === 'running' ? (
      <Spinner />
    ) : status === 'awaiting_review' ? (
      <Hand size={11} />
    ) : status === 'approved' || status === 'done' ? (
      <CircleCheck size={11} />
    ) : status === 'rework' ? (
      <RotateCcw size={11} />
    ) : status === 'failed' ? (
      <CircleAlert size={11} />
    ) : status === 'paused' ? (
      <Pause size={11} />
    ) : status === 'pending' ? (
      <Hourglass size={11} />
    ) : (
      <CircleSlash size={11} />
    )
  return (
    <span className={`wf-pill st-${status}`} data-workflow-state={status}>
      {icon}
      <span>{WORKFLOW_STATUS_LABEL[status]}</span>
    </span>
  )
}

function TaskCard({
  task,
  workflowPaused,
  busyKey,
  onOpen,
  onAction,
}: {
  task: WorkflowTask
  workflowPaused?: boolean
  busyKey?: string | null
  onOpen?: (agentId: string) => void
  onAction?: (body: WorkflowActionBody) => Promise<void> | void
}) {
  const [reworkOpen, setReworkOpen] = useState(false)
  const [evidence, setEvidence] = useState('')
  const model = shortModel(task.model)
  const canApprove = Boolean(onAction) && (task.status === 'awaiting_review' || (task.gate && task.status === 'done'))
  const canRework =
    Boolean(onAction) &&
    !workflowPaused &&
    Boolean(task.agentId) &&
    (task.status === 'awaiting_review' || task.status === 'done' || task.status === 'failed' || task.status === 'interrupted')
  const approving = busyKey === `approve:${task.id}`
  const reworking = busyKey === `rework:${task.id}`

  const submitRework = async () => {
    const trimmed = evidence.trim()
    if (!trimmed || !onAction) return
    await onAction({ action: 'rework', taskId: task.id, evidence: trimmed })
    setEvidence('')
    setReworkOpen(false)
  }

  return (
    <div className={`wf-task st-${task.status}`} data-testid={`wf-task-${task.id}`}>
      <div className="wf-task-top">
        <RoleBadge role={task.role} size={22} />
        {task.agentId && onOpen ? (
          <button type="button" className="wf-task-link" onClick={() => onOpen(task.agentId!)} title={t('Click to open its transcript')}>
            <span className="mono">#{task.id}</span>
            <span>{task.description}</span>
          </button>
        ) : (
          <span className="wf-task-title">
            <span className="mono">#{task.id}</span> {task.description}
          </span>
        )}
        <span className="grow" />
        <WorkflowStatePill status={task.status} />
      </div>

      <div className="wf-meta-row">
        <span className="wf-chip">{roleName(task.role)}</span>
        {model && <span className="wf-chip mono" title={task.model}>{model}</span>}
        {task.gate && (
          <span className="wf-gate-badge">
            <ShieldCheck size={11} /> {t('Review gate')}
          </span>
        )}
        {task.writeScope.map((scope) => (
          <span key={scope} className="wf-chip mono" data-write-scope={scope} title={t('Write scope: {scope}', { scope })}>
            <FolderCode size={11} /> {scope}
          </span>
        ))}
        {!!task.reworkCount && <span className="wf-chip">{t('Rework #{n}', { n: task.reworkCount })}</span>}
        {!!task.waitingOn?.length && task.status === 'pending' && <span>{waitsFor(task.waitingOn)}</span>}
      </div>

      {task.acceptance.length > 0 && (
        <div>
          <span className="wf-chip">{t('Agent-reported criteria')}</span>
          <ul className="wf-criteria" aria-label={t('Acceptance criteria')}>
            {task.acceptance.map((c) => {
              const met = (task.status === 'done' || task.status === 'awaiting_review' || task.status === 'approved') && acceptanceMet(task.summary ?? '', c)
              return (
                <li key={c} className={`wf-criterion ${met ? 'met' : ''}`} data-criterion-met={met ? '1' : '0'}>
                  {met ? <Check size={12} /> : <Circle size={11} />}
                  <span>{c}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {task.reworkEvidence && (
        <div className="wf-evidence-note" data-testid={`wf-evidence-${task.id}`}>
          <strong>{t('Rework evidence:')}</strong> {task.reworkEvidence}
        </div>
      )}

      {(canApprove || canRework) && (
        <div className="wf-actions">
          {canApprove && (
            <button
              type="button"
              className="btn sm primary"
              data-testid={`wf-approve-${task.id}`}
              disabled={approving}
              onClick={() => void onAction?.({ action: 'approve', taskId: task.id })}
            >
              <Check size={12} /> {t('Approve gate')}
            </button>
          )}
          {canRework && (
            <button
              type="button"
              className="btn sm"
              data-testid={`wf-rework-toggle-${task.id}`}
              disabled={reworking}
              onClick={() => setReworkOpen((v) => !v)}
            >
              <RotateCcw size={12} /> {t('Rework with evidence')}
            </button>
          )}
        </div>
      )}

      {reworkOpen && (
        <div className="wf-rework-box" data-testid={`wf-rework-form-${task.id}`}>
          <textarea
            data-testid={`wf-rework-input-${task.id}`}
            placeholder={t('Describe what failed acceptance or needs fixing…')}
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
          />
          <div className="wf-actions">
            <button
              type="button"
              className="btn sm primary"
              data-testid={`wf-rework-submit-${task.id}`}
              disabled={!evidence.trim() || reworking}
              onClick={() => void submitRework()}
            >
              <RotateCcw size={12} /> {t('Send for rework')}
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setReworkOpen(false)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function StageCard({
  stage,
  tasks,
  workflowPaused,
  busyKey,
  onOpen,
  onAction,
}: {
  stage: WorkflowStage
  tasks: WorkflowTask[]
  workflowPaused?: boolean
  busyKey?: string | null
  onOpen?: (agentId: string) => void
  onAction?: (body: WorkflowActionBody) => Promise<void> | void
}) {
  const hasAwaiting = Boolean(onAction) && tasks.some((x) => x.status === 'awaiting_review')
  // Only translate the default names of our own generated teams. The action key stays unchanged.
  const generated = tasks.length && tasks.every((task) => teamRoleOf(task.id)) ? /^Stage ([1-9]\d*)$/.exec(stage.name) : null
  const stageApproving = busyKey === `approve:${stage.name}`
  return (
    <div className="wf-stage" data-testid={`wf-stage-${stage.index}`}>
      <div className="wf-stage-head">
        <span className="wf-stage-name">{generated ? t('Stage {n}', { n: generated[1]! }) : stage.name}</span>
        <span className="wf-stage-count">
          {stage.completedCount}/{stage.totalCount}
        </span>
        {stage.gate && (
          <span className="wf-gate-badge">
            <ShieldCheck size={11} /> {t('Stage gate')}
          </span>
        )}
        <span className="grow" />
        {hasAwaiting && tasks.length > 1 && (
          <button
            type="button"
            className="btn sm"
            data-testid={`wf-approve-stage-${stage.index}`}
            disabled={stageApproving}
            onClick={() => void onAction?.({ action: 'approve', stage: stage.name })}
          >
            <Check size={12} /> {t('Approve stage')}
          </button>
        )}
        <WorkflowStatePill status={stage.status} />
      </div>
      <div className="wf-tasks">
        {tasks.map((task) => (
          <TaskCard key={task.id} task={task} workflowPaused={workflowPaused} busyKey={busyKey} onOpen={onOpen} onAction={onAction} />
        ))}
      </div>
    </div>
  )
}

export function WorkflowBoard({
  workflow,
  busyKey,
  error,
  onOpen,
  onAction,
}: {
  workflow: WorkflowState
  busyKey?: string | null
  error?: string
  onOpen?: (agentId: string) => void
  onAction?: (body: WorkflowActionBody) => Promise<void> | void
}) {
  if (!workflow.tasks.length) return null
  const prog = workflowProgressView(workflow)
  const overlaps = detectWriteScopeOverlaps(workflow.tasks)
  const byId = new Map(workflow.tasks.map((x) => [x.id, x] as const))
  const togglingPause = busyKey === 'pause:all' || busyKey === 'resume:all'

  return (
    <section className="wf-board" data-testid="workflow-board" aria-label={t('Workflow board')}>
      <div className="wf-head">
        <div className="wf-title-wrap">
          <div className="wf-title-row">
            <Workflow size={14} />
            <span>{t('Workflow board')}</span>
            {workflow.paused && <WorkflowStatePill status="paused" />}
          </div>
          {workflow.goal && <div className="wf-goal">{workflow.goal}</div>}
        </div>
        {onAction && (
          <button
            type="button"
            className="btn sm"
            data-testid="wf-toggle-pause"
            disabled={togglingPause}
            onClick={() => void onAction({ action: workflow.paused ? 'resume' : 'pause' })}
          >
            {workflow.paused ? (
              <>
                <Play size={12} /> {t('Resume')}
              </>
            ) : (
              <>
                <Pause size={12} /> {t('Pause')}
              </>
            )}
          </button>
        )}
      </div>

      <div className="wf-progress-wrap">
        <div className="wf-progress-meta">
          <span>{t('{done} of {total} tasks completed ({pct}%)', { done: prog.completed, total: prog.total, pct: prog.percent })}</span>
          {prog.awaitingCount > 0 && <span>{t('{n} awaiting review', { n: prog.awaitingCount })}</span>}
        </div>
        <div
          className="wf-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={prog.percent}
          aria-label={t('Workflow progress')}
        >
          <div className={`wf-progress-fill ${prog.percent === 100 ? 'done' : ''}`} style={{ width: `${prog.percent}%` }} />
        </div>
      </div>

      {overlaps.length > 0 && (
        <div className="wf-alert" data-testid="wf-scope-overlap">
          <AlertTriangle size={13} />
          <span>
            {t('Overlapping write scopes serialized automatically: {pairs}', {
              pairs: overlaps.map((o) => `#${o.a} ↔ #${o.b} (${o.prefix})`).join(', '),
            })}
          </span>
        </div>
      )}

      {error && (
        <div className="wf-alert err" role="alert">
          <CircleAlert size={13} />
          <span>{error}</span>
        </div>
      )}

      <div className="wf-stages">
        {workflow.stages.map((stage) => {
          const stageTasks = stage.taskIds.map((id) => byId.get(id)).filter((x): x is WorkflowTask => Boolean(x))
          return <StageCard key={stage.name} stage={stage} tasks={stageTasks} workflowPaused={workflow.paused} busyKey={busyKey} onOpen={onOpen} onAction={onAction} />
        })}
      </div>
    </section>
  )
}
