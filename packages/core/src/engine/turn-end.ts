// BL-340e (P0 kernel): the end of a model step without tool calls, moved verbatim out of loop.ts `turn()` (no behavior
// change). A steer that arrived while the model answered keeps the turn going; a Stop hook can ask for more work (at
// most MAX_STOP_CONTINUES times, its reason goes to the model as a hidden user message); in plan mode without
// PresentPlan a final answer that reads like a plan is saved as the plan; otherwise the turn is done.
import type { AgentEvent } from '../events'
import type { HookDecision, HookRunner } from '../hooks'
import { looksLikePlan, planTitleFrom, type PlanRecord } from '../plan/document'
import { REWIND_NOTE_TAG } from '../session/checkpoints'
import type { SessionStore } from '../session/store'
import type { HookOpts } from './turn-start'

/** a Stop hook can keep a turn going at most this many times */
export const MAX_STOP_CONTINUES = 3
export interface TurnEndDeps {
  id: string
  store: SessionStore
  hooks: HookRunner
  hookEvents: (d: HookDecision, blockedEffect?: Extract<AgentEvent, { type: 'hook.result' }>['effect']) => Generator<AgentEvent>
  maxSteps: number
  /** steering messages are waiting */
  steersPending: () => boolean
  planOn: () => boolean
  /** a plan was saved during the running turn */
  planSaved: () => boolean
  writePlan: (title: string, markdown: string, source: PlanRecord['source'], index: number) => { record: PlanRecord; document: string } | { error: string }
}

export function createTurnEnd({ id, store, hooks, hookEvents, maxSteps, steersPending, planOn, planSaved, writePlan }: TurnEndDeps) {
  /** the model answered without tool calls: 'continue' = run another step, 'end' = the turn ended (its `done` was yielded) */
  return async function* endTurn(
    textOut: string,
    step: number,
    signal: AbortSignal | undefined,
    hookOpts: HookOpts,
    state: { stopContinues: number },
  ): AsyncGenerator<AgentEvent, 'continue' | 'end'> {
    if (steersPending() && !signal?.aborted && step < maxSteps) return 'continue'
    if (hooks.has('Stop') && !signal?.aborted) {
      const d = await hooks.run('Stop', { stop_hook_active: state.stopContinues > 0, last_assistant_message: textOut }, hookOpts())
      const canContinue = state.stopContinues < MAX_STOP_CONTINUES && step < maxSteps && !d.stop
      yield* hookEvents(d, d.stop ? 'stopped' : canContinue ? 'continued' : undefined)
      if (signal?.aborted) return (yield { type: 'done', reason: 'aborted' }, 'end')
      if (d.blocked && canContinue) {
        // the hook said "not done yet": its reason goes to the model as a hidden user message
        state.stopContinues++
        store.append(id, {
          role: 'user',
          content: [{ type: 'text', text: `<${REWIND_NOTE_TAG}>A Stop hook asked you to keep working before you finish:\n${d.reason}</${REWIND_NOTE_TAG}>` }],
        })
        return 'continue'
      }
    }
    // plan mode without PresentPlan: a final answer that reads like a plan is saved as the plan
    if (planOn() && !planSaved() && textOut && looksLikePlan(textOut)) {
      const index = store.get(id)!.messages.length - 1
      const r = writePlan(planTitleFrom(textOut), textOut, 'answer', index)
      if ('record' in r) yield { type: 'plan.saved', plan: r.record, document: r.document }
    }
    return (yield { type: 'done', reason: 'stop' }, 'end')
  }
}
