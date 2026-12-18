import { createHash } from 'node:crypto'
import { z } from 'zod'
import { INTERRUPTED_RESULT } from '../session/run-state'
import type { SessionStore, WorkCheckpoint } from '../session/store'
import type { AgentTool, ToolContext } from '../tools'
import { createWorkRead } from '../tools/work-read'
import type { TableReceipt } from '../tools/work-table'
import { trackColumns, type ColumnQuery } from './work-column'
import { LONG_REVIEWS, LONG_TASKS, MAX_REVIEWS, SHORT_TASKS } from './work-limits'
import { planSchema, reviewSchema } from './work-plan'

// A saved computation is a recipe and fingerprints, never a cached table or
// authorisation. Re-opening a checkpoint must produce the same ordered receipts.
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const evidence = z.strictObject({
  report: z.string().min(1).max(1800),
  calls: z.array(z.strictObject({
    name: z.enum(['Read', 'AnalyzeTable']),
    input: z.record(z.string(), z.unknown()),
    hash: digest,
  })).min(1).max(16),
  refs: z.array(z.strictObject({ ref: z.string().min(1).max(2048), digest })).min(1).max(16),
})
const schema = z.strictObject({
  version: z.literal(1), sessionId: z.string(), workId: z.string(), cwd: z.string(),
  request: z.string().min(1).max(32000), research: z.literal(true).optional(),
  resume: z.string().max(260).optional(), privateWork: z.boolean(),
  dispute: z.string().min(1).max(480).optional(),
  mode: z.enum(['quick', 'council']).optional(),
  lessonHash: digest.optional(),
  lessonsOff: z.literal(true).optional(),
  long: z.literal(true).optional(),
  autoResume: z.literal(true).optional(),
  recoveries: z.literal(1).optional(),
  plan: planSchema(3), follow: reviewSchema(3).optional(),
  // The original slot remains readable for pre-multiround checkpoints.
  further: z.array(reviewSchema(3)).max(LONG_REVIEWS - 1).optional(),
  finished: z.array(evidence.nullable()).max(LONG_TASKS - 1),
}).refine(s => {
  if (s.mode === 'quick' && (s.research || s.resume || s.long || s.follow || s.dispute || !s.lessonsOff ||
      s.plan.tasks.some(j => j.kind !== 'file' && j.kind !== 'table'))) return false
  if ((s.recoveries || s.autoResume) && !s.long) return false
  if (s.autoResume && (s.privateWork || s.research || s.resume || s.dispute || s.recoveries)) return false
  const waves = s.follow ? [s.follow, ...(s.further ?? [])] : []
  if ((s.further?.length && !s.follow) || waves.length > (s.long ? LONG_REVIEWS : MAX_REVIEWS)) return false
  let count = s.plan.tasks.length
  for (const [i, wave] of waves.entries()) {
    if (wave.tasks.length > (s.long ? 3 : 2) || (i && !waves[i - 1]!.reassess) ||
        (wave.reassess && !wave.tasks.length) || wave.tasks.some(t => t.from.some(n => n > count))) return false
    count += wave.tasks.length
  }
  return count === s.finished.length && count < (s.long ? LONG_TASKS : SHORT_TASKS)
})
export type WorkSnapshot = z.infer<typeof schema>
export type SavedEvidence = z.infer<typeof evidence>
type Ref = { ref: string; label: string; digest: string; detail?: string }
type Check = () => Promise<boolean>
export type CheckRead = (tool: AgentTool, input: unknown) => ToolContext | undefined

