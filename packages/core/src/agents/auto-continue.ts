import fs from 'node:fs'
import path from 'node:path'
import type { BackgroundHelpers, HelperInfo } from './helpers'
import type { BackgroundJobs, JobInfo } from '../tools/background'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/**
 * BL-115c (slice 3): auto-continue. With `helpers.autoContinue` on (user settings, default off), a session that is
 * idle when its background helpers finish starts a short follow-up turn on its own, so the agent folds the reports
 * in without the user typing "go on". The reports themselves reach the model the usual way (hidden notes from
 * `takeEnded()` at the start of that turn); the visible text of the turn is a fixed marker that clients render as
 * a slim "continued after h-1 finished" line instead of a user bubble.
 *
 * Rules (shared by the server and the CLI):
 * - waits until no helper is still running (one turn for a batch, not one per helper)
 * - only helpers that finished on their own (done / failed) start it; ones the user stopped wait for the next message
 * - at most `maxInARow` automatic turns without a user message in between (helpers started by an automatic turn
 *   could otherwise keep the agent going, and spending, forever); the next user message resets the count
 * - never while busy, never when the spend hard stop holds
 *
 * SA-02 (ideas from dsh-superagent: a worker is woken when its background job ends): the same rules start a turn when a
 * background shell job (`Bash` run_in_background, or a long command handed over by SA-01) ends on its own while the chat
 * is idle and the model was not told yet. Jobs stopped with KillBash never start one; dev servers that keep running
 * never end, so they never start one either. Helpers and jobs share the in-a-row count and the spend check.
 */

export const AUTO_CONTINUE_MARK = '[auto-continue]'
export const DEFAULT_AUTO_CONTINUE_DELAY_MS = 1500
export const DEFAULT_AUTO_CONTINUE_IN_A_ROW = 3

/** the visible text of an automatic turn (also the user message the model sees after the hidden reports) */
export function helperContinueText(ids: string[]): string {
  const list = ids.join(', ')
  const one = ids.length === 1
  return (
    `${AUTO_CONTINUE_MARK} Background helper${one ? '' : 's'} ${list} finished. ` +
    `Use ${one ? 'its report' : 'their reports'} to carry on with the task: tell me briefly what ${one ? 'it' : 'they'} found and what that means, ` +
    `and only do more work if the task clearly needs it.`
  )
}

/** SA-02: the visible text of an automatic turn after background shell jobs ended (details ride in a hidden note) */
export function jobContinueText(ids: string[]): string {
  const one = ids.length === 1
  return (
    `${AUTO_CONTINUE_MARK} Background job${one ? '' : 's'} ${ids.join(', ')} finished. ` +
    `Check ${one ? 'its' : 'their'} result (BashOutput shows the output) and carry on with the task: tell me briefly how it went, ` +
    `and only do more work if the task clearly needs it.`
  )
}

const CONTINUE_RE = /^\[auto-continue\] Background (?:helpers?|jobs?) ((?:h|bg)-\d+(?:, (?:h|bg)-\d+)*) finished\./

/** the helper (or SA-02 job) ids of an automatic turn's text, or undefined for a normal message */
export function parseHelperContinue(text: string): string[] | undefined {
  const m = CONTINUE_RE.exec(text.trim())
  return m ? m[1].split(', ') : undefined
}

