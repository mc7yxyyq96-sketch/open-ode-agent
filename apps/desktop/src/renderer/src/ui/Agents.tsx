import type { ChatItem, PlanGraph as Graph, ToolItem, WorkflowActionBody, WorkflowState } from '@ode/client'
import { ArrowLeft, Bot, ChevronRight, CircleAlert, CircleCheck, CircleSlash, Clock, Coins, Hand, Hash, Network, RotateCw, SlidersHorizontal } from 'lucide-react'
import type { ReactNode } from 'react'
import { agentChain, agentsSummary, elapsedMs, fmtCost, fmtElapsed, fmtTokens, isActive, isExternalRow, shortModel, STATE_LABEL, type AgentRow, type AgentState } from '../lib/agents'
import { ROLE_ICON, roleName } from './Agent'
import { t as tr, tn } from '../i18n'
import { tj } from '../i18n/react'
import { localizeBrief } from '../lib/core-text'
import { Md } from './Code'
import { PlanGraph } from './PlanGraph'
import { Spinner } from './Tool'
import { ChildComposer, ChildCrumbs, type ChildTalkProps } from './ChildTalk' // NS-c
import { useSessionWorkflow, type WorkflowClientLike } from '../lib/workflow'
import { WorkflowBoard } from './WorkflowBoard'


export function RoleBadge({ role, state, size = 30 }: { role: string; state?: AgentState; size?: number }) {
  const Icon = ROLE_ICON[role] ?? Bot
  return (
    <span className={`ag-badge role-${ROLE_ICON[role] ? role : 'custom'} ${state ?? ''}`} style={{ width: size, height: size }} aria-hidden>
      <Icon size={Math.round(size * 0.5)} />
      {state && isActive({ state }) && <span className="ag-badge-ring" />}
    </span>
  )
}

function StateChip({ state }: { state: AgentState }) {
  const icon = state === 'running' ? <Spinner /> : state === 'awaiting' ? <Hand size={11} /> : state === 'done' ? <CircleCheck size={11} /> : state === 'failed' ? <CircleAlert size={11} /> : <CircleSlash size={11} />
  return (
    <span className={`ag-state ${state}`}>
      {icon}
      {STATE_LABEL[state]}
    </span>
  )
}

/** "model · 12s · 3.4k tok · $0.0012" pieces for a row */
function Facts({ r, now, full }: { r: AgentRow; now: number; full?: boolean }) {
  const model = shortModel(r.model)
  const cost = fmtCost(r.costUSD)
  // BL-094c: an external CLI's tokens and steps aren't ours to count
  const ext = isExternalRow(r)
  const tok = ext ? undefined : fmtTokens(r.tokens)
  const calls = ext ? 0 : (r.toolCalls ?? r.steps)
  return (
    <span className="ag-facts">
      {model && <span className="ag-model mono">{model}</span>}
      <span title={tr('Run time')}>
        <Clock size={11} /> {fmtElapsed(elapsedMs(r, now))}
      </span>
      {((full && !ext) || calls > 0) && (
        <span title={tr('Tool calls')}>
          <Hash size={11} />
          {tn(calls, '{n} call', '{n} calls')}
        </span>
      )}
      {tok && <span title={tr('Tokens (input + output)')}>{tr('{tok} tok', { tok })}</span>}
      {cost && (
        <span title={tr('Estimated cost')}>
          <Coins size={11} /> {cost}
        </span>
      )}
    </span>
  )
}

