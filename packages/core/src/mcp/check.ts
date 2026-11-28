import { McpManager, type McpServerStatus } from './manager'
import type { McpServerConfig } from './config'

/**
 * BL-383: "Test" for one MCP server. Starts only that server (a fresh connection, nothing shared with sessions),
 * lists its tools and closes it again. Never throws: a failure comes back as `ok: false` with the reason.
 * The first start of an npx / uvx server downloads the pinned package, so the default timeout is generous.
 */
export interface McpCheckResult {
  ok: boolean
  /** connect + list tools, ms */
  ms: number
  error?: string
  server?: { name: string; version: string }
  tools: Array<{ tool: string; description: string; readOnly?: boolean }>
}

export interface McpCheckOptions {
  cwd: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  now?: () => number
}

export async function checkMcpServer(name: string, config: McpServerConfig, o: McpCheckOptions): Promise<McpCheckResult> {
  const now = o.now ?? Date.now
  const t0 = now()
  const m = new McpManager({ [name]: { ...config, disabled: false } }, { cwd: o.cwd, env: o.env, connectTimeoutMs: o.timeoutMs ?? 90_000 })
  let st: McpServerStatus | undefined
  try {
    await m.start()
    st = m.status()[0]
  } finally {
    await m.close().catch(() => undefined)
  }
  const ms = Math.max(0, Math.round(now() - t0))
  if (!st || st.status !== 'connected') return { ok: false, ms, error: st?.error ?? 'did not start', tools: [] }
  return { ok: true, ms, server: st.server, tools: st.tools.map((t) => ({ tool: t.tool, description: t.description.split('\n')[0]!.slice(0, 200), ...(t.readOnly ? { readOnly: true } : {}) })) }
}
