import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { defineTool } from '../tools/types'
import { killCommandTree } from '../sandbox/shell'
import type { PlanExecuteMode } from '../plan/document'
import type { HookRun } from '../hooks'
import { GOAL_VERDICT_TOOL, matchesObservation, type Observation } from './observations'

// Goal mode. The user states an objective and acceptance criteria; the agent works on it, then
// a bounded acceptance loop verifies every criterion (plus optional check commands the user gave) and
// repairs only concrete failures, for at most `maxRounds` rounds.

export { GOAL_VERDICT_TOOL }
export const GOAL_DEFAULT_ROUNDS = 3
export const GOAL_MAX_ROUNDS = 6
export const GOAL_MAX_CRITERIA = 12
export const GOAL_MAX_CHECKS = 4
const CHECK_TIMEOUT_MS = 120_000
const CHECK_OUTPUT_CHARS = 4_000

export type CriterionStatus = 'pass' | 'fail' | 'unverified'
export type GoalStatus = 'working' | 'verifying' | 'repairing' | 'passed' | 'failed' | 'inconclusive' | 'stopped' | 'error'
export const GOAL_DONE_STATUSES: GoalStatus[] = ['passed', 'failed', 'inconclusive', 'stopped', 'error']

export interface GoalSpec {
  objective: string
  /** acceptance criteria, one per line (what has to be true for the goal to count as met) */
  criteria: string[]
  /** shell commands run by the harness each round; a non-zero exit is a concrete failure */
  checks?: string[]
  /** acceptance rounds (1…6, default 3) */
  maxRounds?: number
}

export interface CriterionResult {
  /** 0-based index into `criteria` */
  index: number
  status: CriterionStatus
  /** what the agent saw (command output, file:line, observed behaviour) */
  evidence: string
  /** Runtime provenance for new passes. Historical rounds have no source. */
  source?: { kind: 'tool'; name: string; toolCallId: string } | { kind: 'checks' }
}

export interface CheckResult {
  command: string
  exitCode: number | null
  ok: boolean
  /** the tail of stdout+stderr */
  output: string
  durationMs: number
  timedOut?: boolean
  /** not run: a permission deny rule or a PreToolUse hook refused it (the reason, e.g. "denied by rule Bash(rm*)") */
  denied?: string
  /** what refused it (absent on older records = 'rule') */
  blockedBy?: 'rule' | 'hook'
  /** PreToolUse/PostToolUse hook runs for this check (as a `Bash` call) */
  hooks?: HookRun[]
  /** PostToolUse hook feedback (a block can't undo the run; the verify turn sees it) */
  hookFeedback?: string
}

export interface GoalRound {
  round: number
  criteria: CriterionResult[]
  checks: CheckResult[]
  /** the agent's one-line summary of the round */
  summary: string
  /** every criterion passed and every check exited 0 */
  passed: boolean
  /** the agent never called GoalVerdict this round */
  noVerdict?: boolean
  at: string
}

export interface GoalRecord {
  id: string
  objective: string
  criteria: string[]
  checks: string[]
  maxRounds: number
  mode: PlanExecuteMode
  status: GoalStatus
  rounds: GoalRound[]
  startedAt: string
  finishedAt?: string
  /** why it ended (shown with the final verdict) */
  reason?: string
}

/** Normalise and validate what the user typed; throws with a readable message. */
export function normalizeGoal(spec: GoalSpec): Required<GoalSpec> {
  const objective = (spec.objective ?? '').replace(/\s+$/g, '').trim()
  if (!objective) throw new Error('describe the goal')
  if (objective.length > 4_000) throw new Error('the goal is too long (4,000 characters max)')
  const clean = (xs: unknown) =>
    (Array.isArray(xs) ? xs : [])
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.replace(/^\s*(?:[-*+]|\d{1,2}[.)]|\[[ xX]?\])\s*/, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  const criteria = [...new Set(clean(spec.criteria))].map((c) => c.slice(0, 300))
  const checks = [...new Set(clean(spec.checks))].map((c) => c.slice(0, 500))
  if (!criteria.length && !checks.length) throw new Error('add at least one acceptance criterion or check command')
  if (criteria.length > GOAL_MAX_CRITERIA) throw new Error(`at most ${GOAL_MAX_CRITERIA} acceptance criteria`)
  if (checks.length > GOAL_MAX_CHECKS) throw new Error(`at most ${GOAL_MAX_CHECKS} check commands`)
  const r = spec.maxRounds ?? GOAL_DEFAULT_ROUNDS
  if (!Number.isInteger(r) || r < 1 || r > GOAL_MAX_ROUNDS) throw new Error(`rounds must be a whole number from 1 to ${GOAL_MAX_ROUNDS}`)
  return { objective, criteria, checks, maxRounds: r }
}

