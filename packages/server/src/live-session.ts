import {
  SpendLimitTracker,
  type SpendLimitStatus,
  BackgroundJobs,
  BackgroundHelpers,
  type HelperPersistence,
  type PermissionMode,
  type ProviderId,
  type Session,
  type SessionMeta,
  type ThinkingLevel,
  HelperAutoContinue,
  RulesFollower,
} from '@ode/core'
import { RecentAnswers } from './recent-answers'
import type {
  AttentionKind,
  QueueItem,
  ServerEvent,
  WireEvent,
} from './protocol'

const JOBS_THROTTLE_MS = 250
const JOB_TAIL_CHARS = 2000

export { trimIdleBuffer } from './idle-buffer'

export type Listener = (e: WireEvent) => void

/** A session plus the turn currently running in it and the clients watching it. */
export class LiveSession {
  session?: Session
  busy = false
  /** memory / lessons were switched during the running turn (a settings event follows when it ends) */
  learnAsked = false
  /** Stop also invalidates a launch waiting for a rebuild, Git, MCP connections or goal hooks. */
  stopEpoch = 0
  controller?: AbortController
  stop() {
    this.stopEpoch++
    this.controller?.abort()
  }
  seq = 0
  /** events of the running (or last) turn, replayed to clients that connect mid-turn */
  buffer: WireEvent[] = []
  listeners = new Set<Listener>()
  /** thinking level for this session (unset = provider default) */
  thinking?: ThinkingLevel
  /** what keeps the session busy: a user turn (steerable) or a manual compaction */
  activity?: 'turn' | 'compact'
  /** messages to run as new turns once the current work finishes */
  queue: QueueItem[] = []
  /** running sub-agents' spend so far (child session id → USD), saved to the child's meta when it finishes */
  agentCost = new Map<string, number>()
  /** background shell jobs; owned here so they survive core-session rebuilds (model switch, MCP restart) */
  jobs = new BackgroundJobs()
  /** background helpers (Task run_in_background); owned here so they survive core-session rebuilds */
  helpers = new BackgroundHelpers()
  /** starts a follow-up turn when helpers finish while the chat is idle (setting helpers.autoContinue) */
  autoContinue?: HelperAutoContinue
  /** saves the helper list to ~/.ode/helpers/<id>.json */
  helperSaves?: HelperPersistence
  /** Close any session-bound browser views, including pending launches. */
  closePreviews?: () => void
  /** set when the session runs in a task worktree */
  worktree?: SessionMeta['worktree']
  /** installed plugins picked for this session (unset = all enabled) */
  plugins?: string[]
  /** memory on/off for this session (unset = the memory.enabled setting) */
  memory?: boolean
  /** learned lessons on/off for this session (unset = the experience.enabled setting) */
  experience?: boolean
  /** keeps the chat's permission rules in step with its settings files (edited outside the panel too) */
  rulesFollower?: RulesFollower
  /** the chat's preset (instructions + tool groups off; null = none, unset = not read yet) */
  chatPreset?: import('@ode/core').SessionPreset | null
  stepLimitStale?: boolean
  /** A role model changed during the active turn. Rebuild before starting another one. */
  roleModelsStale?: boolean
  /** sees every emitted event (cross-session activity) */
  observer?: (e: WireEvent) => void
  /** approvals / questions the running turn waits on (requestId → kind) */
  waiting = new Map<string, AttentionKind>()
  /** approvals / questions answered lately, so a second answer gets a clear 409 instead of 404 */
  answered = new RecentAnswers()
  turnStartedAt = 0
  /** tokens and estimated cost spent by this session's turns since it was opened */
  spend: { inputTokens: number; outputTokens: number; costUSD?: number } = { inputTokens: 0, outputTokens: 0 }
  lastAnswer = ''
  lastError = ''
  /** which daily-limit note this session showed last; set when hard stop ended the running turn */
  spendNotes = new SpendLimitTracker()
  spendStopped?: SpendLimitStatus
  private jobsTimer?: ReturnType<typeof setTimeout>
  constructor(
    public id: string,
    public provider: ProviderId,
    public model: string,
    public mode: PermissionMode,
    public cwd: string,
  ) {
    this.jobs.onChange((c) => {
      // output is coalesced; starts and exits go out right away
      if (c.kind !== 'output') return this.flushJobs()
      this.jobsTimer ??= setTimeout(() => this.flushJobs(), JOBS_THROTTLE_MS)
    })
    // starts and ends matter (buffered, so a client connecting later in the turn sees them); tool-by-tool updates are live only
    this.helpers.onChange((c) => this.emit({ type: 'helpers.updated', helpers: this.helpers.list() }, {}, c.kind !== 'update'))
  }
  flushJobs() {
    if (this.jobsTimer) clearTimeout(this.jobsTimer)
    this.jobsTimer = undefined
    this.emit({ type: 'jobs.updated', jobs: this.jobList() }, {}, false)
  }
  jobList() {
    return this.jobs.list().map((j) => ({ ...j, tail: j.tail.slice(-JOB_TAIL_CHARS) }))
  }
  /** `quit`: Open Ode Agent is closing (helpers are saved as stopped by the close); otherwise the chat is going away */
  async dispose(o: { quit?: boolean } = {}) {
    this.closePreviews?.()
    if (this.jobsTimer) clearTimeout(this.jobsTimer)
    this.jobsTimer = undefined
    this.autoContinue?.dispose()
    if (!o.quit) this.helperSaves?.dispose()
    const stopping = this.helpers.stopAll(o.quit ? { quit: true } : {})
    // on a quit, write "closed while running" at once (the process may be killed before helpers wind down)
    if (o.quit) this.helperSaves?.flush()
    await stopping
    if (o.quit) {
      this.helperSaves?.flush()
      this.helperSaves?.dispose()
    }
    await this.jobs.dispose()
  }
  /** `buffered: false` for high-rate live updates that a reconnecting client gets from GET instead */
  emit(e: ServerEvent, extra: Partial<WireEvent> = {}, buffered = true) {
    const w = { ...e, ...extra, ...this.answered.tag(e), seq: ++this.seq } as WireEvent
    // Stamp before buffering so reconnecting clients never time their replay as execution.
    if (e.type === 'tool.call' || e.type === 'permission.result' || e.type === 'tool.result') w.toolEventAt = Date.now()
    this.answered.note(e)
    if (buffered) this.buffer.push(w)
    for (const l of this.listeners) l(w)
    this.observer?.(w)
  }
}
