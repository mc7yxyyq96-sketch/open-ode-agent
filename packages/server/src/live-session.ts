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
  /** BL-202: memory / lessons were switched during the running turn (a settings event follows when it ends) */
  learnAsked = false
  controller?: AbortController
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
  /** BL-115c: background helpers (Task run_in_background); owned here so they survive core-session rebuilds */
  helpers = new BackgroundHelpers()
  /** BL-115c: starts a follow-up turn when helpers finish while the chat is idle (setting helpers.autoContinue) */
  autoContinue?: HelperAutoContinue
  /** BL-136: saves the helper list to ~/.ode/helpers/<id>.json */
  helperSaves?: HelperPersistence
  /** set when the session runs in a task worktree (BL-042) */
  worktree?: SessionMeta['worktree']
  /** BL-080b: installed plugins picked for this session (unset = all enabled) */
  plugins?: string[]
  /** BL-082: memory on/off for this session (unset = the memory.enabled setting) */
  memory?: boolean
  /** BL-190: learned lessons on/off for this session (unset = the experience.enabled setting) */
  experience?: boolean
  /** BL-218: keeps the chat's permission rules in step with its settings files (edited outside the panel too) */
  rulesFollower?: RulesFollower
  /** PS-a: the chat's preset (instructions + tool groups off; null = none, unset = not read yet) */
  chatPreset?: import('@ode/core').SessionPreset | null
  stepLimitStale?: boolean
  /** sees every emitted event (cross-session activity, BL-084) */
  observer?: (e: WireEvent) => void
  /** approvals / questions the running turn waits on (requestId → kind) */
  waiting = new Map<string, AttentionKind>()
  /** BL-220: approvals / questions answered lately, so a second answer gets a clear 409 instead of 404 */
  answered = new RecentAnswers()
  turnStartedAt = 0
  /** BL-044: tokens and estimated cost spent by this session's turns since it was opened */
  spend: { inputTokens: number; outputTokens: number; costUSD?: number } = { inputTokens: 0, outputTokens: 0 }
  lastAnswer = ''
  lastError = ''
  /** BL-111: which daily-limit note this session showed last; set when hard stop ended the running turn */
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
  /** `quit`: Ode Agent is closing (helpers are saved as stopped by the close); otherwise the chat is going away */
  async dispose(o: { quit?: boolean } = {}) {
    if (this.jobsTimer) clearTimeout(this.jobsTimer)
    this.jobsTimer = undefined
    this.autoContinue?.dispose()
    if (!o.quit) this.helperSaves?.dispose()
    const stopping = this.helpers.stopAll(o.quit ? { quit: true } : {})
    // BL-136: on a quit, write "closed while running" at once (the process may be killed before helpers wind down)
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
    this.answered.note(e)
    if (buffered) this.buffer.push(w)
    for (const l of this.listeners) l(w)
    this.observer?.(w)
  }
}
