import type { SplitTaskState } from '@ode/core'

export const roles = {
  propose: ['主张', 'Proposal', 'blue'], challenge: ['质疑', 'Challenge', 'orange'],
  resolve: ['复查', 'Recheck', 'lilac'], audit: ['验收', 'Audit', 'green'],
} as const
export const decisions = {
  support: ['支持', 'Supported'], object: ['提出异议', 'Objection'],
  resolved: ['异议已解决', 'Resolved'], revise: ['退回修订', 'Revision needed'],
  accept: ['通过', 'Accepted'], block: ['未通过', 'Blocked'],
} as const

export function councilRole(task?: SplitTaskState) {
  const role = task?.council
  return role && Object.hasOwn(roles, role) ? role : undefined
}

// Never infer a verdict from text, a partial stream or a completed tool call.
export function decision(task: SplitTaskState) {
  if (!councilRole(task)) return
  const verdict = task.verdict
  if (verdict === 'block') return verdict
  if (task.status !== 'done') return
  if (task.council === 'audit' && verdict === 'revise') return verdict
  if (task.superseded) return
  if (task.council === 'audit') return verdict === 'accept' ? verdict : undefined
  if (task.council === 'resolve') return verdict === 'resolved' ? verdict : undefined
  return verdict === 'support' || verdict === 'object' ? verdict : undefined
}

export function councilTone(task: SplitTaskState) {
  const role = councilRole(task)
  return role && roles[role][2]
}