export function readWorkSnapshot(store: SessionStore, sessionId: string, workId: string) {
  const chat = store.get(sessionId)
  const meta = chat?.meta.workCheckpoint
  if (!chat || !meta || meta.sessionId !== sessionId || meta.workId !== workId || meta.version !== 1) return
  // A rewind, a different WorkTeam call, or an already delivered result makes an old pointer unusable.
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i]!
    if (m.role === 'tool') for (const r of m.content) {
      if (r.type !== 'tool-result' || r.toolName !== 'WorkTeam') continue
      if (r.toolCallId !== workId || r.output.type !== 'text') return
      if (r.output.value === INTERRUPTED_RESULT) continue
      try {
        const row = JSON.parse(r.output.value)
        if (row.status !== 'blocked' || row.checkpoint?.workId !== workId || row.sessionId !== sessionId) return
      } catch { return }
    }
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    const call = m.content.find(c => c.type === 'tool-call' && c.toolName === 'WorkTeam')
    if (!call) continue
    if (call.type !== 'tool-call' || call.toolCallId !== workId) return
    try {
      const text = store.loadWork?.(sessionId)
      if (!text || text.length > 320000) return
      const saved = schema.parse(JSON.parse(text))
      if (saved.mode !== meta.mode || (call.input as { mode?: string } | undefined)?.mode !== saved.mode) return
      if (saved.workId === workId && saved.sessionId === sessionId && saved.cwd === chat.meta.cwd) return saved
    } catch { /* unavailable, corrupt or future-version checkpoint */ }
    return
  }
}

export function saveWorkSnapshot(store: SessionStore, saved: WorkSnapshot, stage: WorkCheckpoint['stage']) {
  if (!store.saveWork || !store.loadWork) return
  const { sessionId, workId, plan, follow, finished, research } = saved
  const info: WorkCheckpoint = {
    version: 1, sessionId, workId, stage, research, ...(saved.mode && { mode: saved.mode }),
    ...(saved.long && { long: saved.long, autoResume: saved.autoResume, recoveries: saved.recoveries }),
    completed: finished.filter(Boolean).length,
    total: plan.tasks.length + (follow?.tasks.length ?? 0) +
      (saved.further?.reduce((n, f) => n + f.tasks.length, 0) ?? 0) + (saved.mode === 'quick' ? 0 : saved.mode === 'council' ? 3 : 1),
    title: plan.tasks.map(t => t.description).join(' · ').slice(0, 100),
  }
  const state = JSON.stringify(saved)
  if (state.length > 320000 || !schema.safeParse(saved).success) {
    store.saveWork(sessionId)
    return
  }
  store.saveWork(sessionId, { info, state })
  return info
}

const hash = (output: string) => createHash('sha256').update(output).digest('hex')

/** Stage local results until the entire replay has passed. Discarding a partial
 * replay must not add stale sources to the live UI or the exported workbook. */
export function localEvidence(kind: 'file' | 'table' | 'review', retry?: ColumnQuery) {
  const refs: Ref[] = []
  const tables: TableReceipt[] = []
  const checks: Check[] = []
  const calls: SavedEvidence['calls'] = []
  const columns = kind === 'table' ? trackColumns(r => tables.push(r), check => checks.push(check), retry) : undefined
  const tool = columns?.tool ?? createWorkRead(r => refs.push(r), check => checks.push(check))
  const recording: AgentTool = {
    ...tool,
    async execute(input, ctx) {
      const result = await tool.execute(input, ctx)
      if (!result.isError) calls.push({ name: kind === 'table' ? 'AnalyzeTable' : 'Read', input, hash: hash(result.output) })
      return result
    },
  }
  const fingerprints = () => [
    ...refs.map(({ ref, digest }) => ({ ref, digest })),
    ...tables.map(({ path: ref, digest }) => ({ ref, digest })),
  ]
  return {
    tool: recording, refs, tables, checks, columns,
    snapshot(report: string) {
      return evidence.safeParse({ report, calls, refs: fingerprints() }).data ?? null
    },
    async replay(saved: SavedEvidence, authorize: CheckRead) {
      for (const call of saved.calls) {
        if (call.name !== recording.name) return false
        const parsed = recording.inputSchema.safeParse(call.input)
        if (!parsed.success) return false
        const ctx = authorize(recording, parsed.data)
        if (!ctx || ctx.signal?.aborted) return false
        const result = await recording.execute(parsed.data, ctx)
        if (result.isError || hash(result.output) !== call.hash || !authorize(recording, parsed.data)) return false
      }
      return JSON.stringify(saved.refs) === JSON.stringify(fingerprints())
    },
  }
}
