import { TASK_TOOL, taskState, type ChatItem, type ToolItem } from '@ode/client'
import { dynamicId, teamRoleOf } from './fold-team'

export type FlightState = 'waiting' | 'running' | 'requested' | 'paused' | 'done' | 'failed' | 'skipped' | 'interrupted'
export type Flight = { call: ToolItem; state: FlightState; tool?: string }
export type Flock = { readers: Flight[]; reviewer: Flight; latest: boolean; reports: number; incomplete: boolean }

function flight(call: ToolItem, live: boolean): Flight {
  const state = taskState(call)
  const agent = call.agent
  if (state === 'skipped' || state === 'interrupted') return { call, state }
  if (call.isError || call.status === 'error' || call.status === 'denied' || state === 'failed' || state === 'rejected') return { call, state: 'failed' }
  // A finished child and the Task receipt are separate events. Wait for both.
  if (state === 'done' && call.status === 'done' && agent?.summary?.trim() && call.output?.trim()) return { call, state: 'done' }
  if (!live || call.status !== 'running') return { call, state: 'interrupted' }
  if (!agent) return { call, state: 'waiting' }
  const tool = agent.items.findLast((c) => c.status === 'running')?.name
  return { call, state: agent.control ?? 'running', tool }
}

const unhappy = (m: Flight) => ['failed', 'interrupted', 'skipped'].includes(m.state)

/** Replace only an intact, one-turn dispatch. Keep individual Task UI for
 * approvals, unexpected plans, partial history and unrelated delegations. */
export function foldFlocks(items: readonly ChatItem[], busy: boolean): Flock[] {
  const batches = new Map<string, { calls: ToolItem[]; turn: number; last: number; invalid: boolean }>()
  let turn = -1
  for (const [index, it] of items.entries()) {
    if ((it.kind === 'user' && !it.steered) || it.kind === 'auto-continue') turn = index
    if (it.kind !== 'tool' || it.name !== TASK_TOOL || typeof it.input?.id !== 'string') continue
    const group = dynamicId.exec(it.input.id)?.[1]
    if (!group) continue
    const batch = batches.get(group) ?? { calls: [], turn, last: index - 1, invalid: false }
    const role = teamRoleOf(it.input.id)
    if (batch.turn !== turn || batch.last !== index - 1 || it.input.subagent_type !== role ||
      it.input.worktree || it.input.isolation || typeof it.input.description !== 'string' || !it.input.description.trim() ||
      it.status === 'awaiting' || (it.agent && (it.agent.role !== role || it.agent.items.some((c) => c.status === 'awaiting')))) batch.invalid = true
    batch.calls.push(it)
    batch.last = index
    batches.set(group, batch)
  }

  const flocks: Flock[] = []
  for (const [group, batch] of batches) {
    const calls = batch.calls
    if (batch.invalid || (calls.length !== 3 && calls.length !== 4)) continue
    const expected = ['analyst', 'challenger', ...(calls.length === 4 ? ['analyst2'] : []), 'verifier']
    if (calls.some((c, i) => c.input.id !== 'flock-' + group + '-' + expected[i])) continue
    if (new Set(calls.map((c) => c.id)).size !== calls.length) continue
    const childIds = calls.flatMap((c) => c.agent ? [c.agent.id] : [])
    if (new Set(childIds).size !== childIds.length) continue
    const review = calls.at(-1)!
    const deps = review.input.depends_on
    const workers = calls.slice(0, -1)
    if (!Array.isArray(deps) || deps.length !== workers.length || workers.some((w) => w.input.depends_on || !deps.includes(w.input.id))) continue
    const latest = batch.turn === turn
    const readers = workers.map((c) => flight(c, latest && busy))
    const reviewer = flight(review, latest && busy)
    flocks.push({ readers, reviewer, latest, reports: readers.filter((m) => m.state === 'done').length, incomplete: readers.some(unhappy) || unhappy(reviewer) })
  }
  return flocks
}
