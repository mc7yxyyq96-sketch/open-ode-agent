import { createHash } from 'node:crypto'
import { splitInput, SPLIT_TOOL, validVisualSpec, z, type SessionStore, type SplitInput, type VisualSpec } from '@ode/core'

type History = NonNullable<ReturnType<SessionStore['get']>>
export type SplitBrief = SplitInput['tasks'][number] & {
  branch?: string; eligible?: boolean
  wave?: number; from?: string[]; tips?: string[]; baseSha?: string; headSha?: string; files?: number
}
export type SplitSource = {
  fingerprint: string
  tasks: Map<string, SplitBrief>
  adaptive?: true
  visual?: VisualSpec
}

function parse(text: string): unknown {
  try { return JSON.parse(text) } catch { return null }
}

type Call = { input: SplitInput; adaptive: boolean; reserve?: unknown }
const sha = z.string().regex(/^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const adaptiveTask = z.object({
  id: z.string(), wave: z.number().int().min(1).max(3),
  status: z.enum(['done', 'failed', 'interrupted']),
  description: z.string().trim().min(1).max(120),
  prompt: z.string().min(1).max(30_000).optional(),
  subagent_type: z.literal('build').optional(),
  branch: z.string().max(128).regex(/^agent\/split-[a-zA-Z0-9_-]+$/).optional(),
  cleaned: z.boolean().optional(), files: z.number().int().nonnegative().optional(),
  baseSha: sha.optional(), headSha: sha.optional(),
  from: z.array(z.string()).max(5).default([]), tips: z.array(sha).max(5).default([]),
})

/** Only the first wave was known at dispatch. Later briefs must come from the
 * kernel's paired output. Validate the entire ordered graph before exposing it. */
function adaptiveTasks(id: string, input: SplitInput, rows: unknown[]) {
  const initial = input.tasks.length
  if (initial > 3 || rows.length < initial || rows.length > 6) return
  const tasks: SplitSource['tasks'] = new Map()
  const branches = new Set<string>()
  let previous = 1, count = 0
  let initialBase: string | undefined
  for (const [index, row] of rows.entries()) {
    const result = adaptiveTask.safeParse(row)
    if (!result.success) return
    const { id: taskId, status, wave, from, tips, headSha, baseSha, files, branch, cleaned } = result.data
    if (taskId !== id + ':' + index || (index < initial) !== (wave === 1) || wave < previous || wave > previous + 1) return
    count = wave === previous ? count + 1 : 1
    if (count > 3) return
    previous = wave
    if (branch && branches.has(branch)) return
    if (branch) branches.add(branch)
    if (from.length !== tips.length || (wave === 1 && from.length)) return
    let last = -1
    for (const [i, upstream] of from.entries()) {
      const source = tasks.get(upstream)
      const position = Number(upstream.slice(id.length + 1))
      if (!source?.eligible || source.wave! >= wave || position <= last || source.headSha !== tips[i]) return
      last = position
    }
    if (baseSha && !from.length) {
      initialBase ??= baseSha
      if (initialBase !== baseSha) return
    }
    if (baseSha && from.length === 1 && baseSha !== tips[0]) return
    const brief = input.tasks[index] ?? result.data
    if (brief.subagent_type !== 'build' || !brief.prompt?.trim()) return
    // Early failures can lack a checkout entirely. Preserve them for inspection
    // without promoting an incomplete snapshot to a usable upstream version.
    if (status === 'done' && (!headSha || !baseSha || !branch || !cleaned || files === undefined)) return
    const eligible = status === 'done' && !!files && headSha !== baseSha
    tasks.set(taskId, {
      description: brief.description, prompt: brief.prompt, subagent_type: 'build',
      wave, from, tips, baseSha, headSha, files, branch, eligible,
    })
  }
  return tasks
}

function fixedTasks(id: string, input: SplitInput, rows: unknown[]) {
  if (rows.length !== input.tasks.length) return
  const tasks: SplitSource['tasks'] = new Map()
  input.tasks.forEach((brief, i) => {
    const task = rows[i] as { id?: string; status?: string; branch?: string; cleaned?: boolean; headSha?: string } | null
    if (task?.id !== id + ':' + i || !['done', 'failed', 'interrupted'].includes(task.status ?? '')) return
    const branch = typeof task.branch === 'string' && /^agent\/[\w-]+$/.test(task.branch) ? task.branch : undefined
    const headSha = sha.safeParse(task.headSha)
    tasks.set(task.id, { ...brief, branch, eligible: task.status === 'done' && task.cleaned !== false,
      ...(headSha.success && task.cleaned ? { headSha: headSha.data } : {}) })
  })
  return tasks.size === input.tasks.length ? tasks : undefined
}

/** Read only paired, settled Split calls. Never use a prompt, project or branch supplied by a retry request.
 * Fingerprinting the saved result as well prevents reusing old receipts after rewind and ID reuse. */
export function splitSources(history: History, wanted?: string): Map<string, SplitSource> {
  const calls = new Map<string, Call | undefined>()
  const sources = new Map<string, SplitSource>()
  for (const m of history.messages) {
    if ((m.role !== 'assistant' && m.role !== 'tool') || !Array.isArray(m.content)) continue
    for (const p of m.content) {
      if (p.type !== 'tool-call' && p.type !== 'tool-result') continue
      const id = p.toolCallId
      if (p.toolName !== SPLIT_TOOL || (wanted && wanted !== id)) continue
      if (p.type === 'tool-call' && m.role === 'assistant') {
        const raw = (typeof p.input === 'string' ? parse(p.input) : p.input) as { adaptive?: unknown; reserve?: unknown } | null
        const input = splitInput.safeParse(raw)
        // An ambiguous call id cannot identify a single brief safely.
        calls.set(id, calls.has(id) || !input.success ? undefined : {
          input: input.data, adaptive: raw?.adaptive === true, reserve: raw?.reserve,
        })
        sources.delete(id)
        continue
      }
      const call = calls.get(id)
      if (!call || p.type !== 'tool-result' || m.role !== 'tool') continue
      // Two results cannot unambiguously identify a single adaptive graph.
      if (call.adaptive && sources.has(id)) {
        sources.delete(id)
        calls.set(id, undefined)
        continue
      }
      // The core prefixes partial failures with Error: and can append background job notices.
      const value = 'value' in p.output && p.output.value
      if (typeof value !== 'string') continue
      const output = parse(value.replace(/^Error:\s*/, '').split('\n', 1)[0]) as { tasks?: unknown[]; adaptive?: unknown; visual?: unknown } | null
      if (!Array.isArray(output?.tasks) || (output.adaptive === true) !== call.adaptive) continue
      // Only the settled scheduler result may attach an acceptance sequence.
      // Reject malformed recorded evidence rather than losing the requirement.
      const visual = output.visual
      if (visual !== undefined && (!call.adaptive || !validVisualSpec(visual))) continue
      const tasks = (call.adaptive ? adaptiveTasks : fixedTasks)(id, call.input, output.tasks)
      if (!tasks) continue
      // Keep the historical hash unchanged for fixed Split receipts.
      const fingerprint = createHash('sha256').update(JSON.stringify([history.meta.cwd, id, call.adaptive ? call : call.input, value])).digest('hex')
      sources.set(id, { fingerprint, tasks, ...(call.adaptive ? { adaptive: true } : {}), ...(visual ? { visual } : {}) })
    }
  }
  return sources
}
