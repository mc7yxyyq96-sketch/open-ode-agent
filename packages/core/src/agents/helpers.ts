import { z } from 'zod'
import type { AgentEvent, AgentRef, ApprovalDecision, RuleScope } from '../events'
import type { PermissionMode } from '../permission/engine'
import type { SandboxPolicy } from '../sandbox'
import { defineTool, truncate, type AgentTool } from '../tools/types'
import { redactDisplay } from '../secrets/redact-display'

/**
 * background helpers. A `Task` call with `run_in_background` starts its sub-agent here instead of waiting
 * for it: the helper runs in its own child session with its own stop switch, outlives the turn that started it, and
 * its report goes back to the main agent once (on the next tool result of a running turn, or with the next user
 * message). The main agent checks, steers and stops helpers with HelperStatus / SteerHelper / StopHelper.
 */

export type HelperState = 'running' | 'done' | 'failed' | 'stopped'

/** A snapshot of one helper (safe to send to clients). */
export interface HelperInfo {
  /** short id the model and the user use ("h-1") */
  id: string
  /** the child session id */
  agentId: string
  /** the Task call that started it */
  toolCallId: string
  role: string
  description: string
  model: string
  status: HelperState
  startedAt: string
  endedAt?: string
  steps: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  /** what it is doing now ("Grep", "writing the report", "waiting for a writer slot" / "waiting for a sub-agent slot", "waiting for approval") */
  activity?: string
  /** steering messages sent to it */
  steers: number
  /** the final report (set once it ended) */
  report?: string
  /** why it failed (model error) */
  error?: string
  /**
   * Open Ode Agent closed while the helper still ran. `quit`: the app (or server/CLI) was closed and stopped it;
   * `crash`: found still marked running when the chat was opened again (the app ended without a chance to stop it)
   */
  interrupted?: 'quit' | 'crash'
  /** brought back from the saved list when the chat was opened again (an earlier run of Open Ode Agent) */
  restored?: boolean
  /** ended, and the main agent has not been given its report yet (set by `list` / `get` only) */
  unread?: boolean
  /** woken up by your message to a sub-agent that had ended (the message, redacted, ≤ 300 chars) */
  followUp?: string
}

/** one saved helper (what `BackgroundHelpers.snapshot` writes and `restore` reads) */
export interface HelperRecord {
  info: HelperInfo
  /** the model has been given its report */
  noticed: boolean
  /** the last text it wrote (the partial report of a helper that was cut off) */
  lastText?: string
}

/** a session's helpers as saved to disk */
export interface HelperSnapshot {
  version: 1
  savedAt: string
  /** the last helper number handed out (ids continue after a restart instead of starting at h-1 again) */
  next: number
  helpers: HelperRecord[]
}

/** at most this many helpers are kept per chat (all running ones plus the latest ended) */
export const MAX_SAVED_HELPERS = 50
const SAVED_TEXT_CHARS = 20_000

/** `read`: the main agent was given the helper's report */
export type HelperChange = { kind: 'start' | 'update' | 'end' | 'read'; helper: HelperInfo }

/** The part of a child session the registry drives (a `Session` fits). */
export interface HelperSession {
  send(text: string, opts?: { signal?: AbortSignal }): AsyncGenerator<AgentEvent>
  respond(requestId: string, decision: ApprovalDecision, message?: string, opts?: { scope?: RuleScope; edit?: { body: string } }): void
  pendingRequests(): string[]
  steer(text: string, id?: string): string
  readonly acceptsSteer: boolean
  setMode(mode: PermissionMode): void
  setSandbox(policy: SandboxPolicy): void
}

export interface HelperStart {
  agentId: string
  toolCallId: string
  role: string
  description: string
  model: string
  prompt: string
  /** Fail if the last step of this run has no report, including on a follow-up. */
  requireReport?: boolean
  /** builds the child session; called once the helper may start */
  session: () => HelperSession
  /** runs before the child starts (e.g. wait for a writer slot); resolve false to give up */
  before?: (signal: AbortSignal) => Promise<boolean>
  /** the activity shown while `before` waits (default "waiting for a writer slot") */
  waiting?: string
  /** always runs once when the helper ended (release slots, annotate the stored session) */
  after?: (h: HelperInfo) => void
  /** your follow-up message to an ended sub-agent (this run continues its session) */
  followUp?: string
}

