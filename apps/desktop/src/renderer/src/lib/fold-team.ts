import { planGraph, taskState, TASK_TOOL, type ChatItem } from '@ode/client'
import { isActive, type AgentRow } from './agents'

export type FoldMember = {
  row: AgentRow
  tool?: string
  parents: AgentRow[]
  after: AgentRow[]
}

export type FoldLink = { from: number; to: number; kind: 'parent' | 'dependency'; active: boolean }

const teamId = /^team-([a-f0-9]{16})-(analyst|challenger|verifier)$/
export const dynamicId = /^flock-([a-f0-9]{16})-(analyst|challenger|analyst2|verifier)$/
export const teamRoleOf = (id: string) => {
  const role = (teamId.exec(id) ?? dynamicId.exec(id))?.[2]
  return role === 'analyst2' ? 'analyst' : role
}
export type TeamProgress = 'incomplete' | 'reading' | 'checking' | 'reported'

/** A rejected Task may have no child session. Count receipts, not just the visible children. */
export function teamProgress(items: ChatItem[], busy: boolean): TeamProgress | undefined {
  let group: string | undefined
  const reports = new Set<string>()
  for (let i = items.length - 1; i >= 0; --i) {
    const it = items[i]!
    if (it.kind === 'user' && !it.steered) break
    if (it.kind !== 'tool' || it.name !== TASK_TOOL) continue
    const match = typeof it.input?.id === 'string' && teamId.exec(it.input.id)
    if (!match || (group && group !== match[1])) break
    group = match[1]
    const state = taskState(it)
    if (it.status === 'error' || it.status === 'denied' || ['rejected', 'skipped', 'failed', 'interrupted'].includes(state)) return 'incomplete'
    if (state === 'done' && it.status === 'done' && (it.agent?.summary?.trim() || it.output?.trim())) reports.add(match[2]!)
  }
  if (!group) return undefined
  if (reports.size === 3) return 'reported'
  if (!busy) return 'incomplete'
  return reports.has('analyst') && reports.has('challenger') ? 'checking' : 'reading'
}

/** Only expose a live tool's name. Its args, previews and results stay inside the transcript. */
export function foldTeam(rows: AgentRow[], items: ChatItem[]) {
  const tools = new Map<string, string>()
  for (const item of items) {
    if (item.kind !== 'tool' || item.name !== TASK_TOOL || item.agent?.status !== 'running') continue
    const calls = item.agent.items
    const current = calls.find((c) => c.status === 'awaiting') ?? calls.findLast((c) => c.status === 'running')
    if (current?.name) tools.set(item.agent.id, current.name)
  }

  const byId = new Map(rows.map((r) => [r.id, r]))
  const byCall = new Map(rows.filter((r) => r.toolCallId).map((r) => [r.toolCallId, r]))
  const after = new Map<string, Set<AgentRow>>()
  for (const edge of planGraph(items)?.edges ?? []) {
    const from = byCall.get(edge.from)
    const to = byCall.get(edge.to)
    if (!from || !to || from.id === to.id || edge.state !== 'done' || from.state !== 'done') continue
    if (!after.has(to.id)) after.set(to.id, new Set())
    after.get(to.id)!.add(from)
  }

  // Show the newest three together. A still-running child stays visible when its peers finish.
  const active = [...rows.filter((r) => r.state === 'awaiting'), ...rows.filter((r) => r.state === 'running')]
  const featured = new Set(active.length >= 3 ? active.slice(0, 3) : active.concat(rows.filter((r) => !isActive(r)).slice(active.length - 3)))
  const members: FoldMember[] = []
  const rest: FoldMember[] = []
  for (const row of rows) {
    const parent = row.parentAgentId && row.parentAgentId !== row.id ? byId.get(row.parentAgentId) : undefined
    const tool = isActive(row) && row.live !== 'helper' ? tools.get(row.id) : undefined
    const member = { row, tool, parents: parent ? [parent] : [], after: [...(after.get(row.id) ?? [])] }
    if (featured.has(row)) members.push(member)
    else rest.push(member)
  }

  // Split worktrees may start in any order. Reorder only siblings occupying
  // visible slots, using real task IDs. Keep unrelated agents and alerts in place.
  if (members.length > 1) {
    for (const item of items) {
      if (item.kind !== 'tool' || item.name !== 'Split' || !item.parallel?.length) continue
      const order = new Map(item.parallel.map((child, index) => [child.id, index]))
      const slots = members.flatMap(({ row }, index) =>
        row.toolCallId && order.has(row.toolCallId) ? [index] : [])
      if (slots.length < 2) continue
      const sorted = slots.map((index) => members[index]!)
        .sort((a, b) => order.get(a.row.toolCallId!)! - order.get(b.row.toolCallId!)!)
      slots.forEach((index, i) => { members[index] = sorted[i]! })
    }
  }

  // Concurrent work alone is not evidence of a handoff. No edges without a real relationship.
  const links: FoldLink[] = []
  members.forEach(({ row, parents, after }, to) => {
    members.forEach(({ row: other }, from) => {
      const kind = parents.includes(other) ? 'parent' : after.includes(other) ? 'dependency' : null
      if (kind) links.push({ from, to, kind, active: row.state === 'running' })
    })
  })
  return { members, rest, links }
}
