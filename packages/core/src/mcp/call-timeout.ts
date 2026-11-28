/**
 * How long one MCP tool call may take, and what to say when it took longer.
 *
 * `timeout` in an mcpServers entry is in milliseconds (default 60 s). Very small numbers (`<= 300`) are read as seconds
 * (`"timeout": 120` meant two minutes, not 0.12 s), while sub-second millisecond values (`500`–`999` ms) and explicit
 * unit strings (`"500ms"`, `"120s"`) keep their exact meaning instead of jumping 1,000x.
 */
import type { McpServerConfig } from './config'

export const DEFAULT_CALL_TIMEOUT_MS = 60_000
/** Numbers <= 300 without units are treated as seconds shorthand (e.g. 2 -> 2s, 120 -> 2m, 300 -> 5m); >= 301 are ms (e.g. 500 -> 500ms). */
export const MAX_SECONDS_SHORTHAND = 300
const MIN_PROGRESS_TOTAL_MS = 10_000
const MAX_PROGRESS_TOTAL_MS = 60 * 60_000

export function callTimeoutMs(c: Pick<McpServerConfig, 'timeout'>): number {
  const raw = c.timeout as unknown
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return DEFAULT_CALL_TIMEOUT_MS
    const unitMatch = /^(\d+(?:\.\d+)?)\s*(ms|s)$/i.exec(trimmed)
    if (unitMatch) {
      const val = Number(unitMatch[1])
      if (!Number.isFinite(val) || val <= 0) return DEFAULT_CALL_TIMEOUT_MS
      return Math.max(1, Math.round(unitMatch[2]!.toLowerCase() === 's' ? val * 1000 : val))
    }
  }
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CALL_TIMEOUT_MS
  return Math.max(1, Math.round(n <= MAX_SECONDS_SHORTHAND ? n * 1000 : n))
}

/** a tool that keeps reporting progress may go on up to 10x its timeout (bounded between 10 s and 60 min) */
export function maxTotalMs(timeout: number): number {
  return Math.min(Math.max(timeout * 10, MIN_PROGRESS_TOTAL_MS), MAX_PROGRESS_TOTAL_MS)
}

export function fmtWait(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  if (ms < 120_000) return `${Math.round(ms / 100) / 10} s`
  return `${Math.round(ms / 6000) / 10} min`
}

/** the SDK's own timeout (McpError -32001); not the user pressing Stop */
export function timedOut(e: any): 'quiet' | 'total' | undefined {
  // -32001 is also what a remote server says for "Session not found": only the SDK's timeouts count here
  const msg = String(e?.message ?? '')
  if (e?.code !== -32001 || !/timed out|timeout/i.test(msg)) return undefined
  return e?.data?.maxTotalTimeout !== undefined || /Maximum total timeout/i.test(msg) ? 'total' : 'quiet'
}

export function timeoutMessage(server: string, tool: string, kind: 'quiet' | 'total', timeout: number, rawTimeout?: unknown): string {
  const head =
    kind === 'quiet'
      ? `MCP server "${server}" did not answer "${tool}" within ${fmtWait(timeout)}, so Open Ode Agent stopped waiting and told the server to cancel it.`
      : `"${tool}" on MCP server "${server}" was still working after ${fmtWait(maxTotalMs(timeout))} (it kept reporting progress), so Open Ode Agent stopped waiting and told the server to cancel it.`
  const rawDesc =
    rawTimeout !== undefined && rawTimeout !== null && String(rawTimeout).trim() !== '' && Number(rawTimeout) !== timeout
      ? `configured ${String(rawTimeout)} → ${timeout} ms`
      : `now ${timeout}`
  return `${head} It may already have done part of the work — check before repeating it. If this tool needs longer, set "timeout" (in ms, ${rawDesc}) for "${server}" in the MCP settings, then try again.`
}