export const HELPER_STATUS_TOOL = 'HelperStatus'
export const STEER_HELPER_TOOL = 'SteerHelper'
export const STOP_HELPER_TOOL = 'StopHelper'
export const HELPER_TOOLS = [HELPER_STATUS_TOOL, STEER_HELPER_TOOL, STOP_HELPER_TOOL]
export const DEFAULT_MAX_HELPERS = 4
/** characters of a report that go back to the model in a "helper finished" note */
export const HELPER_NOTE_CHARS = 8000

interface Entry {
  info: HelperInfo
  controller: AbortController
  child?: HelperSession
  done: Promise<void>
  /** the model has been given the report */
  noticed: boolean
  lastText: string
  /** why stopAll stopped it (set before the abort) */
  interrupt?: 'quit'
}

/** the final text the parent gets for a finished sub-agent run (shared with the foreground Task) */
/** a helper as clients see it: `unread` while an ended helper's report has not reached the main agent */
function shown(e: Entry): HelperInfo {
  return e.info.status !== 'running' && !e.noticed ? { ...e.info, unread: true } : { ...e.info }
}

export function subagentSummary(status: 'done' | 'failed' | 'interrupted', reason: string, report: string, error?: string): string {
  if (status === 'interrupted') return report || 'Interrupted by the user.'
  if (report) {
    if (reason === 'max_steps') return `${report}\n\n(The sub-agent hit its step limit; this report may be incomplete.)`
    if (reason === 'loop') return `${report}\n\n(The sub-agent was stopped for repeating the same tool call; this report may be incomplete.)`
    return report
  }
  return error ? `The sub-agent failed: ${error}` : 'The sub-agent finished without a report.'
}

export class BackgroundHelpers {
  private entries = new Map<string, Entry>()
  private changeListeners = new Set<(c: HelperChange) => void>()
  private saveListeners = new Set<() => void>()
  private eventListeners = new Set<(e: AgentEvent, h: HelperInfo) => void>()
  private n = 0
  private mode?: PermissionMode
  private sandbox?: SandboxPolicy
  #maxRunning: number

  constructor(o: { maxRunning?: number } = {}) {
    this.#maxRunning = Math.max(1, o.maxRunning ?? DEFAULT_MAX_HELPERS)
  }

  get maxRunning(): number {
    return this.#maxRunning
  }

  /** change how many helpers may run at once (applies to the next start; running ones stay) */
  setMaxRunning(n: number): void {
    this.#maxRunning = Math.max(1, Math.floor(n))
  }

  /** helpers started, changed (tool call, steer, activity) or ended; returns an unsubscribe function */
  onChange(fn: (c: HelperChange) => void): () => void {
    this.changeListeners.add(fn)
    return () => this.changeListeners.delete(fn)
  }

  /**
   * the helpers' own events (tool calls and results, approvals, usage, subagent.done), each with `agent` set
   * (`agent.helper` = the helper id). Clients show approvals from here; usage should be counted from here.
   */
  onEvent(fn: (e: AgentEvent, h: HelperInfo) => void): () => void {
    this.eventListeners.add(fn)
    return () => this.eventListeners.delete(fn)
  }

  /**
   * something worth saving changed (a helper started, changed or ended, or its report was given to the model);
   * returns an unsubscribe function. Callers save `snapshot()` (debounced as they like).
   */
  onSave(fn: () => void): () => void {
    this.saveListeners.add(fn)
    return () => this.saveListeners.delete(fn)
  }

  private dirty() {
    for (const l of this.saveListeners) {
      try {
        l()
      } catch {
        /* saving must not break the helper */
      }
    }
  }

  private change(kind: HelperChange['kind'], e: Entry) {
    this.dirty()
    const helper = { ...e.info }
    for (const l of this.changeListeners) {
      try {
        l({ kind, helper })
      } catch {
        /* a listener must not break the helper */
      }
    }
  }

  private event(ev: AgentEvent, e: Entry) {
    const helper = { ...e.info }
    for (const l of this.eventListeners) {
      try {
        l(ev, helper)
      } catch {
        /* ignore */
      }
    }
  }

  get runningCount(): number {
    return [...this.entries.values()].filter((e) => e.info.status === 'running').length
  }

