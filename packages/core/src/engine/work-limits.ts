import type { TaskLimits } from '../agents/task'

export const SHORT_TASKS = 8
export const LONG_TASKS = 16
export const MAX_REVIEWS = 3
export const LONG_REVIEWS = 8

/** The task budget includes the final review. A deployment's explicit
 * maxPerTurn constrains both modes unless it also supplies a sustained cap. */
export function workBudget(long: boolean, limits?: Partial<TaskLimits>) {
  const ceiling = long ? LONG_TASKS : SHORT_TASKS
  const cap = (long ? limits?.maxSustained : undefined) ?? limits?.maxPerTurn ?? ceiling
  return Number.isSafeInteger(cap) && cap > 0 ? Math.min(ceiling, cap) : 0
}
