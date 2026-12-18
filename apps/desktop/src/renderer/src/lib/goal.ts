import type { GoalCheckState, HookItem } from '@ode/client'
import type { CheckResult, GoalRecord, GoalRound, PlanExecuteMode, StartGoalBody } from '@ode/server'
import { t, tmap, tn } from '../i18n'
import { localDuration } from './duration'

// pure view logic for Goal mode (the dialog, the goal card and the round rows).

/** the verify turn's verdict tool: its result is shown as a GoalVerdictRow, so the raw call row is hidden */
export const GOAL_VERDICT_TOOL = 'GoalVerdict'

export const GOAL_ROUNDS = { min: 1, max: 6, default: 3 } as const

export type CriterionView = { text: string; status: 'pass' | 'fail' | 'unverified' | 'pending'; evidence?: string; source?: GoalRound['criteria'][number]['source']; /** round of that status */ round?: number }
export type PipView = { round: number; state: 'passed' | 'failed' | 'inconclusive' | 'current' | 'repairing' | 'todo' }
export type GoalTone = 'run' | 'ok' | 'bad' | 'warn' | 'muted'

export interface GoalCardView {
  tone: GoalTone
  label: string
  /** "Round 2 of 3 · verifying" / "Met in round 2" */
  progress: string
  criteria: CriterionView[]
  checks: Array<{ command: string; state: 'pending' | 'running' | 'passed' | 'failed'; detail?: string; hooks?: HookItem[] }>
  pips: PipView[]
  passedCount: number
  running: boolean
  reason?: string
}

const TONE: Record<GoalRecord['status'], GoalTone> = { working: 'run', verifying: 'run', repairing: 'run', passed: 'ok', failed: 'bad', inconclusive: 'warn', stopped: 'muted', error: 'bad' }
export const GOAL_STATUS_LABEL: Record<GoalRecord['status'], string> = tmap({
  working: 'Working',
  verifying: 'Verifying',
  repairing: 'Repairing',
  passed: 'Goal met',
  failed: 'Not met',
  inconclusive: 'Inconclusive',
  stopped: 'Stopped',
  error: 'Error',
})

export const checkDetail = (r?: CheckResult) =>
  !r ? undefined : r.denied ? (r.blockedBy === 'hook' ? t('blocked by a hook') : t('blocked · {why}', { why: r.denied })) : r.timedOut ? t('timed out') : `${t('exit {code}', { code: r.exitCode ?? '?' })} · ${fmtMs(r.durationMs)}`

/** the PreToolUse/PostToolUse runs of a check, as hook chips (the check's own row says what happened) */
export const checkHooks = (r?: CheckResult): HookItem[] | undefined =>
  r?.hooks?.length
    ? r.hooks.map((h) => ({ event: h.event, command: h.command, ...(h.matcher ? { matcher: h.matcher } : {}), outcome: h.outcome, exitCode: h.exitCode, durationMs: h.durationMs, ...(h.message ? { message: h.message } : {}) }))
    : undefined
