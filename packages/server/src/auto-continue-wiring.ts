// BL-115c + SA-02: the automatic follow-up turn of an idle chat, moved out of createApp (app.ts is at its size cap).
// Helpers (setting helpers.autoContinue) and background shell jobs (setting longCommands.wake, normal chats only: a bot's
// own delivery waits for its jobs instead, see openbot-job-wait.ts) share one HelperAutoContinue per live session.
import { HelperAutoContinue, loadSettings, longCommandView } from '@ode/core'
import type { LiveSession } from './live-session'

export interface AutoContinueWiring {
  home: string
  live: Map<string, LiveSession>
  helpersAutoContinue: () => boolean
  spendBlocked: (l: LiveSession) => boolean
  runTurn: (l: LiveSession, text: string) => Promise<unknown>
  delayMs?: number
}

/** SA-02: longCommands.wake (default on) */
export function jobWakeOn(l: LiveSession, home: string): boolean {
  try {
    return longCommandView(loadSettings(home, home).longCommands).wake
  } catch {
    return false
  }
}

export function wireAutoContinue(l: LiveSession, d: AutoContinueWiring): HelperAutoContinue {
  return new HelperAutoContinue({
    helpers: l.helpers,
    enabled: d.helpersAutoContinue,
    jobs: l.jobs,
    jobsEnabled: () => jobWakeOn(l, d.home),
    idle: () => !l.busy && !l.queue.length && !!l.session && d.live.get(l.id) === l,
    blocked: () => d.spendBlocked(l),
    start: (text, ids) => {
      l.emit({ type: 'helpers.continue', action: 'started', helpers: ids })
      void d.runTurn(l, text)
    },
    skipped: (why, ids) => l.emit({ type: 'helpers.continue', action: why, helpers: ids }),
    ...(d.delayMs !== undefined ? { delayMs: d.delayMs } : {}),
  })
}
