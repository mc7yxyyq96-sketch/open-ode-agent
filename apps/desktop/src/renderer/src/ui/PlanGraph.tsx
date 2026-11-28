import { type PlanGraph as Graph, type PlanGraphNode, type PlanNodeState, type WorkflowActionBody, type WorkflowState } from '@ode/client'
import { CircleAlert, CircleCheck, CircleSlash, Hand, Hourglass, Workflow, X } from 'lucide-react'
import { t } from '../i18n'
import { nodeTitle, PLAN_STATE, planSummaryText, waitsFor } from '../lib/plan'
import { RoleBadge } from './Agents'
import { Spinner } from './Tool'
import { WorkflowBoard } from './WorkflowBoard'

const NODE_H = 50
const GAP_Y = 30

export function PlanStateIcon({ state, size = 11 }: { state: PlanNodeState; size?: number }) {
  switch (state) {
    case 'running':
      return <Spinner />
    case 'awaiting':
      return <Hand size={size} />
    case 'waiting':
      return <Hourglass size={size} />
    case 'done':
      return <CircleCheck size={size} />
    case 'failed':
      return <CircleAlert size={size} />
    case 'rejected':
      return <X size={size} />
    default:
      return <CircleSlash size={size} />
  }
}

const edgeTone = (s: PlanNodeState) => (s === 'done' ? 'done' : s === 'running' || s === 'awaiting' ? 'live' : s === 'failed' || s === 'rejected' ? 'bad' : 'idle')

/**
 * The delegation plan as a top-down DAG: one row per dependency level, edges from each task to the
 * tasks that wait on it. Nodes are HTML (crisp text at any panel width); edges are an SVG drawn in
 * percent-of-width × px space so they stretch with the panel.
 */
export function PlanGraph({
  g,
  onOpen,
  workflow,
  onWorkflowAction,
}: {
  g: Graph
  onOpen?: (agentId: string) => void
  workflow?: WorkflowState | null
  onWorkflowAction?: (body: WorkflowActionBody) => Promise<void> | void
}) {
  const perLevel = new Map<number, number>()
  for (const n of g.nodes) perLevel.set(n.level, Math.max(perLevel.get(n.level) ?? 0, n.row + 1))
  const cx = (n: PlanGraphNode) => ((n.row + 0.5) / perLevel.get(n.level)!) * 100
  const top = (n: PlanGraphNode) => n.level * (NODE_H + GAP_Y)
  const H = g.columns * NODE_H + (g.columns - 1) * GAP_Y
  const byKey = new Map(g.nodes.map((n) => [n.key, n] as const))
  return (
    <>
      {workflow && workflow.tasks.length > 0 && <WorkflowBoard workflow={workflow} onOpen={onOpen} onAction={onWorkflowAction} />}
      <section className="plan-graph" aria-label={t('Delegation plan')}>
      <div className="plan-graph-head">
        <Workflow size={13} />
        <span className="plan-graph-title">{t('Plan')}</span>
        <span className="plan-graph-sum">{planSummaryText(g)}</span>
      </div>
      <div className="plan-canvas" style={{ height: H }}>
        <svg className="plan-edges" viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" aria-hidden>
          {g.edges.map((e) => {
            const a = byKey.get(e.from)!
            const b = byKey.get(e.to)!
            const y1 = top(a) + NODE_H
            const y2 = top(b)
            const my = (y1 + y2) / 2
            const tone = b.state === 'skipped' ? 'bad' : edgeTone(e.state)
            return <path key={`${e.from}>${e.to}`} className={`plan-edge ${tone} ${b.state === 'running' || b.state === 'awaiting' ? 'flow' : ''}`} d={`M ${cx(a)} ${y1} C ${cx(a)} ${my}, ${cx(b)} ${my}, ${cx(b)} ${y2}`} vectorEffect="non-scaling-stroke" />
          })}
        </svg>
        {g.nodes.map((n, i) => {
          const k = perLevel.get(n.level)!
          const clickable = !!(n.agentId && onOpen)
          return (
            <button
              key={n.key}
              type="button"
              className={`plan-node ${n.state} ${clickable ? "clickable" : ""} ${n.dependsOn.length ? "has-in" : ""}`}
              data-id={n.id}
              title={nodeTitle(n)}
              aria-label={`${n.hasId ? n.id : n.description}: ${PLAN_STATE[n.state]}`}
              aria-disabled={!clickable}
              onClick={() => clickable && onOpen!(n.agentId!)}
              style={{
                top: top(n),
                height: NODE_H,
                left: `calc(${(n.row / k) * 100}% + 3px)`,
                width: `calc(${100 / k}% - 6px)`,
                animationDelay: `${i * 45}ms`,
              }}
            >
              {k < 3 && <RoleBadge role={n.role} state={n.state === 'running' || n.state === 'awaiting' ? n.state : undefined} size={22} />}
              <span className="plan-node-main">
                <span className="plan-node-line">
                  <span className="plan-node-id mono">{n.hasId ? n.id : n.role}</span>
                  <span className={`plan-node-st ${n.state}`}>
                    <PlanStateIcon state={n.state} size={10} />
                    {k === 1 && PLAN_STATE[n.state]}
                  </span>
                </span>
                <span className="plan-node-desc">{n.waitingOn.length && n.state === 'waiting' ? waitsFor(n.waitingOn) : n.description}</span>
              </span>
            </button>
          )
        })}
      </div>
      </section>
    </>
  )
}