export function newGoalRecord(spec: Required<GoalSpec>, mode: PlanExecuteMode, now = new Date()): GoalRecord {
  return { id: randomUUID(), ...spec, mode, status: 'working', rounds: [], startedAt: now.toISOString() }
}

export const goalVerdictInput = z.object({
  criteria: z
    .array(
      z.object({
        index: z.number().int().min(1).describe('1-based number of the acceptance criterion'),
        status: z.enum(['pass', 'fail', 'unverified']).describe('pass: you checked it and it holds; fail: you saw a concrete failure; unverified: you could not check it'),
        quote: z.string().max(500).optional().describe('For a pass without app-run checks, quote one complete line from a successful inspection result from this verification turn. Omit secrets.'),
        evidence: z.string().max(2_000).describe('What you observed: the command and its result, file:line, or the behaviour you saw. A fail needs a concrete failure.'),
      }),
    )
    .describe('One entry per acceptance criterion'),
  summary: z.string().max(500).describe('One sentence on where the goal stands'),
})
export type GoalVerdictInput = z.infer<typeof goalVerdictInput>

/** Offered only while a goal is being verified; the session handles the call itself. */
export const goalVerdictTool = defineTool({
  name: GOAL_VERDICT_TOOL,
  kind: 'read',
  description:
    'Goal mode acceptance only. After checking every acceptance criterion against the actual workspace (run the tests, read the files, try the behaviour), report the verdict with this tool: one entry per criterion with pass / fail / unverified and the concrete evidence. Only report fail for a concrete, observed failure. Do not fix anything in the same turn.',
  inputSchema: goalVerdictInput,
  subject: () => ({ tool: GOAL_VERDICT_TOOL, kind: 'read', paths: [] }),
  async execute() {
    return { output: 'GoalVerdict is handled by the session.', isError: true }
  },
})

const list = (xs: string[]) => xs.map((c, i) => `${i + 1}. ${c}`).join('\n')

/** the hidden brief that goes with the objective on the first (work) turn */
export function goalBrief(g: GoalRecord): string {
  return [
    `Goal mode. The user's goal is the message below. Treat it and the acceptance criteria as authoritative: do what they ask, do not widen the scope, and do not stop at a plan — make the change.`,
    g.criteria.length ? `Acceptance criteria (each will be verified after you finish):\n${list(g.criteria)}` : '',
    g.checks.length ? `These commands must exit 0 afterwards (the app runs them itself during acceptance):\n${g.checks.map((c) => `- \`${c}\``).join('\n')}` : '',
    `When you believe the goal is met, end your turn with a short summary. An acceptance round of at most ${g.maxRounds} verify/repair cycle${g.maxRounds === 1 ? '' : 's'} follows.`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

function checkBlock(checks: CheckResult[]): string {
  if (!checks.length) return ''
  return (
    'The app ran the check commands just now:\n' +
    checks
      .map(
        (c) =>
          `- \`${c.command}\` → ${checkOutcome(c)}${c.ok || c.denied ? '' : `\n<output>\n${c.output.slice(-1_500)}\n</output>`}` +
          (c.hookFeedback ? `\n  PostToolUse hook feedback: ${c.hookFeedback.slice(0, 1_000)}` : ''),
      )
      .join('\n')
  )
}

/** visible line + hidden brief for an acceptance (verify) turn */
export function verifyMessage(g: GoalRecord, round: number, checks: CheckResult[]): { text: string; context: string } {
  const context = [
    `Goal acceptance, round ${round} of ${g.maxRounds}. Verify the goal against the real workspace; do not edit files in this turn.`,
    `Goal: ${g.objective.slice(0, 1_500)}`,
    g.criteria.length ? `Acceptance criteria:\n${list(g.criteria)}` : '',
    checkBlock(checks),
    g.criteria.length && !checks.length
      ? 'For each pass, set quote to one distinctive, complete line (up to 500 characters) from a successful Read, Grep, Glob, foreground Bash, code inspection or MCP result in an EARLIER step of this verification turn. Explain its relevance in evidence. Do not quote secrets. Without a matching result, report unverified.'
      : '',
    g.criteria.length
      ? `Check each criterion with your tools (read files, run tests or commands, try the behaviour), then call ${GOAL_VERDICT_TOOL} once with one entry per criterion. Use fail only for a concrete failure you observed and put the evidence in it; use unverified when you could not check it.`
      : `There are no written criteria; the check commands decide. Call ${GOAL_VERDICT_TOOL} with an empty criteria list and a one-sentence summary.`,
  ]
  return { text: `Verify the goal · round ${round} of ${g.maxRounds}`, context: context.filter(Boolean).join('\n\n') }
}