export const fmtMs = (ms: number) => localDuration(ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s` : `${Math.floor(ms / 60_000)} m ${Math.round((ms % 60_000) / 1000)} s`)

/** Everything the goal card shows, from the goal record and the live check states of the current round. */
export function goalCard(g: GoalRecord, live: GoalCheckState[] = []): GoalCardView {
  const last = g.rounds.at(-1)
  const running = g.status === 'working' || g.status === 'verifying' || g.status === 'repairing'
  const criteria: CriterionView[] = g.criteria.map((text, i) => {
    const c = last?.criteria.find((x) => x.index === i)
    // while a new round verifies, the previous verdict stays visible (dimmed by the card) until the new one lands
    return c ? { text, status: c.status, evidence: c.evidence || undefined, source: c.source, round: last!.round } : { text, status: 'pending' }
  })
  const verifyingNow = g.status === 'verifying'
  const checks = g.checks.map((command) => {
    const l = verifyingNow ? live.find((c) => c.command === command) : undefined
    if (l) return { command, state: l.state, detail: checkDetail(l.result), hooks: checkHooks(l.result) }
    const r = last?.checks.find((c) => c.command === command)
    if (r && !verifyingNow) return { command, state: r.ok ? ('passed' as const) : ('failed' as const), detail: checkDetail(r), hooks: checkHooks(r) }
    return { command, state: 'pending' as const }
  })
  const current = running ? (g.status === 'repairing' ? (last?.round ?? 1) : g.status === 'verifying' ? g.rounds.length + 1 : 0) : 0
  const pips: PipView[] = Array.from({ length: g.maxRounds }, (_, i) => {
    const round = i + 1
    const r = g.rounds.find((x) => x.round === round)
    if (g.status === 'repairing' && round === current) return { round, state: 'repairing' }
    if (r) return { round, state: r.passed ? 'passed' : !r.criteria.some((c) => c.status === 'fail') && r.checks.every((c) => c.ok) ? 'inconclusive' : 'failed' }
    if (round === current) return { round, state: 'current' }
    return { round, state: 'todo' }
  })
  const n = g.maxRounds
  const progress =
    g.status === 'working'
      ? tn(n, 'Working · then up to {n} acceptance round', 'Working · then up to {n} acceptance rounds')
      : g.status === 'verifying'
        ? t('Round {round} of {n} · verifying', { round: current, n })
        : g.status === 'repairing'
          ? t('Round {round} of {n} · repairing {failures}', { round: current, n, failures: failureWord(last) })
          : g.status === 'passed'
            ? t('Met in round {round} of {n}', { round: last?.round ?? 1, n })
            : g.rounds.length
              ? tn(n, '{used} of {n} round used', '{used} of {n} rounds used', { used: g.rounds.length })
              : t('No acceptance round ran')
  return {
    tone: TONE[g.status],
    label: GOAL_STATUS_LABEL[g.status],
    progress,
    criteria,
    checks,
    pips,
    passedCount: criteria.filter((c) => c.status === 'pass').length,
    running,
    ...(g.reason && !running ? { reason: g.reason } : {}),
  }
}

function failureWord(r: GoalRound | undefined): string {
  const n = r ? r.criteria.filter((c) => c.status === 'fail' && c.evidence.trim()).length + r.checks.filter((c) => !c.ok).length : 0
  return tn(n, '{n} failure', '{n} failures')
}

/** one line for a round's verdict row: "2 of 3 criteria · 1 check failed" */
export function verdictLine(r: GoalRound, total: number): { tone: GoalTone; title: string; detail: string } {
  const pass = r.criteria.filter((c) => c.status === 'pass').length
  const fail = r.criteria.filter((c) => c.status === 'fail').length
  const unv = r.criteria.filter((c) => c.status === 'unverified').length
  const badChecks = r.checks.filter((c) => !c.ok).length
  const parts: string[] = []
  if (total) parts.push(t('{pass} of {total} criteria passed', { pass, total }))
  if (fail) parts.push(t('{n} failed', { n: fail }))
  if (unv) parts.push(t('{n} unverified', { n: unv }))
  if (r.checks.length) parts.push(badChecks ? tn(r.checks.length, '{bad} of {n} check failed', '{bad} of {n} checks failed', { bad: badChecks }) : r.checks.length === 1 ? t('check passed') : t('all checks passed'))
  if (r.noVerdict) parts.push(t('no verdict from the agent'))
  const tone: GoalTone = r.passed ? 'ok' : fail || badChecks ? 'bad' : 'warn'
  return { tone, title: t('Round {round} · {result}', { round: r.round, result: r.passed ? t('passed') : fail || badChecks ? t('failed') : t('inconclusive') }), detail: parts.join(' · ') }
}

export interface GoalDraft {
  objective: string
  /** one criterion per line */
  criteria: string
  /** one command per line */
  checks: string
  rounds: number
  mode: PlanExecuteMode
}

export const emptyGoalDraft = (objective = '', mode: PlanExecuteMode = 'acceptEdits'): GoalDraft => ({ objective, criteria: '', checks: '', rounds: GOAL_ROUNDS.default, mode })

/** a draft prefilled from an earlier goal ("Run again") */
export const draftFromGoal = (g: GoalRecord): GoalDraft => ({ objective: g.objective, criteria: g.criteria.join('\n'), checks: g.checks.join('\n'), rounds: g.maxRounds, mode: g.mode })

const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*+]|\d{1,2}[.)]|\[[ xX]?\])\s*/, '').trim())
    .filter(Boolean)

/** validate the dialog: the request body, or what is missing (shown inline, Start stays disabled) */
export function goalRequest(d: GoalDraft): { ok: true; body: StartGoalBody; summary: string } | { ok: false; problem: string } {
  const objective = d.objective.trim()
  const criteria = lines(d.criteria)
  const checks = lines(d.checks)
  if (!objective) return { ok: false, problem: t('Describe the goal') }
  if (!criteria.length && !checks.length) return { ok: false, problem: t('Add at least one acceptance criterion or check command') }
  if (criteria.length > 12) return { ok: false, problem: t('At most 12 criteria') }
  if (checks.length > 4) return { ok: false, problem: t('At most 4 check commands') }
  const rounds = Math.min(GOAL_ROUNDS.max, Math.max(GOAL_ROUNDS.min, Math.round(d.rounds) || GOAL_ROUNDS.default))
  const bits = [criteria.length ? tn(criteria.length, '{n} criterion', '{n} criteria') : '', checks.length ? tn(checks.length, '{n} check', '{n} checks') : '', tn(rounds, '≤ {n} round', '≤ {n} rounds')]
  return { ok: true, body: { objective, criteria, checks, maxRounds: rounds, mode: d.mode }, summary: bits.filter(Boolean).join(' · ') }
}

/** a short goal for the dock strip and the sidebar */
export const goalShort = (g: GoalRecord, max = 60) => {
  const t = g.objective.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** the dialog's default permission mode: the session's (plan mode isn't allowed, so it becomes Accept edits) */
export const goalDefaultMode = (mode?: string): PlanExecuteMode => (mode === 'default' || mode === 'auto' || mode === 'acceptEdits' || mode === 'fullAccess' ? mode : 'acceptEdits')

/** the collapsed line of an earlier goal's card: "3 of 3 criteria passed · checks passed · stopped: reason" */
export function pastGoalSummary(g: GoalRecord): string {
  const last = g.rounds.at(-1)
  const parts: string[] = []
  if (g.criteria.length) {
    const pass = last ? last.criteria.filter((c) => c.status === 'pass').length : 0
    parts.push(t('{pass} of {total} criteria passed', { pass, total: g.criteria.length }))
  }
  if (g.checks.length) {
    const bad = last ? last.checks.filter((c) => !c.ok).length : 0
    parts.push(!last ? tn(g.checks.length, '{n} check not run', '{n} checks not run') : bad ? tn(g.checks.length, '{bad} of {n} check failed', '{bad} of {n} checks failed', { bad }) : g.checks.length === 1 ? t('check passed') : t('all checks passed'))
  }
  if (g.status !== 'passed' && g.reason) parts.push(g.reason)
  return parts.join(' · ') || goalCard(g).progress
}

export interface GoalBadge {
  tone: GoalTone
  /** short chip text: "1/3", "Met", "Not met" */
  text: string
  /** tooltip / accessible name */
  title: string
  running: boolean
}

/** the sidebar chip for a session's latest goal (nothing for an old stopped goal) */
export function goalBadge(g: GoalRecord | undefined): GoalBadge | undefined {
  if (!g) return undefined
  const v = goalCard(g)
  const what = t('Goal: {goal}', { goal: goalShort(g) })
  if (v.running) {
    const round = g.status === 'working' ? 0 : g.status === 'repairing' ? (g.rounds.at(-1)?.round ?? 1) : g.rounds.length + 1
    return { tone: 'run', text: round ? `${round}/${g.maxRounds}` : t('Goal'), title: `${what} — ${v.progress}`, running: true }
  }
  if (g.status === 'passed') return { tone: 'ok', text: t('Met'), title: `${what} — ${v.progress}`, running: false }
  if (g.status === 'failed' || g.status === 'error') return { tone: 'bad', text: t('Not met'), title: `${what} — ${g.reason ?? v.progress}`, running: false }
  if (g.status === 'inconclusive') return { tone: 'warn', text: t('Unsure'), title: `${what} — ${g.reason ?? v.progress}`, running: false }
  return undefined
}

// the latest goal on the folded sidebar rail — a segmented ring around the session's monogram
// (one arc per acceptance round, coloured by that round's result) and a corner glyph once it's decided.

export interface RingArc {
  round: number
  state: PipView['state']
  /** stroke-dasharray / stroke-dashoffset for a circle of radius `r` that starts at 12 o'clock (rotate -90°) */
  dasharray: string
  dashoffset: number
}

export interface RailGoal {
  tone: GoalTone
  running: boolean
  /** corner glyph when the goal is decided */
  glyph?: 'check' | 'x' | '?'
  arcs: RingArc[]
  /** spoken / tooltip part: "goal round 2 of 3, verifying" */
  label: string
}

/** Split a circle of radius `r` into `n` arcs with `gap` px between them (no gap for one arc). */
export function ringArcs(n: number, r: number, gap = 4): Array<{ dasharray: string; dashoffset: number }> {
  const count = Math.max(1, Math.floor(n))
  const c = 2 * Math.PI * r
  const g = count > 1 ? gap : 0
  const step = c / count
  const len = Math.max(0.5, step - g)
  const round2 = (x: number) => Math.round(x * 100) / 100
  return Array.from({ length: count }, (_, i) => ({ dasharray: `${round2(len)} ${round2(c - len)}`, dashoffset: round2(-(i * step + g / 2)) }))
}

const RAIL_GLYPH: Partial<Record<GoalTone, RailGoal['glyph']>> = { ok: 'check', bad: 'x', warn: '?' }

/** Rail view of a session's latest goal; nothing for a stopped goal (same rule as the sidebar chip). */
export function railGoal(g: GoalRecord | undefined, r = 16.5): RailGoal | undefined {
  const b = goalBadge(g)
  if (!g || !b) return undefined
  const v = goalCard(g)
  const geo = ringArcs(g.maxRounds, r)
  const arcs = v.pips.map((p, i) => ({ round: p.round, state: p.state, ...geo[i]! }))
  const progress = v.progress.charAt(0).toLowerCase() + v.progress.slice(1)
  const label = b.running
    ? t('goal {progress}', { progress: progress.replace(' · ', t(', ')) })
    : g.status === 'passed'
      ? t('goal met ({progress})', { progress: progress.replace(/^met /, '') })
      : t('goal {status}', { status: b.text.toLowerCase() }) + (g.reason ? ` — ${clip(g.reason, 120)}` : '')
  return { tone: b.tone, running: b.running, glyph: b.running ? undefined : RAIL_GLYPH[b.tone], arcs, label }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
