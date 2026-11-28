// BL-301c: tool hang watchdog. A tool that never returns (a stuck MCP server, a shell child that ignores the kill,
// a browser page that never answers) used to freeze the whole turn: "stop" did nothing because the loop waited for the
// tool result forever. `guardedExecute` runs a tool and stops waiting when
//   - the turn is aborted and the tool has not ended within `abortGraceMs` (default 3 s), or
//   - the tool has run longer than `hangMs` (default 15 min; sub-agents, external agents and MCP tools, which have their
//     own limits, are exempt from this one).
// The loop then gets a normal error result (so the call stays paired with a result), the tool is told to stop through
// its own signal, and a late result or rejection from the abandoned call is swallowed.
import type { AgentTool, ToolContext, ToolResult } from '../tools/types'

export interface ToolWatchdogSettings {
  /** longest a single tool call may run before the turn stops waiting for it (default 900 000 ms; 0 = off) */
  hangMs?: number
  /** how long a tool gets to wind down after the turn is aborted (default 3 000 ms; 0 = off) */
  abortGraceMs?: number
}

export const WATCHDOG_DEFAULTS: Required<ToolWatchdogSettings> = { hangMs: 15 * 60_000, abortGraceMs: 3000 }

/** tools that legitimately run long under their own control (sub-agents, external coding agents) */
const NO_HANG_LIMIT = new Set(['Task', 'ExternalAgent'])

export const hangLimitApplies = (t: Pick<AgentTool, 'name' | 'source'>) => !NO_HANG_LIMIT.has(t.name) && !t.source?.startsWith('mcp:')

export class ToolHangError extends Error {
  constructor(readonly why: 'timeout' | 'abort', readonly ms: number) {
    super(why === 'abort' ? `did not stop within ${Math.round(ms / 100) / 10}s after the turn was stopped` : `did not finish within ${Math.round(ms / 1000)}s`)
    this.name = 'ToolHangError'
  }
}

/** run `t.execute`; resolves with the tool's result, or with an error result when the tool hangs */
export function guardedExecute(t: AgentTool, input: unknown, ctx: ToolContext, settings: ToolWatchdogSettings = {}): Promise<ToolResult> {
  const hangMs = settings.hangMs ?? WATCHDOG_DEFAULTS.hangMs
  const graceMs = settings.abortGraceMs ?? WATCHDOG_DEFAULTS.abortGraceMs
  const limit = hangMs > 0 && hangLimitApplies(t) ? hangMs : 0
  const outer = ctx.signal
  if (!limit && !(graceMs > 0 && outer)) return Promise.resolve().then(() => t.execute(input, ctx))
  // the tool sees its own signal: it ends on the turn's abort or on the watchdog's decision
  const own = new AbortController()
  const onOuter = () => own.abort(outer?.reason)
  if (outer?.aborted) onOuter()
  else outer?.addEventListener('abort', onOuter, { once: true })
  // a view of the session's context: reads and writes (`ctx.todos = ...`) go to the real object, only `signal` is ours
  const callCtx = new Proxy(ctx, { get: (target, key, recv) => (key === 'signal' ? own.signal : Reflect.get(target, key, recv)) })
  return new Promise<ToolResult>((resolve) => {
    let done = false
    let hangTimer: ReturnType<typeof setTimeout> | undefined
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const arm = () => { graceTimer = setTimeout(() => giveUp(new ToolHangError('abort', graceMs)), graceMs) }
    const finish = (r: ToolResult) => {
      if (done) return
      done = true
      clearTimeout(hangTimer)
      clearTimeout(graceTimer)
      outer?.removeEventListener('abort', onOuter)
      outer?.removeEventListener('abort', arm)
      resolve(r)
    }
    const giveUp = (e: ToolHangError) => {
      if (done) return
      own.abort(e)
      const interrupted = e.why === 'abort'
      finish({
        output: interrupted
          ? `Interrupted by the user. The tool ${t.name} ${e.message}; it may still be running in the background.`
          : `Tool ${t.name} ${e.message} and was stopped. It may still be running in the background; check the state before repeating the call.`,
        isError: true,
      })
    }
    if (limit) hangTimer = setTimeout(() => giveUp(new ToolHangError('timeout', limit)), limit)
    if (graceMs > 0 && outer) {
      if (outer.aborted) arm()
      else outer.addEventListener('abort', arm, { once: true })
    }
    Promise.resolve()
      .then(() => t.execute(input, callCtx))
      .then(finish, (e) => finish({ output: `Tool ${t.name} failed: ${e?.message ?? e}`, isError: true }))
  })
}