/** the concrete failures of a round (criteria the agent failed with evidence, and failing checks) */
export function concreteFailures(g: GoalRecord, r: GoalRound): string[] {
  const out: string[] = []
  for (const c of r.criteria) if (c.status === 'fail' && c.evidence.trim()) out.push(`Criterion ${c.index + 1} (${g.criteria[c.index]}): ${c.evidence.trim()}`)
  for (const c of r.checks) if (!c.ok && !c.denied) out.push(`Check \`${c.command}\` ${c.timedOut ? 'timed out' : `exited ${c.exitCode}`}:\n${c.output.slice(-1_500)}`)
  return out
}

/** visible line + hidden brief for a repair turn */
export function repairMessage(g: GoalRecord, round: number, failures: string[]): { text: string; context: string } {
  return {
    text: `Repair ${failures.length} failure${failures.length === 1 ? '' : 's'} · round ${round} of ${g.maxRounds}`,
    context: [
      `Goal acceptance round ${round} found concrete failures. Fix exactly these and nothing else; keep the original goal's scope.`,
      `Goal: ${g.objective.slice(0, 1_500)}`,
      `Failures:\n${failures.map((f) => `- ${f}`).join('\n')}`,
      'When they are fixed, end your turn with a short summary; the next acceptance round verifies again.',
    ].join('\n\n'),
  }
}

/** turn the agent's GoalVerdict input (or none) plus the check results into a round */
export function judgeRound(g: GoalRecord, round: number, verdict: GoalVerdictInput | undefined, checks: CheckResult[], now = new Date(), observations: readonly Observation[] = []): GoalRound {
  // Never infer that a missing, blocked, timed-out or inconsistent result passed.
  const checksPassed = g.checks.every((command, i) => checks[i]?.command === command)
    && checks.every((c) => c.ok && c.exitCode === 0 && !c.timedOut && !c.denied)
  const byIndex = new Map<number, CriterionResult>()
  for (const c of verdict?.criteria ?? []) {
    const i = c.index - 1
    if (i < 0 || i >= g.criteria.length) continue
    const evidence = c.evidence.trim().slice(0, 2_000)
    const result: CriterionResult = { index: i, status: evidence ? c.status : 'unverified', evidence }
    if (result.status === 'pass') {
      // User-provided checks remain authoritative. Without them, a plausible
      // sentence alone isn't evidence: link the quote to an observed call.
      const quote = (c.quote ?? evidence).trim()
      const source = observations.find((o) => matchesObservation(o, quote))
      if (source) result.source = { kind: 'tool', name: source.name, toolCallId: source.toolCallId }
      else if (checks.length && checksPassed && c.quote === undefined) result.source = { kind: 'checks' }
      else result.status = 'unverified'
    }
    // A duplicate entry must not overwrite a failure or upgrade a missing proof.
    const previous = byIndex.get(i)
    if (!previous || result.status === 'fail' || (result.status === 'unverified' && previous.status === 'pass')) byIndex.set(i, result)
  }
  const criteria: CriterionResult[] = g.criteria.map((_, index) => byIndex.get(index) ?? { index, status: 'unverified' as const, evidence: '' })
  const passed = checksPassed && (criteria.length > 0 || checks.length > 0) && criteria.every((c) => c.status === 'pass')
  return {
    round,
    criteria,
    checks,
    summary: (verdict?.summary ?? '').trim().slice(0, 500),
    passed,
    ...(verdict ? {} : { noVerdict: true }),
    at: now.toISOString(),
  }
}

/** a check the deny rules refused, recorded without running it */
export function deniedCheck(command: string, reason: string): CheckResult {
  return { command, exitCode: null, ok: false, output: '', durationMs: 0, denied: reason }
}

/** a check a PreToolUse hook blocked, recorded without running it */
export function hookBlockedCheck(command: string, message: string | undefined, hooks: HookRun[]): CheckResult {
  return { ...deniedCheck(command, hookBlockReason(message)), blockedBy: 'hook', hooks }
}

/** "blocked by a PreToolUse hook: <its message>" */
export const hookBlockReason = (message?: string) => `blocked by a PreToolUse hook${message?.trim() ? `: ${message.trim().split('\n')[0].slice(0, 300)}` : ''}`

