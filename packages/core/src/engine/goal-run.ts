// Goal mode (work → checks + verify → repair).
import { verificationLog } from '../goal/observations'
import type { AgentEvent } from '../events'
import { deniedCheck, GOAL_DONE_STATUSES, goalBrief, goalCheckToolId, goalDenialMessage, hookBlockedCheck, hookBlockReason, judgeRound, newGoalRecord, nextStep, normalizeGoal, repairMessage, runCheck, verifyMessage, withPastGoal, type CheckResult, type GoalRecord, type GoalSpec, type GoalVerdictInput } from '../goal'
import type { HookDecision, HookRunner, HookRun } from '../hooks'
import type { PermissionAuditEntry } from '../permission/audit'
import type { PermissionEngine, PermissionMode } from '../permission/engine'
import type { PlanExecuteMode } from '../plan/document'
import type { SessionStore } from '../session/store'
import type { SendOptions, SessionOptions } from './types'

/** shared with the tool executor: GoalVerdict is offered while `verifying`; the model's verdict lands in `verdict` */
export interface GoalState {
  verifying: boolean
  verdict: GoalVerdictInput | undefined
}

export interface GoalDeps {
  o: SessionOptions
  id: string
  store: SessionStore
  permissions: PermissionEngine
  hooks: HookRunner
  hookEvents: (d: HookDecision, blockedEffect?: Extract<AgentEvent, { type: 'hook.result' }>['effect']) => Generator<AgentEvent>
  audit: (e: Omit<PermissionAuditEntry, 'at' | 'sessionId' | 'mode' | 'agent'>) => void
  send: (text: string, opts?: SendOptions) => AsyncGenerator<AgentEvent>
  setMode: (mode: PermissionMode) => void
  isRunning: () => boolean
  rebuildPrompt: () => void
  state: GoalState
}

