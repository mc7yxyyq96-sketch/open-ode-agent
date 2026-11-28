/**
 * SA-01 / SA-03: long foreground commands move to the background instead of being killed.
 *
 * A foreground Bash command that is still running after `ms` is handed over to the session's BackgroundJobs (the
 * process keeps running, nothing restarts) and the tool returns at once with the job id and the output so far. The
 * model can keep working; when the job ends the next tool result says so, and when the chat is idle by then an
 * automatic follow-up turn starts (SA-02, `wake`). Ideas from dsh-superagent's 5-second hand-over; our own code.
 *
 * Settings (user file only, `longCommands`): `chatMs` for normal chats (default 60 s), `botMs` for bots and channel
 * sessions (default 10 s), `wake` (default on). `0` = off: the old behaviour, the command is killed at its timeout.
 * Sub-agents, headless runs (`agent -p`) and scheduled runs never auto-background (nothing would be left to wake).
 */
import fs from 'node:fs'
import path from 'node:path'
import { readSettingsText, writeSettingsJson } from '../settings-text'

export const LONG_COMMAND_CHAT_CHOICES = [0, 30_000, 60_000, 120_000] as const
export const LONG_COMMAND_BOT_CHOICES = [0, 5_000, 10_000, 30_000] as const
export const DEFAULT_LONG_COMMAND_CHAT_MS = 60_000
export const DEFAULT_LONG_COMMAND_BOT_MS = 10_000

export interface LongCommandSettings {
  /** normal chats (desktop, phone, CLI REPL); 0 = off */
  chatMs?: number
  /** OpenBot bots and their channel sessions; 0 = off */
  botMs?: number
  /** an idle chat starts a short follow-up turn when such a job ends (default true) */
  wake?: boolean
}

/** what a session gets: hand over after `ms`; `wakes` = something starts a turn when the job ends after this turn */
export interface AutoBackground {
  ms: number
  wakes: boolean
}

export function cleanLongCommandSettings(v: unknown): LongCommandSettings | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  const out: LongCommandSettings = {}
  if ((LONG_COMMAND_CHAT_CHOICES as readonly unknown[]).includes(o.chatMs)) out.chatMs = o.chatMs as number
  if ((LONG_COMMAND_BOT_CHOICES as readonly unknown[]).includes(o.botMs)) out.botMs = o.botMs as number
  if (typeof o.wake === 'boolean') out.wake = o.wake
  return Object.keys(out).length ? out : undefined
}

/** the settings with defaults filled in (what the Settings card shows) */
export function longCommandView(s: LongCommandSettings | undefined): Required<LongCommandSettings> & { chatChoices: number[]; botChoices: number[] } {
  return {
    chatMs: s?.chatMs ?? DEFAULT_LONG_COMMAND_CHAT_MS,
    botMs: s?.botMs ?? DEFAULT_LONG_COMMAND_BOT_MS,
    wake: s?.wake ?? true,
    chatChoices: [...LONG_COMMAND_CHAT_CHOICES],
    botChoices: [...LONG_COMMAND_BOT_CHOICES],
  }
}

/**
 * The session option for one kind of session, or undefined (off). Bots are always woken by their own delivery (the
 * delivery waits for the job, then continues), so `wakes` is true for them; chats follow the `wake` setting.
 */
export function sessionAutoBackground(kind: { bot?: boolean }, s: LongCommandSettings | undefined): AutoBackground | undefined {
  const v = longCommandView(s)
  const ms = kind.bot ? v.botMs : v.chatMs
  if (!ms) return undefined
  return { ms, wakes: kind.bot ? true : v.wake }
}

/** Write `longCommands` in ~/.ode/settings.json (only the given keys change; other settings are kept). */
export function saveLongCommandSettings(home: string, patch: LongCommandSettings): void {
  if (patch.chatMs !== undefined && !(LONG_COMMAND_CHAT_CHOICES as readonly number[]).includes(patch.chatMs)) throw new Error(`chatMs must be one of ${LONG_COMMAND_CHAT_CHOICES.join(', ')}`)
  if (patch.botMs !== undefined && !(LONG_COMMAND_BOT_CHOICES as readonly number[]).includes(patch.botMs)) throw new Error(`botMs must be one of ${LONG_COMMAND_BOT_CHOICES.join(', ')}`)
  if (patch.wake !== undefined && typeof patch.wake !== 'boolean') throw new Error('wake must be true or false')
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur = s.longCommands && typeof s.longCommands === 'object' && !Array.isArray(s.longCommands) ? (s.longCommands as Record<string, unknown>) : {}
  s.longCommands = { ...cur, ...patch }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

/**
 * When a foreground command should be handed over, in ms (undefined = never: kill at the timeout as before). An
 * explicit `timeout` at or under the limit means the model wants a hard stop, so that is kept; otherwise the hand-over
 * happens at the limit, or at the timeout when that comes first.
 */
export function autoBackgroundAt(auto: AutoBackground | undefined, explicitTimeout: number | undefined, timeout: number): number | undefined {
  if (!auto || !(auto.ms > 0)) return undefined
  if (explicitTimeout !== undefined && explicitTimeout <= auto.ms) return undefined
  return Math.min(auto.ms, timeout)
}

/** the Bash result after a hand-over */
export function autoBackgroundText(j: { id: string; pid?: number }, afterMs: number, output: string, wakes: boolean): string {
  const secs = Math.round(afterMs / 1000)
  return (
    `Still running after ${secs}s, so it was moved to background job ${j.id}${j.pid ? ` (pid ${j.pid})` : ''} instead of being stopped; it keeps running.\n` +
    (output ? `Output so far:\n${output}\n` : 'No output yet.\n') +
    `Read new output with BashOutput {"bash_id":"${j.id}"}; stop it with KillBash {"bash_id":"${j.id}"}. ` +
    (wakes
      ? 'A later tool result tells you when it ends; if your turn ends first, a short follow-up turn starts when it ends, so do not sleep or poll in a loop.'
      : 'A later tool result tells you when it ends, but nothing wakes you after your turn ends: check it with BashOutput before you finish.')
  )
}
