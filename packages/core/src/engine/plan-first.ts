import { todoSnapshot } from '../session/todo-history'

export const PLAN_OPENING = [
  'For this turn the user chose to plan first and then work. Start with exactly one TodoWrite tool call and no other action.',
  'Write 2 to 8 distinct, concrete steps in the user’s language, each under 200 characters. The first must be in_progress, all others pending.',
  'Include a way to check the result. Do not claim anything is already done. No prose before this tool call.',
].join(' ')

export const PLAN_EXECUTION = [
  'Work through this turn’s task list within the original request and existing permissions. Adapt to corrections.',
  'Update the full list with TodoWrite after meaningful progress. Keep a single active step and leave blocked work open.',
  'Check the result against the request before closing the last step. A checklist is not evidence. Report missing permissions or unresolved work honestly.',
].join(' ')

/** Enforce the first-step boundary locally even if a provider ignores its tool list. */
export function validOpening(calls: readonly { toolName: string; input: unknown }[]) {
  if (calls.length !== 1 || calls[0]?.toolName !== 'TodoWrite') return false
  const rows = todoSnapshot(calls[0].input)
  if (!rows || rows.length < 2 || rows.length > 8) return false
  const names = new Set(rows.map((row) => row.content.trim().toLowerCase()))
  return names.size === rows.length && rows.every((row, i) => row.content.trim() && row.content.length <= 200 &&
    row.status === (i === 0 ? 'in_progress' : 'pending'))
}
