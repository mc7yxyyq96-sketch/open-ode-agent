// BL-306: independent read-only tool calls in one model step run at the same time.
// Only a fixed list of side-effect-free tools, only when the permission engine already allows the call (so no prompt
// can open twice at once), never with PreToolUse hooks (they may ask) and never for tools that stream progress.
// The event stream stays exactly as before (call 1, result 1, call 2, result 2, …): every call starts at once and
// its events are held until the earlier calls are through, so clients, transcripts and the eval gate see no change.
import type { AgentEvent } from '../events'
import type { HookRunner } from '../hooks'
import type { PermissionEngine } from '../permission/engine'
import type { ToolContext, ToolRegistry } from '../tools'
import type { ToolRun } from './tool-runner'

export const PARALLEL_READ_TOOLS: ReadonlySet<string> = new Set([
  'Read', 'Grep', 'Glob', 'RepoMap', 'CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls',
  'GoToDefinition', 'TypeInfo', 'Symbols', 'FindReferences', 'Diagnostics', 'WebSearch', 'WebFetch',
])
/** at most this many calls run together (8-core machines; Grep / LSP each start work of their own) */
export const MAX_PARALLEL_READS = 6

type Call = { toolCallId: string; toolName: string; input: unknown }
type RunTool = (toolCallId: string, name: string, input: unknown) => AsyncGenerator<AgentEvent, ToolRun>

export interface ParallelReadDeps {
  on: boolean
  registry: ToolRegistry
  permissions: PermissionEngine
  ctx: ToolContext
  hooks: HookRunner
  runTool: RunTool
  /** shape of one tool.result event (the loop adds image fields) */
  result: (c: Call, r: ToolRun) => AgentEvent
}

export function createParallelReads(d: ParallelReadDeps) {
  /** can this call run alongside its neighbours without anyone noticing? */
  function ok(c: Call): boolean {
    if (!PARALLEL_READ_TOOLS.has(c.toolName)) return false
    const t = d.registry.get(c.toolName)
    if (!t || t.kind !== 'read' || t.progress) return false
    const parsed = t.inputSchema.safeParse(c.input)
    if (!parsed.success) return false
    try {
      return d.permissions.evaluate(t.subject(parsed.data, d.ctx)).decision === 'allow'
    } catch {
      return false
    }
  }
  /** index after the run of parallel-safe calls starting at `i` (≤ i + 1 = run it the normal way) */
  function end(calls: Call[], i: number): number {
    if (!d.on || d.hooks.has('PreToolUse') || d.ctx.signal?.aborted) return i
    let j = i
    while (j < calls.length && j - i < MAX_PARALLEL_READS && ok(calls[j]!)) j++
    return j
  }
  /** run `group` at once; yields the same events, in the same order, as running them one by one */
  async function* run(group: Call[], results: Array<{ toolCallId: string; toolName: string } & ToolRun>): AsyncGenerator<AgentEvent> {
    const call = (k: number): AgentEvent => ({ type: 'tool.call', toolCallId: group[k]!.toolCallId, name: group[k]!.toolName, input: group[k]!.input })
    const done = yield* inOrder(group.map((c) => d.runTool(c.toolCallId, c.toolName, c.input)), call, (k, r) => d.result(group[k]!, r))
    for (const { k, value } of done) results.push({ toolCallId: group[k]!.toolCallId, toolName: group[k]!.toolName, ...value })
  }
  return { end, run, ok }
}

/**
 * Start every generator now; hand back their events in generator order (all of 0, then all of 1, …), each one
 * framed by `before(k)` and `after(k, value)`. Returns the values in order. A throw surfaces at its turn.
 */
export async function* inOrder<Y, R>(gens: AsyncGenerator<Y, R>[], before: (k: number) => Y, after: (k: number, v: R) => Y): AsyncGenerator<Y, Array<{ k: number; value: R }>> {
  type Slot = { events: Y[]; done: boolean; value?: R; error?: unknown; wake?: () => void }
  const slots: Slot[] = gens.map(() => ({ events: [], done: false }))
  let stopped = false
  const pump = async (k: number) => {
    const s = slots[k]!
    try {
      for (;;) {
        if (stopped) return
        const r = await gens[k]!.next()
        if (r.done) {
          s.value = r.value
          break
        }
        s.events.push(r.value)
        s.wake?.()
      }
    } catch (e) {
      s.error = e ?? new Error('tool failed')
    } finally {
      s.done = true
      s.wake?.()
    }
  }
  const pumps = gens.map((_, k) => pump(k))
  const out: Array<{ k: number; value: R }> = []
  try {
    for (let k = 0; k < gens.length; k++) {
      const s = slots[k]!
      yield before(k)
      for (;;) {
        while (s.events.length) yield s.events.shift()!
        if (s.done) break
        await new Promise<void>((r) => (s.wake = r))
        s.wake = undefined
      }
      if (s.error !== undefined) throw s.error
      out.push({ k, value: s.value as R })
      yield after(k, s.value as R)
    }
    return out
  } finally {
    stopped = true
    // the consumer left early (or a call threw): let the rest end, they are reads and stop on the turn's signal
    for (const g of gens) void g.return(undefined as R).catch(() => {})
    void Promise.allSettled(pumps)
  }
}
