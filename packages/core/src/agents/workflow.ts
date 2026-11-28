// Slice 4 (WF-a): Multi-stage gated workflow orchestration engine (Node-free for safe @ode/core/workflow subpath).
import type { ModelMessage } from 'ai'
import type { ChildMessageResult } from './child-talk'
import { checkPlan, cleanWriteScope, PlanRun, scopesOverlap, SKIPPED_PREFIX, type DepOutcome, type PlanNode, type PriorTask } from './plan'
import type { SessionStore } from '../session/store'

const TASK_TOOL = 'Task'

export { cleanWriteScope, scopesOverlap }

export const WORKFLOW_STATES = [
  'pending',
  'running',
  'awaiting_review',
  'approved',
  'done',
  'rework',
  'paused',
  'failed',
  'interrupted',
] as const

export type WorkflowTaskStatus = (typeof WORKFLOW_STATES)[number]

export interface WorkflowTask {
  id: string
  toolCallId: string
  agentId?: string
  stage: string
  description: string
  role: string
  model?: string
  dependsOn: string[]
  acceptance: string[]
  writeScope: string[]
  gate: boolean
  status: WorkflowTaskStatus
  waitingOn?: string[]
  summary?: string
  reworkEvidence?: string
  reworkCount?: number
  approvedAt?: string
  updatedAt: string
}

export interface WorkflowStage {
  name: string
  index: number
  status: WorkflowTaskStatus
  taskIds: string[]
  gate: boolean
  completedCount: number
  totalCount: number
}

export interface WorkflowState {
  goal?: string
  paused: boolean
  updatedAt: string
  stages: WorkflowStage[]
  tasks: WorkflowTask[]
}

export type WorkflowActionKind = 'approve' | 'rework' | 'pause' | 'resume'

export interface WorkflowActionBody {
  action: WorkflowActionKind
  taskId?: string
  stage?: string
  evidence?: string
}

export interface WorkflowResponse {
  workflow: WorkflowState | null
}

export interface WorkflowActionResponse {
  ok: true
  workflow: WorkflowState
  reworkedChildId?: string
  helperId?: string
}

export type WorkflowErrorCode = 'not-found' | 'invalid' | 'missing-evidence' | 'no-agent' | 'conflict'

export class WorkflowActionError extends Error {
  constructor(
    public readonly code: WorkflowErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkflowActionError'
  }
}

const liveRuns = new Map<string, PlanRun>()
const childWriteScopes = new Map<string, string[]>()

export function getLiveWorkflowRun(sessionId: string): PlanRun | undefined {
  return liveRuns.get(sessionId)
}

export function rememberChildWriteScope(childId: string, scopes: readonly string[]): void {
  const cleaned = cleanWriteScope(scopes)
  if (cleaned.length) childWriteScopes.set(childId, cleaned)
}

export function resolveChildWriteScope(store: SessionStore, parentId: string, childId: string): string[] {
  const mem = childWriteScopes.get(childId)
  if (mem?.length) return [...mem]
  const task = store.get(parentId)?.meta.workflow?.tasks.find((t) => t.agentId === childId)
  return task?.writeScope ? [...task.writeScope] : []
}

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : []

