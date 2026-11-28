/**
 * How many model steps one turn may take.
 *
 * Interactive chats (coding and assistant, desktop and CLI) have no small cap: omit `maxSteps` or
 * set 0 and the turn runs until the model stops, the loop guard fires, the user presses Stop, or a
 * spend limit ends it. A sub-agent uses its role's `maxSteps` or 150.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/** Settings → 步数上限. 0 = no cap. */
export const STEP_LIMIT_CHOICES = [0, 100, 300, 1000] as const
export type StepLimitChoice = (typeof STEP_LIMIT_CHOICES)[number]

/** Sub-agent runs when the role file does not set maxSteps. */
export const DEFAULT_SUBAGENT_STEPS = 150

/** A role file cannot ask for more steps than this (stays above the sub-agent default). */
export const ROLE_MAX_STEPS = 200

/** The message Continue / `/continue` sends so the same task picks up in this session. */
export const STEP_LIMIT_CONTINUE = 'Continue the same task from where it paused at the step limit.'

export function cleanStepLimit(n: unknown): StepLimitChoice | undefined {
  const v = asInt(n)
  return v !== undefined && (STEP_LIMIT_CHOICES as readonly number[]).includes(v) ? (v as StepLimitChoice) : undefined
}

function asInt(n: unknown): number | undefined {
  const v = typeof n === 'number' ? n : typeof n === 'string' && /^\d+$/.test(n.trim()) ? Number(n) : NaN
  return Number.isInteger(v) ? v : undefined
}

/** The loop bound. A positive `maxSteps` is that cap; `0` or nothing is no cap. */
export function resolveSessionMaxSteps(o: { maxSteps?: number }): number {
  if (typeof o.maxSteps === 'number' && Number.isFinite(o.maxSteps) && o.maxSteps > 0) return Math.max(1, Math.floor(o.maxSteps))
  return Number.POSITIVE_INFINITY
}

/** What `createSession` should receive from saved settings. `{}` = no cap (omit maxSteps). */
export function sessionStepLimit(settings: { maxSteps?: number }): { maxSteps?: number } {
  if (typeof settings.maxSteps === 'number' && settings.maxSteps > 0) return { maxSteps: Math.floor(settings.maxSteps) }
  return {}
}

/**
 * CLI: `--max-turns` wins. `0` (or a negative) is no cap for this run. With no flag, a saved
 * positive `maxSteps` applies; otherwise there is no cap.
 */
export function cliMaxSteps(flag: number | undefined, setting: number | undefined): { maxSteps?: number } {
  if (typeof flag === 'number' && Number.isFinite(flag)) {
    if (flag <= 0) return { maxSteps: 0 }
    return { maxSteps: Math.max(1, Math.floor(flag)) }
  }
  if (typeof setting === 'number' && setting > 0) return { maxSteps: Math.floor(setting) }
  return {}
}

export function stepLimitView(settings: { maxSteps?: number }): { maxSteps: number; choices: number[] } {
  return { maxSteps: settings.maxSteps ?? 0, choices: [...STEP_LIMIT_CHOICES] }
}

/** Write `maxSteps` in the user's `~/.ode/settings.json`. Other keys are kept. */
export function saveStepLimits(home: string, patch: { maxSteps?: number }): void {
  if (patch.maxSteps !== undefined && cleanStepLimit(patch.maxSteps) === undefined) throw new Error('maxSteps must be 0 (no limit), 100, 300 or 1000')
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  if (patch.maxSteps !== undefined) s.maxSteps = patch.maxSteps
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}
