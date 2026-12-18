// (P0 kernel): the tool phase of one model step, moved verbatim out of loop.ts (no behavior change).
// Runs the step's tool calls (consecutive Task calls together, with delegation plans checked as a DAG; independent
// read-only calls at once via parallel-reads; everything else one by one, with the edit-diagnostics batch), then the
// loop guard, ended background jobs / helpers riding on the last result, and stores the tool message.
import { checkPlan, mergeGenerators, PlanRun, TASK_TOOL, helperNote, type AgentRole, type BackgroundHelpers, type PlanNode, type PriorTask } from '../agents'
import { hasWorkflowPlan, startWorkflowBatch } from '../agents/workflow'
import type { ToolImage } from '../context/images'
import { imageMeta } from '../context/images'
import type { AgentEvent } from '../events'
import { loopWarning, type LoopGuard } from '../resilience'
import type { RunMarker } from '../session/run-state'
import type { SessionStore } from '../session/store'
import { jobEndedNote, diagnosticsAfterEdit, type BackgroundJobs, type ToolContext, type ToolRegistry } from '../tools'
import type { StepDiagnostics } from './helpers'
import { planNodeOf } from './plan-helpers'
import type { ToolRun } from './tool-runner'
import type { createParallelReads } from './parallel-reads'
import type { SessionOptions } from './types'

export type StepCall = { toolCallId: string; toolName: string; input: any; /** Provided only by the explicit team runner, never by model input. */ dispatchPrompt?: string }
export interface StepToolsDeps {
  o: SessionOptions
  id: string
  store: SessionStore
  registry: ToolRegistry
  ctx: ToolContext
  agentRoles: AgentRole[]
  jobs: BackgroundJobs
  helpers: BackgroundHelpers
  loopGuard: LoopGuard | undefined
  reads: ReturnType<typeof createParallelReads>
  runTool: (toolCallId: string, name: string, input: unknown, diagStep?: { batch: StepDiagnostics; flush: boolean }) => AsyncGenerator<AgentEvent, ToolRun>
  runPlanned: (g: StepCall, node: PlanNode, run: PlanRun) => AsyncGenerator<AgentEvent, ToolRun>
  priorTasks: () => Map<string, PriorTask>
  imagesField: (images?: ToolImage[]) => Record<string, unknown>
  runMark: (m: RunMarker | Partial<RunMarker> | undefined) => void
}