/** Detect concurrent tasks (no transitive dependency between them) with overlapping `writeScope` prefixes. */
export function detectWriteScopeOverlaps(
  tasks: ReadonlyArray<Pick<WorkflowTask, 'id' | 'writeScope' | 'dependsOn'>>,
): Array<{ a: string; b: string; prefix: string }> {
  const byId = new Map(tasks.map((t) => [t.id, t] as const))
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
    if (seen.has(from)) return false
    seen.add(from)
    const node = byId.get(from)
    if (!node) return false
    for (const d of node.dependsOn) {
      if (d === target || reaches(d, target, seen)) return true
    }
    return false
  }
  const overlaps: Array<{ a: string; b: string; prefix: string }> = []
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const ta = tasks[i]!
      const tb = tasks[j]!
      if (!ta.writeScope.length || !tb.writeScope.length) continue
      if (reaches(ta.id, tb.id) || reaches(tb.id, ta.id)) continue
      for (const pa of ta.writeScope) {
        const hit = tb.writeScope.find((pb) => pa === pb || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`))
        if (hit) {
          overlaps.push({ a: ta.id, b: tb.id, prefix: pa.length <= hit.length ? pa : hit })
          break
        }
      }
    }
  }
  return overlaps
}

export function deriveStageStatus(tasks: readonly WorkflowTask[], paused: boolean): WorkflowTaskStatus {
  if (!tasks.length) return paused ? 'paused' : 'pending'
  if (tasks.some((t) => t.status === 'rework')) return 'rework'
  if (tasks.some((t) => t.status === 'failed')) return 'failed'
  if (tasks.some((t) => t.status === 'running')) return 'running'
  if (tasks.some((t) => t.status === 'awaiting_review')) return 'awaiting_review'
  if (tasks.some((t) => t.status === 'interrupted')) return 'interrupted'
  const allFinished = tasks.every((t) => t.status === 'approved' || t.status === 'done')
  if (allFinished) return tasks.some((t) => t.status === 'approved') ? 'approved' : 'done'
  if (paused || tasks.some((t) => t.status === 'paused')) return 'paused'
  return 'pending'
}

export function rebuildWorkflowStages(tasks: readonly WorkflowTask[], paused: boolean): WorkflowStage[] {
  const order: string[] = []
  const byStage = new Map<string, WorkflowTask[]>()
  for (const t of tasks) {
    const stage = t.stage || 'Stage 1'
    const bucket = byStage.get(stage)
    if (bucket) bucket.push(t)
    else {
      order.push(stage)
      byStage.set(stage, [t])
    }
  }
  return order.map((name, index) => {
    const list = byStage.get(name)!
    const completedCount = list.filter((t) => t.status === 'approved' || t.status === 'done').length
    return {
      name,
      index,
      status: deriveStageStatus(list, paused),
      taskIds: list.map((t) => t.id),
      gate: list.some((t) => t.gate),
      completedCount,
      totalCount: list.length,
    }
  })
}

export function workflowProgress(wf: Pick<WorkflowState, 'tasks'>): { completed: number; total: number; percent: number } {
  const total = wf.tasks.length
  if (!total) return { completed: 0, total: 0, percent: 0 }
  const completed = wf.tasks.filter((t) => t.status === 'approved' || t.status === 'done').length
  return { completed, total, percent: Math.round((completed / total) * 100) }
}

export function buildReworkPrompt(
  task: Pick<WorkflowTask, 'id' | 'stage' | 'description' | 'acceptance' | 'writeScope'>,
  evidence: string,
): string {
  const lines = [
    `[Workflow Rework Request · ${task.stage} · #${task.id}]`,
    `Task: ${task.description}`,
    `Reviewer evidence & issues to address:\n${evidence.trim()}`,
  ]
  if (task.writeScope.length) lines.push(`Write scope: ${task.writeScope.join(', ')}`)
  if (task.acceptance.length) {
    lines.push('Original acceptance criteria (re-verify all items):', ...task.acceptance.map((a) => `- ${a}`))
  }
  lines.push('Fix the issues in your workspace, verify your work, and return a complete self-contained updated report with an "Acceptance" section.')
  return lines.join('\n\n')
}

export function hasWorkflowPlan(
  group: ReadonlyArray<{ toolCallId: string; input: unknown }>,
  nodes: readonly PlanNode[],
): boolean {
  return group.some((g, k) => {
    const inp = (g.input ?? {}) as Record<string, unknown>
    if (inp.run_in_background === true) return false
    return (
      nodes[k]?.id !== undefined ||
      (nodes[k]?.dependsOn.length ?? 0) > 0 ||
      Array.isArray(inp.acceptance) ||
      typeof inp.stage === 'string' ||
      inp.gate === true ||
      Array.isArray(inp.write_scope)
    )
  })
}

function updateStoredWorkflow(
  store: SessionStore,
  sessionId: string,
  mutate: (cur: WorkflowState) => WorkflowState,
): WorkflowState | undefined {
  const rec = store.get(sessionId)
  if (!rec?.meta.workflow) return undefined
  const next = mutate(rec.meta.workflow)
  store.updateMeta(sessionId, { workflow: next })
  return next
}

function withRebuiltStages(wf: WorkflowState, tasks: WorkflowTask[], paused = wf.paused): WorkflowState {
  const updatedAt = new Date().toISOString()
  return {
    ...wf,
    paused,
    updatedAt,
    tasks,
    stages: rebuildWorkflowStages(tasks, paused),
  }
}

export function startWorkflowBatch(
  sessionId: string,
  store: SessionStore,
  group: ReadonlyArray<{ toolCallId: string; input: unknown }>,
  baseNodes: readonly PlanNode[],
  prior: ReadonlyMap<string, PriorTask>,
  opts: { gateTimeoutMs?: number } = {},
): {
  nodes: PlanNode[]
  run: PlanRun
  finish: (done: ReadonlyArray<{ output: string; isError: boolean } | undefined>) => void
} {
  const enriched: PlanNode[] = baseNodes.map((n, k) => {
    const inp = (group[k]?.input ?? {}) as Record<string, unknown>
    const stage = typeof inp.stage === 'string' && inp.stage.trim() ? inp.stage.trim() : undefined
    const writeScope = cleanWriteScope(inp.write_scope)
    return {
      ...n,
      ...(stage ? { stage } : {}),
      ...(inp.gate === true ? { gate: true } : {}),
      ...(writeScope.length ? { writeScope } : {}),
    }
  })
  const checked = checkPlan(enriched, prior)
  const levels = checked.ok ? checked.levels : new Map<string, number>()
  const session = store.get(sessionId)
  const prev = session?.meta.workflow
  const paused = prev?.paused ?? false
  const now = new Date().toISOString()
  const goal = session?.meta.goal?.objective ?? prev?.goal ?? session?.meta.title

  const incomingTasks: WorkflowTask[] = group.flatMap((g, k) => {
    const inp = (g.input ?? {}) as Record<string, unknown>
    if (inp.run_in_background === true) return []
    const n = enriched[k]!
    const id = n.id ?? g.toolCallId
    const level = levels.get(n.key) ?? 0
    const stage = n.stage ?? `Stage ${level + 1}`
    return [{
      id,
      toolCallId: g.toolCallId,
      stage,
      description: typeof inp.description === 'string' && inp.description.trim() ? inp.description.trim() : id,
      role: typeof inp.subagent_type === 'string' ? inp.subagent_type : 'build',
      ...(typeof inp.model === 'string' && inp.model.trim() ? { model: inp.model.trim() } : {}),
      dependsOn: [...n.dependsOn],
      acceptance: strList(inp.acceptance),
      writeScope: n.writeScope ?? [],
      gate: Boolean(n.gate),
      status: (paused ? 'paused' : 'pending') as WorkflowTaskStatus,
      ...(n.dependsOn.length ? { waitingOn: [...n.dependsOn] } : {}),
      updatedAt: now,
    }]
  })

  const incomingIds = new Set(incomingTasks.map((t) => t.id))
  const mergedTasks = [...(prev?.tasks ?? []).filter((t) => !incomingIds.has(t.id)), ...incomingTasks]
  const initial: WorkflowState = {
    ...(goal ? { goal } : {}),
    paused,
    updatedAt: now,
    tasks: mergedTasks,
    stages: rebuildWorkflowStages(mergedTasks, paused),
  }
  if (session && mergedTasks.length) store.updateMeta(sessionId, { workflow: initial })

  const patchTask = (match: (t: WorkflowTask) => boolean, patch: (t: WorkflowTask) => WorkflowTask) => {
    updateStoredWorkflow(store, sessionId, (cur) => {
      const ts = cur.tasks.map((t) => (match(t) ? patch(t) : t))
      return withRebuiltStages(cur, ts)
    })
  }

  const run = new PlanRun(enriched, prior, {
    paused,
    gateTimeoutMs: opts.gateTimeoutMs,
    onGateHold: (taskId, out: DepOutcome) => {
      patchTask(
        (t) => t.id === taskId,
        (t) => ({ ...t, status: 'awaiting_review', summary: out.report, updatedAt: new Date().toISOString() }),
      )
    },
    onGateRelease: (taskId, out: DepOutcome, how) => {
      patchTask(
        (t) => t.id === taskId,
        (t) => ({
          ...t,
          status: how === 'rejected' ? 'failed' : 'approved',
          summary: out.report,
          ...(how !== 'rejected' ? { approvedAt: new Date().toISOString() } : {}),
          updatedAt: new Date().toISOString(),
        }),
      )
    },
    onTaskPaused: (key, taskId) => {
      patchTask(
        (t) => t.toolCallId === key || (taskId !== undefined && t.id === taskId),
        (t) => (t.status === 'pending' ? { ...t, status: 'paused', updatedAt: new Date().toISOString() } : t),
      )
    },
    onTaskResumed: (key, taskId) => {
      patchTask(
        (t) => t.toolCallId === key || (taskId !== undefined && t.id === taskId),
        (t) => (t.status === 'paused' ? { ...t, status: 'pending', updatedAt: new Date().toISOString() } : t),
      )
    },
  })

  liveRuns.set(sessionId, run)

  return {
    nodes: enriched,
    run,
    finish: (done) => {
      if (liveRuns.get(sessionId) === run) liveRuns.delete(sessionId)
      run.dispose()
      updateStoredWorkflow(store, sessionId, (cur) => {
        const ts = cur.tasks.map((t) => {
          const idx = group.findIndex((g) => g.toolCallId === t.toolCallId)
          if (idx < 0) return t
          const res = done[idx]
          if (!res) return t
          if (res.output.startsWith(SKIPPED_PREFIX) && (t.status === 'pending' || t.status === 'paused')) {
            return { ...t, status: 'failed' as const, summary: res.output, waitingOn: [], updatedAt: new Date().toISOString() }
          }
          if (res.isError && (t.status === 'pending' || t.status === 'paused')) {
            const st: WorkflowTaskStatus = /Interrupted/i.test(res.output) ? 'interrupted' : 'failed'
            return { ...t, status: st, summary: res.output, waitingOn: [], updatedAt: new Date().toISOString() }
          }
          return t
        })
        return withRebuiltStages(cur, ts)
      })
    },
  }
}

export function recordWorkflowTaskStart(
  store: SessionStore,
  sessionId: string,
  info: { toolCallId: string; agentId: string; model?: string },
): void {
  updateStoredWorkflow(store, sessionId, (cur) => {
    const now = new Date().toISOString()
    const ts = cur.tasks.map((t) =>
      t.toolCallId === info.toolCallId
        ? { ...t, agentId: info.agentId, ...(info.model ? { model: info.model } : {}), status: 'running' as const, waitingOn: [], updatedAt: now }
        : t,
    )
    return withRebuiltStages(cur, ts)
  })
}

export function recordWorkflowTaskFinish(
  store: SessionStore,
  sessionId: string,
  info: { toolCallId: string; agentId: string; status: 'done' | 'failed' | 'interrupted'; summary: string },
): void {
  liveRuns.get(sessionId)?.releaseScope(info.toolCallId)
  updateStoredWorkflow(store, sessionId, (cur) => {
    const now = new Date().toISOString()
    const ts = cur.tasks.map((t) => {
      if (t.toolCallId !== info.toolCallId) return t
      let status: WorkflowTaskStatus
      if (info.status === 'done') status = t.status === 'approved' ? 'approved' : t.gate ? 'awaiting_review' : 'done'
      else status = info.status
      return { ...t, agentId: info.agentId, status, summary: info.summary, waitingOn: [], updatedAt: now }
    })
    return withRebuiltStages(cur, ts)
  })
}

function lastAssistantText(messages: readonly ModelMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== 'assistant') continue
    if (typeof m.content === 'string' && m.content.trim()) return m.content.trim()
    if (Array.isArray(m.content)) {
      const txt = m.content
        .map((p: any) => (p.type === 'text' && typeof p.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n')
        .trim()
      if (txt) return txt
    }
  }
  return undefined
}

export function recordWorkflowReworkFinish(
  store: SessionStore,
  sessionId: string,
  childId: string,
  outcome: 'done' | 'failed' | 'interrupted',
): void {
  const child = store.get(childId)
  const freshReport = child ? lastAssistantText(child.messages) : undefined
  const run = liveRuns.get(sessionId)
  updateStoredWorkflow(store, sessionId, (cur) => {
    const now = new Date().toISOString()
    const ts = cur.tasks.map((t) => {
      if (t.agentId !== childId) return t
      const summary = freshReport ?? t.summary
      if (outcome === 'done' && summary) run?.updateGateReport(t.id, summary)
      const status: WorkflowTaskStatus = outcome === 'done' ? (t.gate ? 'awaiting_review' : 'done') : outcome
      return { ...t, status, ...(summary ? { summary } : {}), updatedAt: now }
    })
    return withRebuiltStages(cur, ts)
  })
}

function reconstructFromMessages(sessionId: string, store: SessionStore): WorkflowState | null {
  const rec = store.get(sessionId)
  if (!rec) return null
  const children = store.list().filter((m) => m.parentId === sessionId)
  const childByCall = new Map(children.filter((c) => c.parentToolCallId).map((c) => [c.parentToolCallId!, c] as const))
  const calls: Array<{ toolCallId: string; input: Record<string, unknown>; output?: string; isError?: boolean }> = []
  const byCall = new Map<string, (typeof calls)[number]>()

  for (const m of rec.messages) {
    if (!Array.isArray(m.content)) continue
    for (const p of m.content as any[]) {
      if (p.type === 'tool-call' && p.toolName === TASK_TOOL) {
        const inp = typeof p.input === 'string' ? (() => { try { return JSON.parse(p.input) } catch { return {} } })() : (p.input ?? {})
        const entry = { toolCallId: String(p.toolCallId), input: inp as Record<string, unknown> }
        calls.push(entry)
        byCall.set(entry.toolCallId, entry)
      } else if (p.type === 'tool-result' && byCall.has(String(p.toolCallId))) {
        const entry = byCall.get(String(p.toolCallId))!
        const val = String(p.output?.value ?? '')
        entry.output = val
        entry.isError = val.startsWith('Error:')
      }
    }
  }

  const planned = calls.filter((c) => {
    const i = c.input
    if (i.run_in_background === true) return false
    return typeof i.id === 'string' || Array.isArray(i.depends_on) || typeof i.stage === 'string' || i.gate === true || Array.isArray(i.write_scope)
  })
  if (!planned.length) return null

  const now = rec.meta.updatedAt ?? rec.meta.createdAt
  const tasks: WorkflowTask[] = planned.map((c, idx) => {
    const i = c.input
    const id = typeof i.id === 'string' && i.id.trim() ? i.id.trim() : c.toolCallId
    const child = childByCall.get(c.toolCallId)
    const gate = i.gate === true
    let status: WorkflowTaskStatus = 'pending'
    if (child?.agentRun) {
      status = child.agentRun.status === 'done' ? (gate ? 'awaiting_review' : 'done') : child.agentRun.status
    } else if (c.output !== undefined) {
      status = c.isError ? 'failed' : gate ? 'awaiting_review' : 'done'
    }
    return {
      id,
      toolCallId: c.toolCallId,
      ...(child ? { agentId: child.id, model: child.model } : {}),
      stage: typeof i.stage === 'string' && i.stage.trim() ? i.stage.trim() : `Stage ${idx + 1}`,
      description: typeof i.description === 'string' && i.description.trim() ? i.description.trim() : id,
      role: typeof i.subagent_type === 'string' ? i.subagent_type : child?.agentRole ?? 'general',
      dependsOn: strList(i.depends_on),
      acceptance: strList(i.acceptance),
      writeScope: cleanWriteScope(i.write_scope),
      gate,
      status,
      ...(c.output ? { summary: c.output } : {}),
      updatedAt: now,
    }
  })
  const goal = rec.meta.goal?.objective ?? rec.meta.title
  return {
    ...(goal ? { goal } : {}),
    paused: false,
    updatedAt: now,
    tasks,
    stages: rebuildWorkflowStages(tasks, false),
  }
}

/** Synthesize current `WorkflowState` from `meta.workflow`, child sub-agent sessions, and any live `PlanRun`. */
export function synthesizeWorkflowState(store: SessionStore, sessionId: string): WorkflowState | null {
  const rec = store.get(sessionId)
  if (!rec) return null
  const base = rec.meta.workflow ?? reconstructFromMessages(sessionId, store)
  if (!base) return null
  const children = store.list().filter((m) => m.parentId === sessionId)
  const childById = new Map(children.map((c) => [c.id, c] as const))
  const childByCall = new Map(children.filter((c) => c.parentToolCallId).map((c) => [c.parentToolCallId!, c] as const))
  const live = liveRuns.get(sessionId)
  const goal = rec.meta.goal?.objective ?? base.goal ?? rec.meta.title

  const tasks = base.tasks.map((t) => {
    const child = (t.agentId ? childById.get(t.agentId) : undefined) ?? childByCall.get(t.toolCallId)
    const pendingDeps = live ? live.pending(t.toolCallId) : t.waitingOn
    let status = t.status
    if (!live && status === 'running' && child?.agentRun) {
      status = child.agentRun.status === 'done' ? (t.gate ? 'awaiting_review' : 'done') : child.agentRun.status
    }
    return {
      ...t,
      ...(child ? { agentId: child.id, model: t.model ?? child.model } : {}),
      status,
      ...(pendingDeps?.length ? { waitingOn: pendingDeps } : { waitingOn: [] }),
    }
  })

  return {
    ...base,
    ...(goal ? { goal } : {}),
    tasks,
    stages: rebuildWorkflowStages(tasks, base.paused),
  }
}

export interface WorkflowChildMessenger {
  message(childId: string, text: string): ChildMessageResult
}

export function applyWorkflowAction(opts: {
  store: SessionStore
  sessionId: string
  childAgents?: WorkflowChildMessenger
  body: WorkflowActionBody
}): WorkflowActionResponse {
  const { store, sessionId, childAgents, body } = opts
  const rec = store.get(sessionId)
  if (!rec) throw new WorkflowActionError('not-found', 'Session not found.')
  const current = synthesizeWorkflowState(store, sessionId)
  if (!current) throw new WorkflowActionError('not-found', 'No workflow found for this session.')

  const live = liveRuns.get(sessionId)
  const now = new Date().toISOString()

  if (body.action === 'pause') {
    live?.pause()
    const tasks = current.tasks.map((t) => (t.status === 'pending' ? { ...t, status: 'paused' as const, updatedAt: now } : t))
    const next = withRebuiltStages(current, tasks, true)
    store.updateMeta(sessionId, { workflow: next })
    return { ok: true, workflow: next }
  }

  if (body.action === 'resume') {
    live?.resume()
    const tasks = current.tasks.map((t) => (t.status === 'paused' ? { ...t, status: 'pending' as const, updatedAt: now } : t))
    const next = withRebuiltStages(current, tasks, false)
    store.updateMeta(sessionId, { workflow: next })
    return { ok: true, workflow: next }
  }

  if (body.action === 'approve') {
    const matchTask = (t: WorkflowTask): boolean => {
      if (body.taskId) return t.id === body.taskId || t.toolCallId === body.taskId
      if (body.stage) return t.stage === body.stage && (t.status === 'awaiting_review' || t.status === 'done' || t.status === 'rework')
      return t.status === 'awaiting_review'
    }
    const targets = current.tasks.filter(matchTask)
    if (!targets.length) throw new WorkflowActionError('not-found', 'No matching task or stage to approve.')
    const targetIds = new Set(targets.map((t) => t.id))
    for (const t of targets) live?.approveGate(t.id, t.summary)
    const tasks = current.tasks.map((t) =>
      targetIds.has(t.id)
        ? { ...t, status: 'approved' as const, approvedAt: now, reworkEvidence: undefined, updatedAt: now }
        : t,
    )
    const next = withRebuiltStages(current, tasks)
    store.updateMeta(sessionId, { workflow: next })
    return { ok: true, workflow: next }
  }

  if (body.action === 'rework') {
    if (current.paused) {
      throw new WorkflowActionError('conflict', 'Resume the paused workflow before requesting rework.')
    }
    const evidence = typeof body.evidence === 'string' ? body.evidence.trim() : ''
    if (!evidence) throw new WorkflowActionError('missing-evidence', 'Evidence is required to request rework.')
    const target = body.taskId
      ? current.tasks.find((t) => t.id === body.taskId || t.toolCallId === body.taskId)
      : body.stage
        ? current.tasks.find((t) => t.stage === body.stage && t.agentId) ?? current.tasks.find((t) => t.stage === body.stage)
        : current.tasks.find((t) => t.status === 'awaiting_review')
    if (!target) throw new WorkflowActionError('not-found', 'Workflow task not found for rework.')
    if (target.status === 'approved' || target.status === 'pending' || target.status === 'paused') {
      throw new WorkflowActionError('conflict', `Cannot request rework for task "${target.id}" while its status is "${target.status}".`)
    }
    if (!target.agentId) throw new WorkflowActionError('no-agent', `Task "${target.id}" has no sub-agent session to wake up yet.`)
    if (!childAgents) throw new WorkflowActionError('no-agent', 'Sub-agent session runner is unavailable.')

    // Call childAgents.message BEFORE persisting 'rework' so a ChildTalkError never wedges the task in 'rework'
    const msgRes = childAgents.message(target.agentId, buildReworkPrompt(target, evidence))
    const tasks = current.tasks.map((t) =>
      t.id === target.id
        ? {
            ...t,
            gate: true,
            status: 'rework' as const,
            reworkEvidence: evidence,
            reworkCount: (t.reworkCount ?? 0) + 1,
            updatedAt: now,
          }
        : t,
    )
    const next = withRebuiltStages(current, tasks)
    store.updateMeta(sessionId, { workflow: next })
    return {
      ok: true,
      workflow: next,
      reworkedChildId: target.agentId,
      ...('helper' in msgRes && msgRes.helper ? { helperId: msgRes.helper } : {}),
    }
  }

  throw new WorkflowActionError('invalid', `Unsupported workflow action "${String((body as any).action)}".`)
}
