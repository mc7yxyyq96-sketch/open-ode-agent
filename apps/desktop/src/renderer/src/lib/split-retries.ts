import type { SplitTaskState } from '@ode/core'
import type { SplitRetry } from '@ode/server'
import type { ToolItem } from './group'

export const activeRetry = (r: SplitRetry) => ['queued', 'running', 'awaiting', 'stopping'].includes(r.status)

export function teamOutput(output?: string) {
  if (!output) return
  const body = output.replace(/^Error:\s*/, '')
  try { return JSON.parse(body) } catch {
    // The engine appends human-readable job notices after the first line.
    try { return JSON.parse(body.split('\n', 1)[0]!) } catch { return }
  }
}

/** A replay may have only the final tool output, or an unfinished stream
 * whose last event preceded an interruption. Never invent a running task. */
export function splitTasks(item: ToolItem): SplitTaskState[] {
  if (item.name !== 'Split' && item.name !== 'WorkTeam') return []
  let rows: unknown = item.parallel
  const settled = item.status !== 'running' && item.status !== 'awaiting'
  // Reconnecting between rounds can leave only a subset of split.task events.
  // The terminal tool receipt carries the complete set of tasks from that run.
  if (item.output && (!item.parallel?.length || (settled && (item.name === 'WorkTeam' || item.input?.adaptive || item.parallel.some(t => t.wave))))) {
    const saved = teamOutput(item.output)?.tasks
    if (Array.isArray(saved) && saved.length) rows = saved
  }
  if (!Array.isArray(rows)) return []
  return rows.filter((row): row is SplitTaskState => row && typeof row.id === 'string' && typeof row.description === 'string'
    && ['queued', 'running', 'done', 'failed', 'interrupted'].includes(row.status))
    .map(row => {
      if (!settled) return row
      const task = row.review === 'planning' ? { ...row, review: 'blocked' as const } : row
      return task.status === 'running' || task.status === 'queued'
        ? { ...task, status: 'interrupted', tests: 'not-reported' }
        : task
    })
}

export type RetryLocation = Pick<SplitRetry, 'sessionId' | 'toolCallId' | 'taskId'>
export const attemptKey = (tool: string, task: string) => JSON.stringify([tool, task])

export function findSplitTask(location: RetryLocation) {
  const nodes = document.querySelectorAll<HTMLElement>('.main :is(.split-card, .work-team)[data-split-call] [data-split-task]')
  return [...nodes].find(el => el.dataset.splitTask === location.taskId && el.closest<HTMLElement>('[data-split-call]')?.dataset.splitCall === location.toolCallId)
}
