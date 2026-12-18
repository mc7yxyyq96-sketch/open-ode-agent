import { z } from 'zod'
import { defineTool, type AgentTool } from '../tools/types'
import { TASK_TOOL, type AgentRole } from './roles'

export const taskInput = z.object({
  description: z.string().min(1).max(120).describe('3-8 word label shown to the user'),
  prompt: z
    .string()
    .min(1)
    .describe('Self-contained brief: goal, paths and facts, constraints, what to report back'),
  subagent_type: z.string().describe('Role (see list above)'),
  model: z.string().optional().describe('Model id; omit for the role default'),
  agent: z
    .enum(['claude', 'codex', 'opencode'])
    .optional()
    .describe('For the "external" role: which agent CLI'),
  id: z.string().min(1).max(40).optional().describe('Plan id other tasks can depend on, e.g. "scan"'),
  depends_on: z
    .array(z.string().min(1).max(40))
    .max(16)
    .optional()
    .describe('Ids that must report done first; their reports are added to this brief'),
  acceptance: z
    .array(z.string().min(1).max(300))
    .max(10)
    .optional()
    .describe('Criteria the report must address'),
  stage: z.string().min(1).max(60).optional().describe('Workflow stage name'),
  gate: z.boolean().optional().describe('Hold dependents until approved'),
  write_scope: z.array(z.string().min(1).max(200)).max(16).optional().describe('Owned relative path prefixes'),
  run_in_background: z
    .boolean()
    .optional()
    .describe('Run as a background helper (not with id/depends_on)'),
})
export type TaskInput = z.infer<typeof taskInput>

export interface TaskLimits {
  /** roles that edit files or run commands share this many slots (default 3) */
  maxWriters: number
  /** Task calls allowed in one user turn (default 8) */
  maxPerTurn: number
  /** Optional separate cap for explicitly sustained work. Otherwise an explicit maxPerTurn still wins. */
  maxSustained?: number
  /** sub-agents running at once, readers included (unset = readers unlimited) */
  maxRunning?: number
}

export const DEFAULT_TASK_LIMITS: TaskLimits = { maxWriters: 3, maxPerTurn: 8 }

/** The Task tool. The session loop runs it (it starts a child session); `execute` is never called directly. */
export function createTaskTool(roles: AgentRole[], limits: TaskLimits = DEFAULT_TASK_LIMITS): AgentTool<TaskInput> {
  const list = roles.map((r) => `- ${r.name}: ${r.description}`).join('\n')
  return defineTool({
    name: TASK_TOOL,
    kind: 'read',
    description:
      'Delegate searches, reviews, research or isolated edits; own context, one report. Pass all facts; inherits permissions. ' +
      `Parallel: ${limits.maxRunning ? `at most ${limits.maxRunning} run at once (the rest wait), ` : 'readers unlimited, '}writers share ${limits.maxWriters} slots; max ${limits.maxPerTurn} calls/turn.\n\n` +
      'Plans: send DAG in ONE message with id, depends_on, optional stage/gate/write_scope & acceptance. Failures skip dependents.\n\n' +
      'run_in_background: true starts helper (no id/depends_on); HelperStatus/SteerHelper/StopHelper.\n\nRoles:\n' + list,
    inputSchema: taskInput,
    subject: () => ({ tool: TASK_TOOL, kind: 'read', paths: [] }),
    async execute() {
      return { output: 'The Task tool can only run inside an agent session.', isError: true }
    },
  })
}

/** Counting semaphore for writer slots; waiting stops when the signal aborts. */
export class Slots {
  private free: number
  private waiters: Array<() => void> = []
  constructor(n: number) {
    this.free = Math.max(1, n)
  }
  get available() {
    return this.free
  }
  /** resolves true once a slot is held, false if the signal aborted first */
  acquire(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false)
    if (this.free > 0) {
      this.free--
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const go = () => {
        signal?.removeEventListener('abort', stop)
        resolve(true)
      }
      const stop = () => {
        this.waiters = this.waiters.filter((w) => w !== go)
        resolve(false)
      }
      this.waiters.push(go)
      signal?.addEventListener('abort', stop, { once: true })
    })
  }
  release() {
    const next = this.waiters.shift()
    if (next) next()
    else this.free++
  }
}
