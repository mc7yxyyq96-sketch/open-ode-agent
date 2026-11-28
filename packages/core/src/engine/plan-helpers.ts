import { safeJson } from './helpers'
import { type ModelMessage } from 'ai'
import { type PlanNode, type PriorTask, TASK_TOOL } from '../agents'

export function planNodeOf(c: { toolCallId: string; input: unknown }): PlanNode {
  const i = (c.input ?? {}) as { id?: unknown; depends_on?: unknown }
  return {
    key: c.toolCallId,
    ...(typeof i.id === 'string' && i.id.trim() ? { id: i.id.trim() } : {}),
    dependsOn: Array.isArray(i.depends_on) ? i.depends_on.filter((d): d is string => typeof d === 'string').map((d) => d.trim()) : [],
  }
}

/** Task calls with a plan id from earlier batches of this session, latest result wins */
export function priorTasksFrom(messages: ModelMessage[]): Map<string, PriorTask> {
  const out = new Map<string, PriorTask>()
  const calls = new Map<string, { id: string; role?: string; description?: string }>()
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue
    for (const p of m.content as any[]) {
      if (p.type === 'tool-call' && p.toolName === TASK_TOOL) {
        const inp = typeof p.input === 'string' ? safeJson(p.input) : p.input
        if (typeof inp?.id === 'string' && inp.id.trim()) calls.set(p.toolCallId, { id: inp.id.trim(), role: inp.subagent_type, description: inp.description })
      } else if (p.type === 'tool-result' && calls.has(p.toolCallId)) {
        const c = calls.get(p.toolCallId)!
        const v = String(p.output?.value ?? '')
        out.set(c.id, { status: v.startsWith('Error:') ? 'failed' : 'done', report: v, role: c.role, description: c.description })
      }
    }
  }
  return out
}