  /** Start a helper. Throws when `maxRunning` helpers are already running. */
  start(s: HelperStart): HelperInfo {
    if (this.runningCount >= this.maxRunning)
      throw new Error(`${this.maxRunning} background helpers are already running; wait for one (HelperStatus) or stop one (StopHelper) first`)
    const id = `h-${++this.n}`
    const info: HelperInfo = {
      id,
      agentId: s.agentId,
      toolCallId: s.toolCallId,
      role: s.role,
      description: s.description,
      model: s.model,
      status: 'running',
      startedAt: new Date().toISOString(),
      steps: 0,
      toolCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      activity: 'starting',
      steers: 0,
      ...(s.followUp ? { followUp: redactDisplay(s.followUp).text.slice(0, 300) } : {}),
    }
    const e: Entry = { info, controller: new AbortController(), done: Promise.resolve(), noticed: false, lastText: '' }
    this.entries.set(id, e)
    e.done = this.run(e, s)
    this.change('start', e)
    return { ...info }
  }

  private async run(e: Entry, s: HelperStart): Promise<void> {
    // let start() return (and the Task result go out) before the child does anything
    await Promise.resolve()
    const ref: AgentRef = { id: s.agentId, toolCallId: s.toolCallId, role: s.role, helper: e.info.id }
    const signal = e.controller.signal
    let reason = 'stop'
    let error: string | undefined
    let started = false
    try {
      if (s.before) {
        e.info.activity = s.waiting ?? 'waiting for a writer slot'
        this.change('update', e)
        if (!(await s.before(signal))) reason = 'aborted'
      }
      if (reason !== 'aborted' && !signal.aborted) {
        const child = s.session()
        if (this.mode) child.setMode(this.mode)
        if (this.sandbox) child.setSandbox(this.sandbox)
        e.child = child
        started = true
        e.info.activity = 'thinking'
        this.change('update', e)
        this.event({ type: 'subagent.start', toolCallId: s.toolCallId, agentId: s.agentId, role: s.role, description: s.description, model: s.model }, e)
        for await (const ev of child.send(s.prompt, { signal })) {
          switch (ev.type) {
            case 'step.start':
              if (s.requireReport) e.lastText = ''
              e.info.steps++
              e.info.activity = 'thinking'
              this.change('update', e)
              break
            case 'message.delta':
              if (e.info.activity !== 'writing') {
                e.info.activity = 'writing'
                this.change('update', e)
              }
              break
            case 'message.done':
              e.lastText = ev.text
              break
            case 'error':
              error = ev.message
              break
            case 'done':
              reason = ev.reason
              break
            case 'usage':
              e.info.inputTokens += ev.inputTokens
              e.info.outputTokens += ev.outputTokens
              this.event({ ...ev, agent: ref, ...(ev.model ? {} : { model: s.model }) }, e)
              break
            case 'tool.call':
              e.info.toolCalls++
              e.info.activity = ev.name
              this.event({ ...ev, agent: ref }, e)
              this.change('update', e)
              break
            case 'permission.request':
              e.info.activity = 'waiting for approval'
              this.event({ ...ev, agent: ref }, e)
              this.change('update', e)
              break
            case 'tool.result':
            case 'tool.progress':
            case 'permission.result':
            case 'hook.result':
            case 'vision.relay':
              this.event({ ...ev, agent: ref }, e)
              break
          }
        }
      }
    } catch (err: any) {
      error = err?.message ?? String(err)
      reason = 'error'
    }
    const stopped = reason === 'aborted' || signal.aborted
    const complete = reason === 'stop' && (!s.requireReport || !!e.lastText.trim())
    const status: HelperState = stopped ? 'stopped' : complete ? 'done' : 'failed'
    e.info.status = status
    e.info.endedAt = new Date().toISOString()
    e.info.activity = undefined
    if (stopped && e.interrupt) e.info.interrupted = e.interrupt
    e.info.report = stopped
      ? e.lastText.trim() || (e.interrupt ? INTERRUPTED_REPORT.quit : 'Stopped before it finished.')
      : subagentSummary(status === 'done' ? 'done' : 'failed', reason, e.lastText.trim(), error)
    if (error) e.info.error = error
    e.child = undefined
    const durationMs = Date.parse(e.info.endedAt) - Date.parse(e.info.startedAt)
    if (started)
      this.event(
        {
          type: 'subagent.done',
          toolCallId: s.toolCallId,
          agentId: s.agentId,
          role: s.role,
          status: status === 'stopped' ? 'interrupted' : status,
          steps: e.info.steps,
          toolCalls: e.info.toolCalls,
          inputTokens: e.info.inputTokens,
          outputTokens: e.info.outputTokens,
          durationMs,
          summary: e.info.report,
        },
        e,
      )
    try {
      s.after?.({ ...e.info })
    } catch {
      /* bookkeeping only */
    }
    this.change('end', e)
  }

