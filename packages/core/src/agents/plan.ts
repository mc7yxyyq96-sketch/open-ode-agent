/**
 * Delegation plans: Task calls may carry an `id`, the ids they `depends_on` and `acceptance`
 * criteria (plus `stage`, `gate`, and `write_scope`). A batch of Task calls is checked as a
 * DAG before anything starts (duplicate ids, unknown deps and cycles are rejected as a whole), then
 * each task is admitted only once every task it depends on has settled (and passed any review gate),
 * workflow pause is cleared, and overlapping `write_scope` locks are free; when one fails,
 * everything downstream is skipped.
 */

export interface PlanNode {
  /** the Task tool call id (always unique) */
  key: string
  /** plan id other tasks refer to (optional; a node without one can still depend on others) */
  id?: string
  dependsOn: string[]
  /** optional stage name, review gate, and normalized relative write-scope prefixes */
  stage?: string
  gate?: boolean
  writeScope?: string[]
}

/** a task from an earlier batch (or turn) of this session */
export interface PriorTask {
  status: 'done' | 'failed'
  report: string
  role?: string
  description?: string
}

export type PlanCheck = { ok: true; levels: Map<string, number> } | { ok: false; error: string }

export const PLAN_ID_RE = /^[A-Za-z0-9][\w.-]{0,39}$/

/** Normalize relative path prefixes for `write_scope` (drops empty, absolute, or `..` traversal paths). */
export function cleanWriteScope(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const norm = entry.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
    if (!norm || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) continue
    const parts = norm.split('/')
    if (parts.some((p) => !p || p === '.' || p === '..')) continue
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  return out
}

