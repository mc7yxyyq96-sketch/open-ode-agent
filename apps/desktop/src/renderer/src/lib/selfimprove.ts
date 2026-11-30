// Settings → Self-improvement (ode optimize and harness evolution): pure helpers for the page and the
// /optimize (/优化) and /evolve (/进化) commands. No React, so they can be unit-tested.
import type { EditRecord, EstimateResponse, EvolveStatus, OptimizeRunSummary } from '@ode/server'
import { t } from '../i18n'

export type SelfImproveTab = 'optimize' | 'evolve' | 'evalsets'

export const usdText = (n: number | undefined) => (n === undefined ? t('unknown price') : `$${n.toFixed(n < 1 ? 4 : 2)}`)
export const pctText = (n: number | undefined) => (n === undefined ? '–' : `${Math.round(n * 100)}%`)
const signed = (n: number, pct = false) => `${n >= 0 ? '+' : ''}${pct ? `${Math.round(n * 100)}%` : n.toFixed(2)}`

/** the lines of the estimate dialog, shown before every run */
export function estimateLines(e: EstimateResponse): string[] {
  const x = e.estimate
  const lines = [
    t('Model {model} · {n} tasks', { model: e.model, n: e.tasks }),
    t('Up to {n} evaluation chats and about {m} other model calls', { n: x.evalRuns, m: x.modelCalls }),
    t('About {in} input and {out} output tokens', { in: x.inputTokens.toLocaleString(), out: x.outputTokens.toLocaleString() }),
    e.priceUnknown ? t('Cost: unknown price for this model — only the call caps limit the run (budget {max})', { max: usdText(x.maxUsd) }) : t('Estimated cost {usd} · budget {max}', { usd: usdText(x.usd), max: usdText(x.maxUsd) }),
  ]
  if (x.overBudget) lines.push(t('Above the budget: raise the budget or make the run smaller.'))
  return lines
}

export function runStatusLabel(s: OptimizeRunSummary['status']): string {
  if (s === 'running') return t('Running')
  if (s === 'done') return t('Finished — waiting for you')
  if (s === 'stopped') return t('Stopped — waiting for you')
  if (s === 'failed') return t('Failed')
  if (s === 'applied') return t('Applied')
  if (s === 'rejected') return t('Rejected')
  return t('Rolled back')
}

/** the one-line result of an optimize run */
export function runResult(r: Pick<OptimizeRunSummary, 'status' | 'seedMean' | 'bestMean' | 'gain' | 'noiseFloor' | 'recommended'>): string {
  if (r.status === 'running' || r.status === 'failed') return ''
  if (r.bestMean === undefined) return t('Nothing better than the current text ({score}).', { score: pctText(r.seedMean) })
  const v = { from: pctText(r.seedMean), to: pctText(r.bestMean), gain: signed(r.gain ?? 0, true), floor: pctText(r.noiseFloor) }
  return r.recommended ? t('{from} → {to} ({gain}, above the noise floor {floor})', v) : t('{from} → {to} ({gain}, within the noise floor {floor}: not recommended)', v)
}

/** what the user may do with a run now */
export function runActions(r: Pick<OptimizeRunSummary, 'status' | 'bestMean' | 'recommended'>): Array<'stop' | 'approve' | 'force' | 'reject' | 'rollback'> {
  if (r.status === 'running') return ['stop']
  if ((r.status === 'done' || r.status === 'stopped') && r.bestMean !== undefined) return [r.recommended ? 'approve' : 'force', 'reject']
  if (r.status === 'done' || r.status === 'stopped') return ['reject']
  if (r.status === 'applied') return ['rollback']
  return []
}

export function verdictLabel(v: EditRecord['verdict']): string {
  if (v === 'accept') return t('Accepted')
  if (v === 'reject-guard') return t('Rejected: a task got worse')
  if (v === 'reject-noise') return t('Rejected: within noise')
  if (v === 'reject-cost') return t('Rejected: too costly for the gain')
  if (v === 'reject-critic') return t('Rejected: looks like gaming the tests')
  if (v === 'reject-invalid') return t('Rejected: edit not allowed')
  return t('Not run')
}

