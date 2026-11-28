import type { HooksResponse } from '@ode/server'
import { t } from '../i18n'
import { localDuration } from './duration'

export type HookRow = HooksResponse['hooks'][number]
export type HookRunRow = HooksResponse['runs'][number]
export type Tone = 'ok' | 'warn' | 'err'

export const runTone = (r: { outcome: string }): Tone => (r.outcome === 'blocked' ? 'warn' : r.outcome === 'error' || r.outcome === 'timeout' ? 'err' : 'ok')

export const outcomeLabel = (r: { outcome: string; event: string }) =>
  r.outcome === 'ok' ? t('ok') : r.outcome === 'blocked' ? (r.event === 'PostToolUse' ? t('feedback') : r.event === 'Stop' ? t('continued') : t('blocked')) : r.outcome === 'timeout' ? t('timed out') : t('failed')

const ORDER = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']

/** Configured hooks grouped by event, in lifecycle order. */
export function groupHooks(hooks: HookRow[]): { event: string; hooks: HookRow[] }[] {
  const by = new Map<string, HookRow[]>()
  for (const h of hooks) by.set(h.event, [...(by.get(h.event) ?? []), h])
  return [...by.entries()].sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b)).map(([event, hooks]) => ({ event, hooks }))
}

/** "~/…" for paths under home, and project files relative to the workspace. */
export function shortFile(file: string, cwd: string, home?: string) {
  if (file.startsWith(cwd + '/')) return file.slice(cwd.length + 1)
  if (home && file.startsWith(home + '/')) return '~' + file.slice(home.length)
  return file
}

/** Header counts: hooks configured, runs in the log, and how many of those failed or blocked. */
export function summarize(d: HooksResponse) {
  const failed = d.runs.filter((r) => runTone(r) === 'err').length
  const blocked = d.runs.filter((r) => runTone(r) === 'warn').length
  return { hooks: d.hooks.length, runs: d.runs.length, failed, blocked }
}

/** Can the desktop toggle turn hooks back on? Only when every `disableAllHooks` lives in the local file it manages. */
export const canEnable = (d: HooksResponse) => d.disabledBy.every((f) => f === d.localFile)

export const fmtMs = (n: number) => localDuration(n < 1000 ? `${n}ms` : `${(n / 1000).toFixed(1)}s`)
