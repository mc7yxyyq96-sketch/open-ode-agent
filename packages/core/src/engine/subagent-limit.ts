/**
 * how many sub-agents (Task calls, foreground and background helpers) may run at once.
 *
 * Saved as `subagentParallel` in the user's ~/.ode/settings.json. `0` / unset = automatic (the old behaviour:
 * read-only roles unlimited, roles that change things share 3 slots, 8 Task calls per turn). 1–10 = at most that many
 * run at once; writers still share at most 3 slots (parallel edits in one folder collide), and one turn may start at
 * least that many (so 10 really means 10). Decided by Grok Bot for the owner (Yan Agent lets the user pick 1–10).
 */
import fs from 'node:fs'
import path from 'node:path'
import { LONG_TASKS } from './work-limits'
import { DEFAULT_TASK_LIMITS, type TaskLimits } from '../agents/task'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/** Settings → 同时运行的子代理. 0 = automatic. */
export const SUBAGENT_PARALLEL_CHOICES = [0, 1, 2, 3, 5, 10] as const
export const SUBAGENT_PARALLEL_MAX = 10

/** a whole number 0..10, else undefined (ignored) */
export function cleanSubagentParallel(n: unknown): number | undefined {
  const v = typeof n === 'number' ? n : typeof n === 'string' && /^\d+$/.test(n.trim()) ? Number(n) : NaN
  return Number.isInteger(v) && v >= 0 && v <= SUBAGENT_PARALLEL_MAX ? v : undefined
}

/** what `createSession({ taskLimits })` gets from the saved setting; undefined = automatic */
export function subagentTaskLimits(n: number | undefined): Partial<TaskLimits> | undefined {
  const v = cleanSubagentParallel(n)
  if (!v) return undefined
  return { maxRunning: v, maxWriters: Math.min(DEFAULT_TASK_LIMITS.maxWriters, v), maxPerTurn: Math.max(DEFAULT_TASK_LIMITS.maxPerTurn, v) }
}

/** Write `subagentParallel` in the user's settings file (other keys kept). 0 removes the key (automatic). */
export function saveSubagentParallel(home: string, n: number): void {
  if (cleanSubagentParallel(n) === undefined) throw new Error(`subagentParallel must be a whole number from 0 (automatic) to ${SUBAGENT_PARALLEL_MAX}`)
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  if (n === 0) delete s.subagentParallel
  else s.subagentParallel = n
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

/** spread into `createSession(...)`: `{}` when automatic */
export function sessionTaskLimits(n: number | undefined): { taskLimits?: Partial<TaskLimits> } {
  const l = subagentTaskLimits(n)
  // The preference controls the number of simultaneous readers, not the
  // number of sequential checks the user opted into for a sustained turn.
  return l ? { taskLimits: { ...l, maxSustained: LONG_TASKS } } : {}
}

/** Settings view for the app (Usage → Step limit card) */
export function subagentParallelView(n: number | undefined): { subagentParallel: number; subagentChoices: number[] } {
  return { subagentParallel: cleanSubagentParallel(n) ?? 0, subagentChoices: [...SUBAGENT_PARALLEL_CHOICES] }
}