/** `helpers.autoContinue` in ~/.ode/settings.json; other settings are kept */
export function saveHelperSettings(home: string, patch: { autoContinue?: boolean }): void {
  if (patch.autoContinue !== undefined && typeof patch.autoContinue !== 'boolean') throw new Error('autoContinue must be true or false')
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur = s.helpers && typeof s.helpers === 'object' && !Array.isArray(s.helpers) ? (s.helpers as Record<string, unknown>) : {}
  s.helpers = { ...cur, ...patch }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

export type AutoContinueSkip = 'limit' | 'spend'

export interface AutoContinueOptions {
  helpers: BackgroundHelpers
  /** the setting (read each time, so a change applies at once) */
  enabled: () => boolean
  /** SA-02: background shell jobs whose end starts a turn too (when `jobsEnabled` says so) */
  jobs?: BackgroundJobs
  /** SA-02: the longCommands.wake setting for this chat (read each time); unset = off */
  jobsEnabled?: () => boolean
  /** no turn, compaction or queued message is running or about to run */
  idle: () => boolean
  /** start the automatic turn with this text */
  start: (text: string, ids: string[]) => void
  /** true while paid work is refused (spend hard stop) */
  blocked?: () => boolean
  /** told once per batch when a turn was not started (limit reached, spend hard stop) */
  skipped?: (why: AutoContinueSkip, ids: string[]) => void
  delayMs?: number
  maxInARow?: number
}

export class HelperAutoContinue {
  private timer?: ReturnType<typeof setTimeout>
  private inARow = 0
  private offs: Array<() => void> = []
  /** helper ids already reported as skipped (so a skip notice is not repeated on every poke) */
  private skippedIds = new Set<string>()
  private disposed = false
  readonly delayMs: number
  readonly maxInARow: number

  constructor(private o: AutoContinueOptions) {
    this.delayMs = Math.max(0, o.delayMs ?? DEFAULT_AUTO_CONTINUE_DELAY_MS)
    this.maxInARow = Math.max(1, o.maxInARow ?? DEFAULT_AUTO_CONTINUE_IN_A_ROW)
    this.offs.push(
      o.helpers.onChange((c) => {
        if (c.kind === 'end') this.poke()
      }),
    )
    if (o.jobs) this.offs.push(o.jobs.onChange((c) => c.kind === 'exit' && this.poke()))
  }

  /** automatic turns since the last user message */
  get count(): number {
    return this.inARow
  }

  /** the user sent a message: the in-a-row count starts over */
  userTurn() {
    this.inARow = 0
    this.skippedIds.clear()
  }

  /** check again soon (a helper ended, or a turn just finished) */
  poke() {
    if (this.disposed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.check()
    }, this.delayMs)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  /** the helpers this would continue for now (finished on their own, not yet told to the model) */
  ready(): HelperInfo[] {
    const h = this.o.helpers
    if (h.runningCount > 0) return []
    const ended = h.pendingEnded()
    // BL-136: helpers brought back from an earlier run wait for the user's next message (no spending on a restart)
    return ended.some((x) => (x.status === 'done' || x.status === 'failed') && !x.restored) ? ended : []
  }

  /** SA-02: background jobs this would continue for now (ended on their own, the model not told yet) */
  readyJobs(): JobInfo[] {
    if (!this.o.jobs || !this.o.jobsEnabled?.()) return []
    return this.o.jobs.pendingEnded()
  }

  /** decide now (tests call this instead of waiting for the timer); true when a turn was started */
  check(): boolean {
    if (this.disposed || !this.o.idle()) return false
    // helpers first (their batch waits for all of them); jobs get the next turn
    const helpers = this.o.enabled() ? this.ready() : []
    const ready: Array<{ id: string }> = helpers.length ? helpers : this.readyJobs()
    if (!ready.length) return false
    const ids = ready.map((x) => x.id)
    const fresh = ids.some((id) => !this.skippedIds.has(id))
    if (this.inARow >= this.maxInARow) {
      if (fresh) this.o.skipped?.('limit', ids)
      ids.forEach((id) => this.skippedIds.add(id))
      return false
    }
    if (this.o.blocked?.()) {
      if (fresh) this.o.skipped?.('spend', ids)
      ids.forEach((id) => this.skippedIds.add(id))
      return false
    }
    this.inARow++
    this.o.start(helpers.length ? helperContinueText(ids) : jobContinueText(ids), ids)
    return true
  }

  dispose() {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    for (const off of this.offs) off()
  }
}
