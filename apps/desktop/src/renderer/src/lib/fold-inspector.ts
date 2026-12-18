import { createContext } from 'react'
import type { ChatItem, ToolItem } from '@ode/client'
import type { SubagentTranscript } from '@ode/server'
import { childTranscript, type AgentRow } from './agents'
import { splitTasks, teamOutput } from './split-retries'
import { extendedRun, taskLimit } from './work-long'
import { workTable, workUrl } from './work-team'

/** The side panel belongs to one parent session. Never retarget a selection
 * to a newer child on the basis of its position, title or role. */
export type FoldSelection = { team: string; task: string }
export const SelectedFold = createContext<FoldSelection | undefined>(undefined)
export const InspectFold = createContext<((selection: FoldSelection) => void) | undefined>(undefined)

export function inspectMember(items: ChatItem[], rows: AgentRow[], selection: FoldSelection, sid?: string) {
  const teams = items.filter((t): t is ToolItem => t.kind === 'tool' && t.id === selection.team && (t.name === 'WorkTeam' || t.name === 'Split'))
  const team = teams[0]
  if (!team || teams.length !== 1 || restricted(team)) return
  const receipt = team.name === 'WorkTeam' ? teamOutput(team.output) : undefined
  if ((receipt?.workId && receipt.workId !== team.id) || (sid && receipt?.sessionId && receipt.sessionId !== sid)) return
  const tasks = splitTasks(team)
  const task = tasks.find(t => t.id === selection.task)
  if (!task || new Set(tasks.map(t => t.id)).size !== tasks.length || tasks.length > taskLimit(!!extendedRun(team, tasks))) return
  const matches = rows.filter(r => r.toolCallId === task.id && !r.parentAgentId)
  // WorkTeam's nested Task calls appear between its own call and the next
  // turn. An isolated Split may have a child session without a Task row.
  const candidates = items.filter((t): t is ToolItem => t.kind === 'tool' && t.name === 'Task' && t.id === task.id)
  const call = candidates[0]
  if (call) {
    const start = items.indexOf(team), end = items.indexOf(call)
    if (candidates.length !== 1 || end <= start || items.slice(start + 1, end).some(t =>
      t.kind === 'user' && !t.steered || t.kind === 'auto-continue' || t.kind === 'tool' && (t.name === 'WorkTeam' || t.name === 'Split'))) return
  }
  const guarded = !!(call && restricted(call))
  const row = matches.length === 1 ? matches[0] : undefined
  if (call?.agent && row && call.agent.id !== row.id) return
  const child = guarded || task.reused || matches.length > 1 ? undefined : call?.agent?.id ?? row?.id
  return { task, tasks, child, guarded, agent: child && child === call?.agent?.id ? call.agent : undefined }
}

export function storedSteps(data: SubagentTranscript, child: string, task: string) {
  if (data?.agent?.id !== child || data.agent.toolCallId !== task || !Array.isArray(data.messages)) return
  const items = childTranscript(data.messages).items
  const steps: ToolItem[] = []
  for (const item of items) {
    if (item.kind === 'user') break // a later follow-up is a different assignment
    if (item.kind === 'tool') steps.push(item)
  }
  return steps
}

export function restricted(call: ToolItem) {
  return call.status === 'denied' || call.status === 'awaiting' || !!(call.permission?.sensitive || call.permission?.draft ||
    call.permission?.decision?.startsWith('deny'))
}

export function previewCalculation(call: ToolItem) {
  if (restricted(call) || call.isError || call.status !== 'done') return
  if (!['AnalyzeTable', 'BrowserOpen', 'BrowserFollow', 'BrowserInspect'].includes(call.name)) return
  const data = teamOutput(call.output)
  if (call.name === 'AnalyzeTable') return workTable(data) ? data : undefined
  if (!workTable(data?.calculation)) return
  const ref = call.name === 'BrowserInspect' ? call.input?.file_path : typeof data.url === 'string' && workUrl(data.url) && data.url
  return ref && data.calculation.path === ref ? data.calculation : undefined
}