export function createStepTools({ o, id, store, registry, ctx, agentRoles, jobs, helpers, loopGuard, reads, runTool, runPlanned, priorTasks, imagesField, runMark }: StepToolsDeps) {
  // ended background jobs the model has been told about are marked on `jobs` (an automatic turn skips them)
  /** run one step's tool calls and store their results; 'loop' = the loop guard stopped the turn */
  return async function* runStepTools(calls: StepCall[], signal: AbortSignal | undefined): AsyncGenerator<AgentEvent, 'loop' | undefined> {
    const results: Array<{ toolCallId: string; toolName: string; output: string; isError: boolean; images?: ToolImage[] }> = []
    // several edits in one step are checked once, after the last of them (an error the first edit causes
    // is often fixed by the next one); earlier edits only collect their files
    const editAt = o.autoDiagnostics ? calls.flatMap((c, k) => (registry.get(c.toolName)?.kind === 'edit' ? [k] : [])) : []
    const batch: StepDiagnostics | undefined = editAt.length > 1 ? { files: [], edits: 0, last: editAt[editAt.length - 1]! } : undefined
    for (let i = 0; i < calls.length; ) {
      const c = calls[i]
      // consecutive Task calls run in parallel (writer slots still limit the ones that change things)
      if (c.toolName === TASK_TOOL && agentRoles.length) {
        let j = i
        while (j < calls.length && calls[j].toolName === TASK_TOOL) j++
        const group = calls.slice(i, j)
        for (const g of group) yield { type: 'tool.call', toolCallId: g.toolCallId, name: g.toolName, input: g.input }
        const done = new Array<{ output: string; isError: boolean; images?: ToolImage[] }>(group.length)
        // a delegation plan (ids / depends_on / acceptance / stage / gate / write_scope): checked as a DAG, then admitted
        const nodes = group.map(planNodeOf)
        const planned = hasWorkflowPlan(group, nodes)
        let gens: AsyncGenerator<AgentEvent, { output: string; isError: boolean; images?: ToolImage[] }>[]
        let finishWf: ((d: typeof done) => void) | undefined
        if (!planned) gens = group.map((g) => runTool(g.toolCallId, g.toolName, g.input))
        else {
          const prior = priorTasks()
          const check = checkPlan(nodes, prior)
          if (!check.ok) {
            const error = `Plan rejected, no task in it ran: ${check.error}`
            gens = group.map(() => (async function* () { return { output: error, isError: true } })())
          } else {
            const wf = startWorkflowBatch(id, store, group, nodes, prior)
            finishWf = wf.finish
            gens = group.map((g, k) => {
              const call = g.dispatchPrompt ? { ...g, input: { ...g.input, prompt: g.dispatchPrompt } } : g
              return runPlanned(call, wf.nodes[k]!, wf.run)
            })
          }
        }
        try {
          for await (const x of mergeGenerators(gens)) {
            if (!x.done) { yield x.event; continue }
            done[x.i] = x.value
            const g = group[x.i]
            yield { type: 'tool.result', toolCallId: g.toolCallId, name: g.toolName, output: x.value.output, isError: x.value.isError, ...imagesField(x.value.images) }
          }
        } finally { finishWf?.(done) }
        group.forEach((g, k) => results.push({ toolCallId: g.toolCallId, toolName: g.toolName, ...done[k] }))
        i = j
        continue
      }
      const pj = reads.end(calls, i) // independent read-only calls run at once (same event order)
      if (pj > i + 1) { yield* reads.run(calls.slice(i, pj), results); i = pj; continue }
      const at = i
      i++
      yield { type: 'tool.call', toolCallId: c.toolCallId, name: c.toolName, input: c.input }
      const diagStep = batch ? { batch, flush: at === batch.last } : undefined
      const r: { output: string; isError: boolean; images?: ToolImage[] } = signal?.aborted
        ? { output: 'Interrupted by the user.', isError: true }
        : yield* runTool(c.toolCallId, c.toolName, c.input, diagStep)
      // the last edit of the step failed (or changed no file): the earlier ones are still checked, on its result
      if (batch && at === batch.last && batch.files.length && !signal?.aborted) {
        try {
          const diag = await diagnosticsAfterEdit(ctx, batch.files, { level: o.autoDiagnosticsLevel ?? 'errors', earlier: batch.edits, earlierOnly: true })
          if (diag) r.output += `\n\n${diag}`
        } catch {}
        batch.files = []
      }
      results.push({ toolCallId: c.toolCallId, toolName: c.toolName, ...r })
      yield { type: 'tool.result', toolCallId: c.toolCallId, name: c.toolName, output: r.output, isError: r.isError, ...imagesField(r.images) }
      if (c.toolName === 'TodoWrite' && !r.isError && ctx.todos) yield { type: 'todo.update', todos: ctx.todos }
    }
    // the model keeps making the same call and getting the same answer: say so, then stop the turn
    let loopStop: { tool: string; count: number } | undefined
    if (loopGuard) {
      for (const r of results) {
        const input = calls.find((c) => c.toolCallId === r.toolCallId)?.input
        const v = loopGuard.record(r.toolName, input, r.output)
        if (v.action === 'ok') continue
        if (v.action === 'stop') {
          loopStop ??= { tool: r.toolName, count: v.count }
          continue
        }
        r.output += `\n\n${loopWarning(r.toolName, v.count, loopGuard.stopAt)}`
        yield { type: 'loop.detected', tool: r.toolName, count: v.count, action: 'warned' }
      }
    }
    // a background job that ended meanwhile: tell the model on the last result instead of letting it poll
    const ended = jobs.list().filter((j) => j.status !== 'running' && !jobs.isNoticed(j.id))
    const notes: string[] = []
    for (const j of ended) {
      jobs.markNoticed(j.id)
      if (!results.some((r) => new RegExp(`\\b${j.id}\\b`).test(r.output))) notes.push(jobEndedNote(j))
    }
    // a background helper that finished meanwhile: its report rides on the last result
    if (results.length) for (const h of helpers.takeEnded()) notes.push(helperNote(h))
    if (notes.length && results.length) results[results.length - 1].output += `\n\n${notes.join('\n')}`
    store.append(id, {
      role: 'tool',
      content: results.map((r) => ({
        type: 'tool-result' as const,
        toolCallId: r.toolCallId,
        toolName: r.toolName,
        output: { type: 'text' as const, value: r.isError ? `Error: ${r.output}` : r.output },
        // image files ride along as bookkeeping; attachToolImages turns them into content per model call
        ...(imageMeta(r.images) ? { providerOptions: imageMeta(r.images) } : {}),
      })),
    })
    runMark({ phase: 'model', pending: [] })
    if (loopStop) {
      yield { type: 'loop.detected', tool: loopStop.tool, count: loopStop.count, action: 'stopped' }
      return 'loop'
    }
    return undefined
  }
}
