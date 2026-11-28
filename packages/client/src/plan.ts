import { TASK_TOOL, type ChatItem, type ToolItem } from './state'

export type PlanNodeState = 'waiting' | 'running' | 'awaiting' | 'done' | 'failed' | 'skipped' | 'interrupted' | 'rejected'

export type PlanGraphNode = {
  /** Task tool call id */
  key: string
  /** plan id (falls back to the call id for tasks without one) */
  id: string
  hasId: boolean
  role: string
  description: string
  dependsOn: string[]
  acceptance: string[]
  state: PlanNodeState
  /** deps it still waits on (live) */
  waitingOn: string[]
  /** child session, once started */
  agentId?: string
  /** column (0 = no deps) and row within the column */
  level: number
  row: number
}

export type PlanGraph = { nodes: PlanGraphNode[]; edges: Array<{ from: string; to: string; state: PlanNodeState }>; columns: number; rows: number }

const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [])

/** What a Task card is doing, plan-wise (works for unplanned tasks too). */
export function taskState(t: ToolItem): PlanNodeState {
  const out = t.output ?? ''
  if (/^Plan rejected/.test(out)) return 'rejected'
  if (/^Skipped:/.test(out)) return 'skipped'
  const a = t.agent
  if (a) {
    if (a.items.some((c) => c.status === 'awaiting')) return 'awaiting'
    if (a.status === 'running') return t.status === 'running' ? 'running' : 'interrupted'
    return a.status
  }
  if (t.status === 'running') return t.waitingOn?.length || strs(t.input?.depends_on).length ? 'waiting' : 'running'
  if (t.status === 'denied') return 'interrupted'
  return t.status === 'error' ? 'failed' : 'done'
}

/**
 * The delegation plan of a transcript as a layered DAG: every Task call that has a plan `id` or
 * `depends_on`. A dep resolves to the latest task with that id before it (a re-run replaces the
 * earlier one). Undefined when the transcript has no dependencies to draw.
 */
export function planGraph(items: ChatItem[]): PlanGraph | undefined {
  const tasks = items.filter((it): it is ToolItem => it.kind === 'tool' && it.name === TASK_TOOL)
  const planned = tasks.filter((t) => typeof t.input?.id === 'string' || strs(t.input?.depends_on).length)
  if (!planned.some((t) => strs(t.input?.depends_on).length)) return undefined
  const latest = new Map<string, PlanGraphNode>()
  const nodes: PlanGraphNode[] = []
  const edges: PlanGraph['edges'] = []
  for (const t of planned) {
    const pid = typeof t.input?.id === 'string' && t.input.id.trim() ? t.input.id.trim() : undefined
    const deps = strs(t.input?.depends_on)
    const parents = deps.map((d) => latest.get(d)).filter((x): x is PlanGraphNode => !!x)
    const n: PlanGraphNode = {
      key: t.id,
      id: pid ?? t.id,
      hasId: !!pid,
      role: t.agent?.role || String(t.input?.subagent_type ?? 'sub'),
      description: t.agent?.description || String(t.input?.description ?? ''),
      dependsOn: deps,
      acceptance: strs(t.input?.acceptance),
      state: taskState(t),
      waitingOn: t.waitingOn ?? [],
      ...(t.agent?.id ? { agentId: t.agent.id } : {}),
      level: parents.length ? 1 + Math.max(...parents.map((p) => p.level)) : 0,
      row: 0,
    }
    for (const p of parents) edges.push({ from: p.key, to: n.key, state: p.state })
    nodes.push(n)
    if (pid) latest.set(pid, n)
  }
  const perCol = new Map<number, number>()
  for (const n of nodes) {
    n.row = perCol.get(n.level) ?? 0
    perCol.set(n.level, n.row + 1)
  }
  return { nodes, edges, columns: Math.max(...nodes.map((n) => n.level)) + 1, rows: Math.max(...perCol.values()) }
}

export const PLAN_STATE_LABEL: Record<PlanNodeState, string> = {
  waiting: 'Waiting',
  running: 'Running',
  awaiting: 'Needs approval',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  interrupted: 'Stopped',
  rejected: 'Rejected',
}

/** "2 of 5 done · 1 running · 2 waiting" */
export function planSummary(g: PlanGraph): string {
  const c = (s: PlanNodeState) => g.nodes.filter((n) => n.state === s).length
  const parts = [`${c('done')} of ${g.nodes.length} done`]
  for (const s of ['running', 'awaiting', 'waiting', 'failed', 'skipped', 'interrupted', 'rejected'] as const) {
    const k = c(s)
    if (k) parts.push(`${k} ${PLAN_STATE_LABEL[s].toLowerCase()}`)
  }
  return parts.join(' · ')
}