/** Side panel: every sub-agent of the session with role, model, state, run time and cost. */
export function AgentsPanel({
  rows,
  now,
  onOpen,
  onRefresh,
  loading,
  plan,
  onModels,
  helperOf,
  client,
  sessionId,
  workflow,
  onWorkflowAction,
}: {
  /** BL-115c: agent id → background helper id */
  helperOf?: Map<string, string>
  rows: AgentRow[]
  now: number
  onOpen(id: string): void
  onRefresh(): void
  loading?: boolean
  /** the session's delegation DAG, when tasks depend on each other */
  plan?: Graph
  /** BL-051: open Settings → Sub-agents models */
  onModels?(): void
  /** WF-a: optional explicit client/session/workflow overrides (auto-resolved in desktop app when omitted) */
  client?: WorkflowClientLike
  sessionId?: string
  workflow?: WorkflowState | null
  onWorkflowAction?: (body: WorkflowActionBody) => Promise<void> | void
}) {
  const watchKey = `${rows.map((r) => `${r.id}:${r.state}:${r.followUps ?? 0}`).join(',')}|${plan?.nodes.map((n) => `${n.key}:${n.state}`).join(',') ?? ''}`
  const wfLive = useSessionWorkflow({ client, sessionId, initial: workflow, watchKey, onChanged: onRefresh })
  const activeWf = workflow !== undefined ? workflow : wfLive.workflow
  const handleWfAction = onWorkflowAction ?? wfLive.act
  const modelsBtn = onModels && (
    <button className="btn sm ghost ag-models-btn" onClick={onModels} title={tr('Choose the model each sub-agent role uses')}>
      <SlidersHorizontal size={13} /> {tr('Models')}
    </button>
  )
  if (!rows.length && !plan && !activeWf?.tasks.length)
    return (
      <div className="panel-empty ag-empty">
        <span className="ag-empty-icon">
          <Network size={18} />
        </span>
        <div>
          {tj('No sub-agents yet. When the agent delegates with the {task} tool, each child shows up here with its role, model, progress and cost. Click one to read its own transcript.', { task: <code>Task</code> })}
          {modelsBtn && <div className="ag-empty-actions">{modelsBtn}</div>}
        </div>
      </div>
    )
  const { text, counts } = agentsSummary(rows)
  const order: AgentState[] = ['done', 'running', 'awaiting', 'failed', 'interrupted']
  return (
    <div className="ag-panel">
      <div className="panel-sub">
        <span>{text}</span>
        <span className="grow" />
        {modelsBtn}
        <button className="icon-btn sm" onClick={onRefresh} title={tr('Reload')} aria-label={tr('Reload sub-agents')}>
          {loading ? <Spinner /> : <RotateCw size={13} />}
        </button>
      </div>
      {activeWf && activeWf.tasks.length > 0 && (
        <WorkflowBoard workflow={activeWf} busyKey={wfLive.busyKey} error={wfLive.error} onOpen={onOpen} onAction={handleWfAction} />
      )}
      {plan && <PlanGraph g={plan} onOpen={onOpen} />}
      <div className="ag-meter" aria-hidden>
        {order.map((s) => (counts[s] ? <span key={s} className={`ag-meter-seg ${s}`} style={{ flexGrow: counts[s] }} /> : null))}
      </div>
      <ol className="ag-list">
        {rows.map((r, i) => (
          <li key={r.id}>
            <button className={`ag-row ${r.state}${r.depth ? ` ns-depth-${r.depth}` : ''}`} onClick={() => onOpen(r.id)} style={{ animationDelay: `${i * 40}ms`, ...(r.depth ? { marginLeft: (r.depth - 1) * 18 } : {}) }}>
              <RoleBadge role={r.role} state={r.state} />
              <span className="ag-main">
                <span className="ag-line">
                  <span className="ag-role">{roleName(r.role)}</span>
                  {helperOf?.get(r.id) && (
                    <span className="agent-bg mono" title={tr('Background · {id}', { id: helperOf.get(r.id)! })}>
                      {helperOf.get(r.id)}
                    </span>
                  )}
                  <StateChip state={r.state} />
                  {!!r.followUps && <span className="ns-fu-count">{tr('{n} follow-ups', { n: r.followUps })}</span>}
                </span>
                <span className="ag-desc" title={r.description}>
                  {r.description || tr('Sub-agent')}
                </span>
                <Facts r={r} now={now} />
              </span>
              <ChevronRight size={14} className="ag-chev" />
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** One child's own session, read-only: the brief it got, every step it took, its report. */
export function AgentTranscript({
  row,
  now,
  brief,
  items,
  loading,
  error,
  awaiting,
  renderItems,
  onBack,
  onRefresh,
  talk,
}: {
  row: AgentRow
  now: number
  brief?: string
  items?: ChatItem[]
  loading?: boolean
  error?: string
  /** the live child's calls waiting on the user, answerable here */
  awaiting: ToolItem[]
  renderItems(items: ChatItem[]): ReactNode
  onBack(): void
  onRefresh(): void
  /** NS-c: talk to it (steer / wake up / stop) — off for an external CLI's run */
  talk?: ChildTalkProps
}) {
  return (
    <div className="ag-detail">
      {talk && <ChildCrumbs row={row} onBack={onBack} onOpen={talk.onOpen} parents={agentChain(talk.rows ?? [], row.id).flatMap((id) => talk.rows?.find((r) => r.id === id) ?? [])} />}
      <div className="ag-detail-head">
        <button className="icon-btn sm ag-back" onClick={onBack} aria-label={tr('All sub-agents')} title={tr('All sub-agents')}>
          <ArrowLeft size={14} />
        </button>
        <RoleBadge role={row.role} state={row.state} size={34} />
        <div className="ag-detail-title">
          <div className="ag-line">
            <span className="ag-role">{tr('{role} agent', { role: roleName(row.role) })}</span>
            <StateChip state={row.state} />
          </div>
          <div className="ag-desc" title={row.description}>
            {row.description}
          </div>
        </div>
        <button className="icon-btn sm" onClick={onRefresh} title={tr('Reload transcript')} aria-label={tr('Reload transcript')}>
          {loading ? <Spinner /> : <RotateCw size={13} />}
        </button>
      </div>
      <div className="ag-stats">
        <Facts r={row} now={now} full />
      </div>
      {error && (
        <div className="ag-error" role="alert">
          <CircleAlert size={13} /> {error}
        </div>
      )}
      {brief !== undefined && (
        <div className="ag-brief">
          <div className="ag-label">{tr('Brief from the main agent')}</div>
          <Md text={localizeBrief(brief, roleName)} />
        </div>
      )}
      <div className="ag-transcript">
        {items === undefined && !error ? (
          <div className="panel-empty">
            <Spinner /> {tr('Loading transcript…')}
          </div>
        ) : items && items.length === 0 && !awaiting.length ? (
          <div className="panel-empty">{isActive(row) ? tr('Starting…') : tr('This sub-agent left no messages.')}</div>
        ) : (
          items && renderItems(items)
        )}
        {awaiting.length > 0 && (
          <div className="ag-waiting">
            <div className="ag-label warn">{tr('Waiting on you')}</div>
            {renderItems(awaiting)}
          </div>
        )}
        {row.state === 'running' && !awaiting.length && items && items.length > 0 && (
          <div className="working ag-working">
            <span className="dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <span className="shimmer">{tr('Working')}</span>
          </div>
        )}
      </div>
      {talk && <ChildComposer row={row} talk={talk} />}
    </div>
  )
}