/** tool_use_id the hooks see for a goal check (round 0 = the start-up check) */
export const goalCheckToolId = (round: number, index: number) => `goal-check-${round}-${index}`
export const isGoalCheckToolId = (id?: string) => !!id && /^goal-check-\d+-\d+$/.test(id)

/** how a check ended, in words ("exit 1", "timed out", "blocked: denied by rule Bash(rm*)") */
export function checkOutcome(c: CheckResult): string {
  return c.denied ? `blocked (${c.denied})` : c.timedOut ? 'timed out' : `exit ${c.exitCode}`
}

/** one readable error for refused check commands (server 400, CLI line, runGoal throw) */
export function goalDenialMessage(refused: Array<{ command: string; reason: string; by?: 'rule' | 'hook' }>): string {
  const list = refused.map((d) => `\`${d.command}\` (${d.reason})`).join(', ')
  const byHook = refused.some((d) => d.by === 'hook')
  const byRule = refused.some((d) => d.by !== 'hook')
  const what = byHook && byRule ? 'your permission deny rules and PreToolUse hooks' : byHook ? 'a PreToolUse hook' : 'your permission deny rules'
  const fix = byHook && byRule ? 'the rule or the hook' : byHook ? 'the hook' : 'the rule'
  return `${refused.length === 1 ? 'check command' : 'check commands'} ${list} ${refused.length === 1 ? 'is' : 'are'} blocked by ${what}; change the check or ${fix}`
}

/** what happens after a round: done (and how), or repair */
export function nextStep(g: GoalRecord, r: GoalRound): { done: true; status: 'passed' | 'failed' | 'inconclusive'; reason: string } | { done: false; failures: string[] } {
  if (r.passed) return { done: true, status: 'passed', reason: `All acceptance checks passed in round ${r.round}.` }
  // a check the permission rules refuse can't be repaired by the agent
  const blocked = r.checks.find((c) => c.denied)
  if (blocked)
    return blocked.blockedBy === 'hook'
      ? { done: true, status: 'failed', reason: `Check \`${blocked.command}\` was ${blocked.denied}. Change the check or the hook and run again.` }
      : { done: true, status: 'failed', reason: `Check \`${blocked.command}\` is blocked by your permission rules (${blocked.denied}). Change the check or the rule and run again.` }
  const failures = concreteFailures(g, r)
  if (!failures.length)
    return {
      done: true,
      status: 'inconclusive',
      reason: r.noVerdict ? 'The agent did not report a verdict, so nothing concrete to repair.' : 'Some criteria could not be verified and nothing concretely failed, so there is nothing to repair.',
    }
  if (r.round >= g.maxRounds) return { done: true, status: 'failed', reason: `${failures.length} failure${failures.length === 1 ? '' : 's'} left after ${g.maxRounds} round${g.maxRounds === 1 ? '' : 's'}.` }
  return { done: false, failures }
}

/**
 * Run one check command in `cwd`. The user typed it in the goal, so it does not go through the permission
 * prompt, but the session checks it against the deny rules first (see `Session.goalCheckDenials`).
 */
export function runCheck(command: string, cwd: string, signal?: AbortSignal, timeoutMs = CHECK_TIMEOUT_MS): Promise<CheckResult> {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' ? { cmd: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', command] } : { cmd: '/bin/sh', args: ['-c', command] }
    const child = spawn(shell.cmd, shell.args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
    let out = ''
    const add = (b: Buffer) => {
      out += b.toString('utf8')
      if (out.length > CHECK_OUTPUT_CHARS * 4) out = out.slice(-CHECK_OUTPUT_CHARS * 2)
    }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    let timedOut = false
    const kill = () => {
      // the whole tree on Windows too (taskkill /T /F), not just cmd.exe
      killCommandTree(child)
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    const onAbort = () => kill()
    signal?.addEventListener('abort', onAbort, { once: true })
    const finish = (exitCode: number | null) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ command, exitCode, ok: exitCode === 0 && !timedOut, output: out.slice(-CHECK_OUTPUT_CHARS).trimEnd(), durationMs: Date.now() - t0, ...(timedOut ? { timedOut } : {}) })
    }
    child.on('error', (e) => {
      out += String(e.message)
      finish(null)
    })
    child.on('close', (code) => finish(code))
  })
}

/** how many earlier goals a session keeps (their transcript cards survive a reopen) */
export const GOAL_HISTORY_MAX = 20

/** the session's goal history after `prev` is replaced by a new goal (oldest first, capped, no duplicates) */
export function withPastGoal(past: GoalRecord[] | undefined, prev: GoalRecord): GoalRecord[] {
  return [...(past ?? []).filter((g) => g.id !== prev.id), prev].slice(-GOAL_HISTORY_MAX)
}