export function createGoalRunner({ o, id, store, permissions, hooks, hookEvents, audit, send, setMode, isRunning, rebuildPrompt, state }: GoalDeps) {
    /** goal check commands the permission deny rules refuse (checked as a Bash call; no prompt either way) */
    function goalCheckDenials(checks: string[]): Array<{ command: string; reason: string }> {
      const out: Array<{ command: string; reason: string }> = []
      for (const command of checks) {
        // goal checks run in cmd.exe on Windows (goal/index.ts), /bin/sh elsewhere
        const reason = permissions.denyReason({ tool: 'Bash', kind: 'exec', command }, { shell: process.platform === 'win32' ? 'cmd' : 'bash' })
        if (reason) out.push({ command, reason })
      }
      return out
    }

    /** the payload a goal check gives the PreToolUse/PostToolUse hooks: the same shape as a Bash tool call */
    const checkToolInput = (command: string) => ({ command, description: 'Goal acceptance check' })

    async function goalCheckHookBlocks(checks: string[], opts: { signal?: AbortSignal } = {}): Promise<Array<{ command: string; reason: string; by: 'hook' }>> {
      if (!hooks.has('PreToolUse')) return []
      const out: Array<{ command: string; reason: string; by: 'hook' }> = []
      for (const [i, command] of checks.entries()) {
        const toolCallId = goalCheckToolId(0, i)
        const d = await hooks.run('PreToolUse', { tool_name: 'Bash', tool_input: checkToolInput(command), tool_use_id: toolCallId }, { subject: 'Bash', toolCallId, signal: opts.signal, permissionMode: permissions.mode })
        if (d.blocked || d.stop) out.push({ command, reason: hookBlockReason(d.reason ?? d.stop), by: 'hook' })
      }
      return out
    }

    /**
     * one check as a Bash call: deny rules, then PreToolUse hooks (a block = not run), the command, then
     * PostToolUse hooks with its output (a block can't undo it; its reason goes to the verify turn as feedback).
     */
    async function* goalCheck(command: string, round: number, index: number, signal?: AbortSignal): AsyncGenerator<AgentEvent, CheckResult> {
      const denied = goalCheckDenials([command])[0]
      if (denied) return deniedCheck(command, denied.reason)
      const toolCallId = goalCheckToolId(round, index)
      const hookOpts = { subject: 'Bash', toolCallId, signal, permissionMode: permissions.mode }
      const runs: HookRun[] = []
      if (hooks.has('PreToolUse')) {
        const d = await hooks.run('PreToolUse', { tool_name: 'Bash', tool_input: checkToolInput(command), tool_use_id: toolCallId }, hookOpts)
        runs.push(...d.runs)
        yield* hookEvents(d, 'blocked_tool')
        if (d.blocked || d.stop) {
          const res = hookBlockedCheck(command, d.reason ?? d.stop, runs)
          audit({ toolCallId, tool: 'Bash', kind: 'exec', subject: command, outcome: 'denied', by: 'hook', reason: 'goal check blocked by a PreToolUse hook', ...(d.reason ? { message: d.reason } : {}) })
          return res
        }
      }
      if (signal?.aborted) return { command, exitCode: null, ok: false, output: '', durationMs: 0 }
      const res: CheckResult = await runCheck(command, o.cwd, signal)
      if (hooks.has('PostToolUse') && !signal?.aborted) {
        const d = await hooks.run(
          'PostToolUse',
          { tool_name: 'Bash', tool_input: checkToolInput(command), tool_use_id: toolCallId, tool_response: { output: res.output, exitCode: res.exitCode, ...(res.timedOut ? { timedOut: true } : {}) } },
          hookOpts,
        )
        runs.push(...d.runs)
        yield* hookEvents(d, 'feedback')
        const feedback = [d.blocked ? d.reason : undefined, d.context].filter(Boolean).join('\n')
        if (feedback) res.hookFeedback = feedback.slice(0, 2_000)
      }
      if (runs.length) res.hooks = runs
      return res
    }

    /** work → (checks + verify → repair)×N; inner turns' `done` events are folded into one */
    async function* runGoal(spec: GoalSpec, opts: { mode?: PlanExecuteMode; signal?: AbortSignal; hooksChecked?: boolean } = {}): AsyncGenerator<AgentEvent> {
      if (isRunning()) throw new Error('a turn is already running in this session')
      const clean = normalizeGoal(spec)
      const mode = opts.mode ?? (permissions.requestedMode as PlanExecuteMode)
      if ((mode as string) === 'plan') throw new Error('goal mode needs a mode that can edit files (not plan mode)')
      const refused = goalCheckDenials(clean.checks)
      if (refused.length) throw new Error(goalDenialMessage(refused))
      if (!opts.hooksChecked) {
        const blocked = await goalCheckHookBlocks(clean.checks, { signal: opts.signal })
        if (blocked.length) throw new Error(goalDenialMessage(blocked))
      }
      const signal = opts.signal
      if (mode !== permissions.requestedMode) setMode(mode)
      let goal = newGoalRecord(clean, mode)
      // the goal this one replaces moves to the session's goal history (its transcript card stays)
      const before = store.get(id)?.meta
      if (before?.goal) store.updateMeta(id, { pastGoals: withPastGoal(before.pastGoals, before.goal) })
      const save = (patch: Partial<GoalRecord>) => {
        goal = { ...goal, ...patch }
        store.updateMeta(id, { goal, mode })
        return goal
      }
      save({})
      yield { type: 'goal.started', goal }
      /** run one inner turn; its `done` is swallowed and returned */
      async function* inner(text: string, context: string, observe?: (event: AgentEvent) => void): AsyncGenerator<AgentEvent, Extract<AgentEvent, { type: 'done' }>['reason']> {
        let reason: Extract<AgentEvent, { type: 'done' }>['reason'] = 'error'
        for await (const e of send(text, { signal, context: [context], remember: false })) {
          observe?.(e)
          if (e.type === 'done') reason = e.reason
          else yield e
        }
        return reason
      }
      const finish = function* (status: GoalRecord['status'], reason: string, done: Extract<AgentEvent, { type: 'done' }>['reason']): Generator<AgentEvent> {
        yield { type: 'goal.finished', goal: save({ status, reason, finishedAt: new Date().toISOString() }) }
        yield { type: 'done', reason: done }
      }
      const interrupted = (r: Extract<AgentEvent, { type: 'done' }>['reason']) => r !== 'stop' && r !== 'max_steps'
      const stoppedBy = (r: Extract<AgentEvent, { type: 'done' }>['reason']) =>
        r === 'aborted' ? 'Stopped by the user.' : r === 'blocked' ? 'A hook blocked the prompt.' : r === 'loop' ? 'The loop guard stopped a repeating tool call.' : 'The turn failed.'
      try {
        const r0 = yield* inner(clean.objective, goalBrief(goal))
        if (interrupted(r0)) return yield* finish(r0 === 'aborted' ? 'stopped' : 'error', stoppedBy(r0), r0)
        for (let round = 1; round <= goal.maxRounds; round++) {
          yield { type: 'goal.phase', goal: save({ status: 'verifying' }), round, phase: 'verifying' }
          const checks: CheckResult[] = []
          for (const [ci, c] of goal.checks.entries()) {
            if (signal?.aborted) break
            yield { type: 'goal.check', round, command: c, state: 'running' }
            // no approval prompt (the user wrote the check), but deny rules and PreToolUse/PostToolUse hooks apply
            const res = yield* goalCheck(c, round, ci, signal)
            checks.push(res)
            yield { type: 'goal.check', round, command: c, state: res.ok ? 'passed' : 'failed', result: res }
          }
          if (signal?.aborted) return yield* finish('stopped', stoppedBy('aborted'), 'aborted')
          let r: Extract<AgentEvent, { type: 'done' }>['reason'] = 'stop'
          state.verdict = undefined
          const log = verificationLog()
          // a refused check ends the run without a verify turn (nothing the agent can repair)
          if (goal.criteria.length && !checks.some((c) => c.denied)) {
            const v = verifyMessage(goal, round, checks)
            state.verifying = true
            rebuildPrompt()
            try {
              r = yield* inner(v.text, v.context, log.observe)
            } finally {
              state.verifying = false
              rebuildPrompt()
            }
            if (interrupted(r)) return yield* finish(r === 'aborted' ? 'stopped' : 'error', stoppedBy(r), r)
          }
          const result = judgeRound(goal, round, state.verdict, checks, new Date(), log.atVerdict())
          state.verdict = undefined
          save({ rounds: [...goal.rounds, result] })
          yield { type: 'goal.verdict', goal, round: result }
          const next = nextStep(goal, result)
          if (next.done) return yield* finish(next.status, next.reason, 'stop')
          const m = repairMessage(goal, round, next.failures)
          yield { type: 'goal.phase', goal: save({ status: 'repairing' }), round, phase: 'repairing' }
          r = yield* inner(m.text, m.context)
          if (interrupted(r)) return yield* finish(r === 'aborted' ? 'stopped' : 'error', stoppedBy(r), r)
        }
        // not reached: nextStep ends the run at maxRounds
        return yield* finish('failed', 'Out of rounds.', 'stop')
      } catch (e) {
        if (!GOAL_DONE_STATUSES.includes(goal.status)) yield { type: 'goal.finished', goal: save({ status: 'error', reason: (e as Error)?.message ?? String(e), finishedAt: new Date().toISOString() }) }
        throw e
      }
    }

  return { goalCheckDenials, goalCheckHookBlocks, runGoal }
}
