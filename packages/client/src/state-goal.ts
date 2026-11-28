// BL-342-p15: goal status / history helpers of the chat state (moved verbatim from state.ts; state.ts re-exports them)
import type { GoalRecord, GoalRound } from '@ode/server'
import type { ChatState } from './state'

/** BL-029b: concrete failures in a round (failed criteria with evidence + failed checks) */
export function goalFailureCount(r: GoalRound | undefined): number {
  if (!r) return 0
  return r.criteria.filter((c) => c.status === 'fail' && c.evidence.trim()).length + r.checks.filter((c) => !c.ok).length
}

export const GOAL_STATUS_LABEL: Record<GoalRecord['status'], string> = {
  working: 'Working',
  verifying: 'Verifying',
  repairing: 'Repairing',
  passed: 'Goal met',
  failed: 'Not met',
  inconclusive: 'Inconclusive',
  stopped: 'Stopped',
  error: 'Error',
}

/** the goal history after `prev` is replaced (oldest first, capped like the server's meta.pastGoals) */
export function withPastGoal(past: GoalRecord[] | undefined, prev: GoalRecord, max = 20): GoalRecord[] {
  return [...(past ?? []).filter((g) => g.id !== prev.id), prev].slice(-max)
}

/** a goal of this session by id: the current one or an earlier one */
export const goalById = (st: Pick<ChatState, 'goal' | 'pastGoals'>, id: string): GoalRecord | undefined => (st.goal?.id === id ? st.goal : st.pastGoals?.find((g) => g.id === id))

export const goalRunning = (g: GoalRecord | undefined) => !!g && (g.status === 'working' || g.status === 'verifying' || g.status === 'repairing')