export function evolveStateText(s: EvolveStatus | undefined): string {
  if (!s) return t('No evolution run yet.')
  const v = { round: s.round, rounds: s.rounds, n: s.accepted.length, usd: usdText(s.spent.usd), calls: s.spent.calls }
  if (s.state === 'running') return t('Round {round} of {rounds} · {calls} chats · {usd}', v)
  if (s.state === 'failed') return t('Failed: {error}', { error: s.error ?? '' })
  const why = s.stop === 'budget' ? t('budget reached') : s.stop === 'stopped' ? t('stopped by you') : s.stop === 'no-proposals' ? t('no more ideas') : t('all rounds done')
  return t('Finished ({why}) · {n} accepted · {calls} chats · {usd}', { ...v, why })
}

/**
 * Tasks typed in the page: a JSON array (as for `ode evalset import`), or one task per line, optionally
 * `prompt :: check command`. Blank lines and lines starting with # are skipped.
 */
export function parseTasksText(text: string): Array<{ prompt: string; check?: string }> | { error: string } {
  const s = text.trim()
  if (!s) return { error: t('Add at least one task.') }
  if (s.startsWith('[') || s.startsWith('{')) {
    try {
      const j = JSON.parse(s)
      const arr = Array.isArray(j) ? j : j?.tasks
      if (!Array.isArray(arr)) return { error: t('The JSON must be an array of tasks.') }
      return arr
    } catch {
      return { error: t('This is not valid JSON.') }
    }
  }
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const i = l.indexOf(' :: ')
      return i < 0 ? { prompt: l } : { prompt: l.slice(0, i).trim(), check: l.slice(i + 4).trim() }
    })
}

export const EVALSET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/

/** fixed messages from the self-improvement API, shown translated in the Chinese UI */
export const SELF_IMPROVE_ERRORS = [
  'An evolution run is going; wait for it or stop it.',
  'Another optimize run is going; wait for it or stop it.',
  'Local data encryption is off, so evaluation sets and results cannot be stored safely. Turn encryption on in Settings → Security & privacy.',
  'Look at the estimate first and confirm the run.',
  'Name the evaluation set with lowercase letters, digits and dashes.',
  'No adopted harness to switch back from.',
  'Nothing has evolved yet.',
  'Only an applied result can be rolled back.',
  'Pick what to optimize as skill:<name> or role:<name>.',
  'Set by your administrator.',
  'The budget must be a positive number of USD.',
  'The evaluation set has no tasks.',
  'The gain is within the noise floor, so this result is not recommended. Approve it anyway to apply it.',
  'The project folder must be a git repository with at least one commit (each task runs in a throwaway worktree).',
  'This result is applied; roll it back instead.',
  'This run found nothing better than the current text.',
  'This run is still going; stop it first.',
  'Wait for the evolution run to finish before adopting.',
  'Wait for the evolution run to finish first.',
] as const
const SI_KNOWN = new Set<string>(SELF_IMPROVE_ERRORS)

/** a self-improvement API error in the UI language (unknown messages are passed to the general server-error text) */
export function selfImproveError(msg: string, fallback: (m: string) => string): string {
  const s = msg.trim()
  if (SI_KNOWN.has(s)) return t(s)
  const over = /^The estimate \(\$([\d.]+)\) is above the budget \(\$([\d.]+)\)\./.exec(s)
  if (over) return t('The estimate (${usd}) is above the budget (${max}). Raise the budget or make the run smaller.', { usd: over[1]!, max: over[2]! })
  const nf = /^No evaluation set called ([\w-]+)\./.exec(s)
  if (nf) return t('No evaluation set called {name}.', { name: nf[1]! })
  const sb = /^Evaluation needs the sandbox \(network off\) and it is not available here: (.*)$/.exec(s)
  if (sb) return t('Evaluation needs the sandbox (network off) and it is not available here: {reason}', { reason: sb[1]! })
  return fallback(s)
}