/** True when any relative path prefix in `a` equals or encloses / is enclosed by any prefix in `b`. */
export function scopesOverlap(a: readonly string[], b: readonly string[]): boolean {
  if (!a.length || !b.length) return false
  for (const pa of a) {
    for (const pb of b) {
      if (pa === pb || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`)) return true
    }
  }
  return false
}

/**
 * Validate one batch. Deps may point at tasks in the batch or at tasks that finished earlier in the
 * session (`prior`); a dep on an earlier task that failed is rejected too. Returns each node's
 * level (0 = no deps inside the batch) for display and admission order.
 */
export function checkPlan(nodes: PlanNode[], prior: ReadonlyMap<string, PriorTask> = new Map()): PlanCheck {
  const byId = new Map<string, PlanNode>()
  for (const n of nodes) {
    if (n.id === undefined) continue
    if (!PLAN_ID_RE.test(n.id)) return { ok: false, error: `Invalid task id "${n.id}": use 1-40 letters, digits, "_", "-" or ".".` }
    if (byId.has(n.id)) return { ok: false, error: `Duplicate task id "${n.id}" in this plan; every id must be unique.` }
    byId.set(n.id, n)
  }
  for (const n of nodes) {
    const seen = new Set<string>()
    for (const d of n.dependsOn) {
      if (seen.has(d)) return { ok: false, error: `Task "${n.id ?? n.key}" lists "${d}" twice in depends_on.` }
      seen.add(d)
      if (d === n.id) return { ok: false, error: `Dependency cycle: ${d} → ${d}.` }
      if (byId.has(d)) continue
      const p = prior.get(d)
      if (!p) {
        const known = [...byId.keys(), ...[...prior].filter(([, t]) => t.status === 'done').map(([k]) => k)]
        return {
          ok: false,
          error: `Task "${n.id ?? n.key}" depends on unknown task "${d}". ${known.length ? `Known ids: ${known.join(', ')}.` : 'No task has an id yet.'} Put every task of the plan in the same message, or depend on one that already finished.`,
        }
      }
      if (p.status !== 'done') return { ok: false, error: `Task "${n.id ?? n.key}" depends on "${d}", which failed earlier. Re-run "${d}" first (or drop the dependency).` }
    }
  }
  const cycle = findCycle(nodes, byId)
  if (cycle) return { ok: false, error: `Dependency cycle: ${cycle.join(' → ')}. A plan must be acyclic.` }
  const levels = new Map<string, number>()
  const level = (n: PlanNode): number => {
    const k = levels.get(n.key)
    if (k !== undefined) return k
    const inBatch = n.dependsOn.map((d) => byId.get(d)).filter((x): x is PlanNode => !!x)
    const v = inBatch.length ? 1 + Math.max(...inBatch.map(level)) : 0
    levels.set(n.key, v)
    return v
  }
  nodes.forEach(level)
  return { ok: true, levels }
}

/** a cycle as a path of ids that starts and ends at the same id, or undefined */
export function findCycle(nodes: PlanNode[], byId: ReadonlyMap<string, PlanNode> = new Map(nodes.filter((n) => n.id).map((n) => [n.id!, n]))): string[] | undefined {
  const color = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (n: PlanNode): string[] | undefined => {
    const name = n.id ?? n.key
    color.set(n.key, 1)
    stack.push(name)
    for (const d of n.dependsOn) {
      const m = byId.get(d)
      if (!m) continue
      const c = color.get(m.key)
      if (c === 1) return [...stack.slice(stack.indexOf(d)), d]
      if (!c) {
        const found = visit(m)
        if (found) return found
      }
    }
    stack.pop()
    color.set(n.key, 2)
    return undefined
  }
  for (const n of nodes) {
    if (color.get(n.key)) continue
    const found = visit(n)
    if (found) return found
  }
  return undefined
}

export type DepOutcome = { id: string; status: 'done' | 'failed' | 'skipped' | 'interrupted'; report: string; role?: string; description?: string }

export interface PlanRunOptions {
  /** Start in paused state (holds admission until `resume()`) */
  paused?: boolean
  /** Optional max ms a `gate: true` task holds before auto-releasing (unset = wait for manual approval or abort) */
  gateTimeoutMs?: number
  /** Pre-approved task ids that pass straight through their gate */
  approvedIds?: Iterable<string>
  onGateHold?: (id: string, outcome: DepOutcome) => void
  onGateRelease?: (id: string, outcome: DepOutcome, how: 'approved' | 'rejected' | 'timeout') => void
  onTaskPaused?: (key: string, id?: string) => void
  onTaskResumed?: (key: string, id?: string) => void
}

function waitAbortable(register: (wake: () => void) => () => void, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    let settled = false
    let unreg = () => {}
    const onAbort = () => {
      if (settled) return
      settled = true
      unreg()
      resolve(false)
    }
    unreg = register(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Admission for one validated batch: `admit(key)` resolves when every dependency of that node has
 * settled (and passed any `gate: true` review), workflow pause is cleared, and overlapping
 * `writeScope` locks are free — or when `signal` aborts. `settle(id, …)` is called when a task ends.
 */
export class PlanRun {
  private outcomes = new Map<string, DepOutcome>()
  private waiters = new Map<string, Array<(o: DepOutcome) => void>>()
  private byId = new Map<string, PlanNode>()
  private gates = new Map<string, { outcome: DepOutcome; timer?: ReturnType<typeof setTimeout> }>()
  private approved: Set<string>
  private _paused: boolean
  private pauseWaiters: Array<() => void> = []
  private activeScopes = new Map<string, string[]>()
  private readonly lifetime = new AbortController()
  private scopeWaiters: Array<() => void> = []

  constructor(
    private nodes: PlanNode[],
    prior: ReadonlyMap<string, PriorTask> = new Map(),
    private opts: PlanRunOptions = {},
  ) {
    this._paused = Boolean(opts.paused)
    this.approved = new Set(opts.approvedIds ?? [])
    for (const n of nodes) if (n.id) this.byId.set(n.id, n)
    const inBatch = new Set(nodes.map((n) => n.id).filter(Boolean))
    for (const [id, p] of prior) if (!inBatch.has(id)) this.outcomes.set(id, { id, ...p })
  }

  get isPaused(): boolean {
    return this._paused
  }

  /** Task ids currently parked at a `gate: true` review checkpoint */
  gatedIds(): string[] {
    return [...this.gates.keys()]
  }

  pause(): void {
    this._paused = true
  }

  resume(): void {
    if (!this._paused) return
    this._paused = false
    for (const w of this.pauseWaiters.splice(0)) w()
  }

  /** ids this node still waits on right now (including tasks held at a review gate) */
  pending(key: string): string[] {
    const n = this.nodes.find((x) => x.key === key)
    return n ? n.dependsOn.filter((d) => !this.outcomes.has(d)) : []
  }

  private wait(id: string): Promise<DepOutcome> {
    const o = this.outcomes.get(id)
    if (o) return Promise.resolve(o)
    return new Promise((resolve) => this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]))
  }

  private finalizeOutcome(out: DepOutcome): void {
    if (this.outcomes.has(out.id)) return
    this.outcomes.set(out.id, out)
    for (const w of this.waiters.get(out.id) ?? []) w(out)
    this.waiters.delete(out.id)
  }

  private hasScopeConflict(key: string, scopes: readonly string[]): boolean {
    for (const [otherKey, otherScopes] of this.activeScopes) {
      if (otherKey !== key && scopesOverlap(scopes, otherScopes)) return true
    }
    return false
  }

  releaseScope(key: string): void {
    if (!this.activeScopes.delete(key)) return
    for (const w of this.scopeWaiters.splice(0)) w()
  }

  async admit(key: string, signal?: AbortSignal): Promise<{ aborted: true } | { aborted: false; deps: DepOutcome[] }> {
    const n = this.nodes.find((x) => x.key === key)
    signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    if (signal.aborted) return { aborted: true }
    let deps: DepOutcome[] = []
    if (n && n.dependsOn.length) {
      let onAbort: () => void = () => {}
      const aborted = new Promise<'aborted'>((resolve) => {
        onAbort = () => resolve('aborted')
        signal?.addEventListener('abort', onAbort, { once: true })
      })
      try {
        const r = await Promise.race([Promise.all(n.dependsOn.map((d) => this.wait(d))), aborted])
        if (r === 'aborted') return { aborted: true }
        deps = r
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
      if (deps.some((d) => d.status !== 'done')) return { aborted: false, deps }
    }
    const scopes = cleanWriteScope(n?.writeScope)
    // A workflow can pause while a writer is waiting for a scope, or another
    // writer can claim the same scope while this one is paused. Recheck both.
    while (!signal.aborted) {
      const paused = this._paused
      if (!paused && (!scopes.length || !this.hasScopeConflict(key, scopes))) break
      if (paused) this.opts.onTaskPaused?.(key, n?.id)
      const queue = paused ? this.pauseWaiters : this.scopeWaiters
      const ok = await waitAbortable((wake) => {
        queue.push(wake)
        return () => {
          const index = queue.indexOf(wake)
          if (index >= 0) queue.splice(index, 1)
        }
      }, signal)
      if (!ok) return { aborted: true }
      if (paused) this.opts.onTaskResumed?.(key, n?.id)
    }
    if (signal.aborted) return { aborted: true }
    if (scopes.length) this.activeScopes.set(key, scopes)
    return { aborted: false, deps }
  }

  settle(id: string | undefined, o: Omit<DepOutcome, 'id'>, key?: string): void {
    const node = key ? this.nodes.find((x) => x.key === key) : id ? this.byId.get(id) : undefined
    if (node) this.releaseScope(node.key)
    if (this.lifetime.signal.aborted || !id || this.outcomes.has(id) || this.gates.has(id)) return
    const out: DepOutcome = { id, ...o }
    const hasDownstream = this.nodes.some((x) => x.dependsOn.includes(id))
    if (node?.gate && o.status === 'done' && !this.approved.has(id) && hasDownstream) {
      const ms = this.opts.gateTimeoutMs
      const timer =
        typeof ms === 'number' && ms > 0
          ? setTimeout(() => {
              this.approveGate(id, undefined, 'timeout')
            }, ms)
          : undefined
      timer?.unref?.()
      this.gates.set(id, { outcome: out, timer })
      this.opts.onGateHold?.(id, out)
      return
    }
    this.finalizeOutcome(out)
  }

  /** Approve a gated task (or pre-approve before it finishes), unlocking downstream dependents immediately. */
  approveGate(id: string, overrideReport?: string, how: 'approved' | 'timeout' = 'approved'): boolean {
    this.approved.add(id)
    const g = this.gates.get(id)
    if (!g) return false
    if (g.timer) clearTimeout(g.timer)
    this.gates.delete(id)
    const out: DepOutcome = overrideReport !== undefined ? { ...g.outcome, report: overrideReport } : g.outcome
    this.opts.onGateRelease?.(id, out, how)
    this.finalizeOutcome(out)
    return true
  }

  /** Update the pending report of a gated task after rework while keeping the gate held for final approval. */
  updateGateReport(id: string, report: string): boolean {
    const g = this.gates.get(id)
    if (!g) return false
    this.gates.set(id, { ...g, outcome: { ...g.outcome, report } })
    return true
  }

  /** Fail or cancel a held gate so downstream dependents settle cleanly instead of hanging. */
  rejectGate(id: string, reason: string, status: 'failed' | 'skipped' | 'interrupted' = 'failed'): boolean {
    const g = this.gates.get(id)
    if (!g) return false
    if (g.timer) clearTimeout(g.timer)
    this.gates.delete(id)
    const out: DepOutcome = { ...g.outcome, status, report: reason }
    this.opts.onGateRelease?.(id, out, 'rejected')
    this.finalizeOutcome(out)
    return true
  }

  dispose(): void {
    this.lifetime.abort()
    this.waiters.clear()
    for (const [, g] of this.gates) if (g.timer) clearTimeout(g.timer)
    this.gates.clear()
    this.activeScopes.clear()
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(${s.length - n} more characters in that task's report)` : s)

/** The child's brief: the model's prompt, then the reports it depends on, then acceptance criteria & write scope. */
export function planBrief(prompt: string, deps: DepOutcome[], acceptance: string[] = [], writeScope: string[] = []): string {
  let out = prompt
  if (deps.length) {
    out += '\n\n## Results of the tasks this one depends on\n'
    for (const d of deps) out += `\n### ${d.id}${d.role ? ` (${d.role}${d.description ? ` · ${d.description}` : ''})` : ''}\n${clip(d.report.trim(), 6000)}\n`
  }
  const scopes = cleanWriteScope(writeScope)
  if (scopes.length) {
    out += `\n\n## Write scope\nStay within these relative path prefixes when creating or editing files:\n${scopes.map((p) => `- ${p}`).join('\n')}`
  }
  if (acceptance.length) {
    out += `\n\n## Acceptance criteria\n${acceptance.map((a) => `- ${a}`).join('\n')}\n\nEnd your report with an "Acceptance" section. For each criterion, write one line exactly as "- <original criterion>: met" or "- <original criterion>: not met". Put supporting evidence on a separate line.`
  }
  return out
}

/** marker at the start of a skipped task's result (clients key off it) */
export const SKIPPED_PREFIX = 'Skipped:'
