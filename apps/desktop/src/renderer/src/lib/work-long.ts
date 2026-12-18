import type { ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import type { AgentRow } from './agents'
import { teamOutput } from './split-retries'

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function taskLimit(long: boolean) {
  return long ? 16 : 8
}

/** Opt-in comes from this turn. A large number of tasks is not an opt-in. */
export function extendedRun(item: ToolItem, tasks: SplitTaskState[]) {
  if (item.name !== 'WorkTeam' || item.status === 'denied' || item.status === 'awaiting') return
  const result = item.status === 'running' ? undefined : teamOutput(item.output)
  if (result?.workId && result.workId !== item.id) return
  if (result?.long !== true && item.input?.long !== true && !tasks.some(t => t.long === true)) return
  return {
    recoveries: count(result?.recoveries ?? item.input?.recoveries),
    retries: count(result?.transientRetries) || tasks.reduce((n, t) => n + count(t.transientRetries), 0),
  }
}

export function parallelLimit(task?: SplitTaskState) {
  const slots = count(task?.concurrency)
  return slots > 0 && slots <= 3 ? slots : undefined
}

/** An awaiting member still occupies a slot but is not actively working.
 * Use live states, never the limit or the number of available providers. */
export function roster(current: SplitTaskState[], rows: AgentRow[], paused?: boolean) {
  const waiting = new Set(rows.filter(r => r.state === 'awaiting').map(r => r.toolCallId))
  const active = current.filter(t => t.status === 'running')
  const awaiting = active.filter(t => waiting.has(t.id)).length
  const occupied = active.length - awaiting
  return {
    concurrency: parallelLimit(current[0]),
    running: paused ? 0 : occupied,
    paused: paused ? occupied : 0,
    queued: current.filter(t => t.status === 'queued').length,
    finished: current.filter(t => t.status === 'done').length,
    awaiting,
  }
}

export function activityCounts(stats: ReturnType<typeof roster>, zh: boolean) {
  const { running, queued, awaiting, paused, finished } = stats
  return [
    running && (zh ? running + ' 人执行中' : running + ' working'),
    awaiting && (zh ? awaiting + ' 人待授权' : awaiting + ' awaiting approval'),
    paused && (zh ? paused + ' 人已暂停' : paused + ' paused'),
    queued && (zh ? queued + ' 人排队' : queued + ' queued'),
    !running && !queued && !awaiting && !paused && finished && (zh ? '本轮完成 ' + finished + ' 项' : finished + ' done this round'),
  ].filter(Boolean).join(' · ')
}