  list(): HelperInfo[] {
    return [...this.entries.values()].map((e) => shown(e))
  }

  get(id: string): HelperInfo | undefined {
    const e = this.entries.get(id)
    return e && shown(e)
  }

  /** stop a running helper; resolves with its final snapshot (undefined for an unknown id) */
  async stop(id: string): Promise<HelperInfo | undefined> {
    const e = this.entries.get(id)
    if (!e) return undefined
    if (e.info.status === 'running') e.controller.abort()
    await e.done
    return { ...e.info }
  }

  /** send a steering message to a running helper (delivered before its next model call) */
  steer(id: string, text: string): HelperInfo {
    const e = this.entries.get(id)
    if (!e) throw new Error(`no helper ${id}`)
    if (e.info.status !== 'running') throw new Error(`helper ${id} already ended (${e.info.status})`)
    const t = text.trim()
    if (!t) throw new Error('steer text is empty')
    if (!e.child || !e.child.acceptsSteer) throw new Error(`helper ${id} has not started yet; try again in a moment`)
    e.child.steer(t)
    e.info.steers++
    this.change('update', e)
    return { ...e.info }
  }

  /** wait until the helper ended, `ms` passed, or `signal` aborted; returns the latest snapshot */
  async wait(id: string, ms: number, signal?: AbortSignal): Promise<HelperInfo | undefined> {
    const e = this.entries.get(id)
    if (!e) return undefined
    if (e.info.status === 'running' && ms > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      await Promise.race([
        e.done,
        new Promise<void>((r) => (timer = setTimeout(r, ms))),
        new Promise<void>((r) => {
          if (!signal) return
          if (signal.aborted) return r()
          onAbort = () => r()
          signal.addEventListener('abort', onAbort, { once: true })
        }),
      ])
      if (timer) clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
    return { ...e.info }
  }

  /** answer an approval a helper waits on; false when no helper has that request */
  respond(requestId: string, decision: ApprovalDecision, message?: string, opts?: { scope?: RuleScope; edit?: { body: string } }): boolean {
    for (const e of this.entries.values()) {
      if (e.child?.pendingRequests().includes(requestId)) {
        e.child.respond(requestId, decision, message, opts)
        if (e.info.activity === 'waiting for approval') {
          e.info.activity = 'thinking'
          this.change('update', e)
        }
        return true
      }
    }
    return false
  }

  pendingRequests(): string[] {
    return [...this.entries.values()].flatMap((e) => e.child?.pendingRequests() ?? [])
  }

  /** running helpers follow the session's permission mode (a stricter mode applies at once) */
  setMode(mode: PermissionMode) {
    this.mode = mode
    for (const e of this.entries.values()) e.child?.setMode(mode)
  }

  setSandbox(policy: SandboxPolicy) {
    this.sandbox = policy
    for (const e of this.entries.values()) e.child?.setSandbox(policy)
  }

  /** mark a helper's report as given to the model */
  markNoticed(id: string) {
    const e = this.entries.get(id)
    if (e && e.info.status !== 'running' && !e.noticed) {
      e.noticed = true
      this.change('read', e)
    }
  }

  /** helpers that ended and the model has not been told about yet (does not mark them) */
  pendingEnded(): HelperInfo[] {
    return [...this.entries.values()].filter((e) => e.info.status !== 'running' && !e.noticed).map((e) => ({ ...e.info }))
  }

  /** helpers that ended since the model was last told; marks them told */
  takeEnded(): HelperInfo[] {
    const out: HelperInfo[] = []
    for (const e of this.entries.values()) {
      if (e.info.status === 'running' || e.noticed) continue
      e.noticed = true
      out.push({ ...e.info })
      this.change('read', e)
    }
    return out
  }

  /**
   * stop every running helper and wait for them (session closed). `quit: true` when Open Ode Agent itself is closing:
   * the helpers are marked `interrupted: 'quit'` so the list (and the model, next time) can say why they stopped.
   */
  async stopAll(o: { quit?: boolean } = {}): Promise<void> {
    for (const e of this.entries.values())
      if (e.info.status === 'running') {
        if (o.quit) {
          e.interrupt = 'quit'
          // said at once, so a save made before they wind down (Open Ode Agent may be gone by then) knows why
          e.info.interrupted = 'quit'
        }
        e.controller.abort()
      }
    if (o.quit) this.dirty()
    await Promise.all([...this.entries.values()].map((e) => e.done))
  }

  /** the helpers as they are now, to save (running ones included; the newest MAX_SAVED_HELPERS) */
  snapshot(now = Date.now()): HelperSnapshot {
    const all = [...this.entries.values()]
    const keep = all.filter((e, i) => e.info.status === 'running' || i >= all.length - MAX_SAVED_HELPERS)
    return {
      version: 1,
      savedAt: new Date(now).toISOString(),
      next: this.n,
      helpers: keep.map((e) => ({
        info: { ...e.info },
        noticed: e.noticed,
        ...(e.lastText ? { lastText: e.lastText.slice(0, SAVED_TEXT_CHARS) } : {}),
      })),
    }
  }

  /**
   * bring back a chat's helpers saved by an earlier run. Nothing runs again: a helper saved as running was cut
   * off when Open Ode Agent ended without stopping it, so it comes back `stopped` with `interrupted: 'crash'` and the text
   * it had written so far. Reports the model never got are still told to it (next tool result / next message), but
   * they never start an automatic follow-up turn by themselves. New helpers continue the numbering (h-3 after h-2).
   * Refused (false) while a helper of this registry is running; otherwise it replaces the list.
   */
  restore(snap: HelperSnapshot | undefined): boolean {
    if (!snap || snap.version !== 1 || !Array.isArray(snap.helpers)) return false
    if (this.runningCount > 0) return false
    this.entries.clear()
    let top = Number.isFinite(snap.next) ? Math.max(0, Math.floor(snap.next)) : 0
    for (const r of snap.helpers) {
      if (!r?.info || typeof r.info.id !== 'string' || typeof r.info.startedAt !== 'string') continue
      const info: HelperInfo = { ...r.info, restored: true }
      const lastText = typeof r.lastText === 'string' ? r.lastText : ''
      if (info.status === 'running') {
        // saved while Open Ode Agent was closing ('quit' set by stopAll) or by an unexpected end (still plain running)
        const why = info.interrupted === 'quit' ? 'quit' : 'crash'
        info.status = 'stopped'
        info.interrupted = why
        info.endedAt = snap.savedAt && Date.parse(snap.savedAt) >= Date.parse(info.startedAt) ? snap.savedAt : info.startedAt
        info.activity = undefined
        info.report = lastText.trim() || INTERRUPTED_REPORT[why]
      }
      const m = /^h-(\d+)$/.exec(info.id)
      if (m) top = Math.max(top, Number(m[1]))
      this.entries.set(info.id, { info, controller: new AbortController(), done: Promise.resolve(), noticed: !!r.noticed, lastText })
    }
    this.n = top
    this.dirty()
    return true
  }
}

/** the report of a helper Open Ode Agent cut off before it wrote anything */
export const INTERRUPTED_REPORT = {
  quit: 'Stopped when Open Ode Agent was closed, before it finished.',
  crash: 'Cut off when Open Ode Agent ended unexpectedly, before it finished.',
} as const

/** why a helper stopped, in words (undefined for a plain stop) */
export function helperInterruptedText(h: Pick<HelperInfo, 'interrupted'>): string | undefined {
  if (h.interrupted === 'quit') return 'Open Ode Agent was closed while it ran'
  if (h.interrupted === 'crash') return 'Open Ode Agent ended unexpectedly while it ran'
  return undefined
}

const secs = (h: HelperInfo, now = Date.now()) => Math.max(0, Math.round(((h.endedAt ? Date.parse(h.endedAt) : now) - Date.parse(h.startedAt)) / 1000))

/** one line per helper for the model (and plain-text clients) */
export function helperLine(h: HelperInfo, now = Date.now()): string {
  const bits = [h.id, h.role, h.status, `${secs(h, now)}s`, `${h.toolCalls} tool call${h.toolCalls === 1 ? '' : 's'}`]
  if (h.status === 'running' && h.activity) bits.push(`now: ${h.activity}`)
  if (h.steers) bits.push(`${h.steers} steer${h.steers === 1 ? '' : 's'}`)
  const why = helperInterruptedText(h)
  if (why) bits.push(why)
  if (h.restored) bits.push('from an earlier run')
  return `${bits.join(' · ')} — ${h.description}`
}

/** the note the model gets when a helper ended */
export function helperNote(h: HelperInfo): string {
  const why = helperInterruptedText(h)
  // the user talked to a sub-agent directly; its updated report replaces what that Task returned earlier
  if (h.followUp) return `[the user sent your sub-agent (${h.role}: ${h.description}, session ${h.agentId}) a follow-up: "${h.followUp}". It ${h.status} after ${secs(h)}s · ${h.toolCalls} tool call${h.toolCalls === 1 ? '' : 's'}${why ? ` (${why})` : ''}. Updated report (supersedes its earlier result):\n${truncate(h.report ?? '', HELPER_NOTE_CHARS)}\n]`
  return `[background helper ${h.id} (${h.role}: ${h.description}) ${h.status}${why ? ` (${why}; it will not resume on its own — start a new helper if the work is still needed)` : ''} after ${secs(h)}s · ${h.toolCalls} tool call${h.toolCalls === 1 ? '' : 's'} · session ${h.agentId}. Report:\n${truncate(h.report ?? '', HELPER_NOTE_CHARS)}\n]`
}

const helperId = z.string().min(1).max(20).describe('Helper id, e.g. "h-1"')

/** HelperStatus / SteerHelper / StopHelper for the main agent */
export function createHelperTools(helpers: BackgroundHelpers): AgentTool[] {
  const status = defineTool({
    name: HELPER_STATUS_TOOL,
    kind: 'read',
    description:
      'List your background helpers (Task with run_in_background), or show one with its report. ' +
      'wait_seconds (max 120) blocks until it finishes; otherwise keep working, you are told when a helper finishes.',
    inputSchema: z.object({
      id: helperId.optional(),
      wait_seconds: z.number().int().min(0).max(120).optional().describe('Wait this long for the helper to finish (needs id)'),
    }),
    subject: () => ({ tool: HELPER_STATUS_TOOL, kind: 'read', paths: [] }),
    async execute(input, ctx) {
      if (!input.id) {
        const all = helpers.list()
        if (!all.length) return { output: 'No background helpers in this session. Start one with Task and run_in_background: true.' }
        return { output: all.map((h) => helperLine(h)).join('\n') }
      }
      const h = input.wait_seconds ? await helpers.wait(input.id, input.wait_seconds * 1000, ctx.signal) : helpers.get(input.id)
      if (!h) return { output: `No helper ${input.id}. Known: ${helpers.list().map((x) => x.id).join(', ') || 'none'}.`, isError: true }
      if (h.status === 'running') return { output: `${helperLine(h)}\n(still running; you will be told when it finishes)` }
      helpers.markNoticed(h.id)
      return { output: `${helperLine(h)}\n\nReport:\n${truncate(h.report ?? '', 20_000)}` }
    },
  })
  const steer = defineTool({
    name: STEER_HELPER_TOOL,
    kind: 'read',
    description: 'Message a running background helper (new facts, a narrower goal, "wrap up now"); it arrives before its next model call.',
    inputSchema: z.object({ id: helperId, message: z.string().min(1).max(4000).describe('What the helper should know or do differently') }),
    subject: () => ({ tool: STEER_HELPER_TOOL, kind: 'read', paths: [] }),
    async execute(input) {
      try {
        const h = helpers.steer(input.id, input.message)
        return { output: `Sent to ${h.id}. ${helperLine(h)}` }
      } catch (e: any) {
        return { output: `Can't steer ${input.id}: ${e?.message ?? e}`, isError: true }
      }
    },
  })
  const stop = defineTool({
    name: STOP_HELPER_TOOL,
    kind: 'read',
    description: 'Stop a running background helper (its partial report, if any, is returned).',
    inputSchema: z.object({ id: helperId }),
    subject: () => ({ tool: STOP_HELPER_TOOL, kind: 'read', paths: [] }),
    async execute(input) {
      const before = helpers.get(input.id)
      if (!before) return { output: `No helper ${input.id}.`, isError: true }
      if (before.status !== 'running') return { output: `${input.id} already ended (${before.status}).` }
      const h = (await helpers.stop(input.id))!
      helpers.markNoticed(h.id)
      return { output: `Stopped ${h.id}. ${helperLine(h)}\n\nPartial report:\n${truncate(h.report ?? '', 8000)}` }
    },
  })
  return [status, steer, stop] as AgentTool[]
}
