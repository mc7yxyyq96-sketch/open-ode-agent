/** A turn that paused at its step cap: the transcript notice, and the same row when a saved chat is reopened. */

export function stepPausedNotice(id: string, steps?: number): { kind: 'notice'; id: string; text: string; resume?: { steps: number } } {
  const n = typeof steps === 'number' && Number.isFinite(steps) && steps > 0 ? Math.floor(steps) : undefined
  if (!n) return { kind: 'notice', id, text: 'Stopped: step limit reached.' }
  return { kind: 'notice', id, text: `Step limit reached (${n} steps). The task is paused.`, resume: { steps: n } }
}

export function withStepPause<T extends { kind: string }>(items: T[], pause?: { steps: number; at?: string } | null): T[] {
  if (!pause || !(pause.steps > 0)) return items
  return [...items, stepPausedNotice('step-pause', pause.steps) as unknown as T]
}
