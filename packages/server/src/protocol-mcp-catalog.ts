// BL-383 / BL-383b / BL-383c: MCP catalog wire types (protocol-integrations.ts is near its size cap).

/** one write-only key field (vault id + env placeholder name) */
export interface McpPresetSecretView {
  vaultId: string
  env: string
  label: string
}

/** catalog fields of a preset (GET /api/mcp/presets) */
export interface McpPresetCatalogFields {
  /** browser | docs | web | memory | thinking | dev | time */
  category: string
  /** starts with `npx` (Node.js), `uvx` (Python, needs uv), or remote `http` */
  runner: 'npx' | 'uvx' | 'http'
  /** what it can touch, in a few words */
  access: string
  /** BL-383b: needs a key (vault or env); the value is never in the response */
  needsKey?: boolean
  /** BL-383b: every required key is available (vault or env) — never the values */
  hasKey?: boolean
  /** BL-383b: first write-only key field (kept for single-secret cards) */
  secret?: McpPresetSecretView
  /** BL-383c: all write-only key fields (Slack has two) */
  secrets?: McpPresetSecretView[]
  /** BL-383c: switched off for the open workspace folder (global entry stays) */
  workspaceOff?: boolean
  /** BL-383c: recent Test results for this catalog server (no secrets) */
  health?: McpHealthEntryView[]
}

/** BL-383c: one past check (ok/fail, latency, time, short error) */
export interface McpHealthEntryView {
  ok: boolean
  ms: number
  at: string
  error?: string
}

/** POST /api/mcp/presets/:id/check — start the server once, list its tools, stop it */
export interface McpPresetCheckResponse {
  id: string
  ok: boolean
  ms: number
  error?: string
  server?: { name: string; version: string }
  tools: Array<{ tool: string; description: string; readOnly?: boolean }>
  /** what was started (the saved entry, or the preset's own when it isn't added) */
  target: string
  /** BL-383c: history after this check (newest last) */
  health?: McpHealthEntryView[]
}

/** BL-383b: POST /api/mcp/presets/check-all — Test every catalog server once */
export interface McpPresetCheckAllResponse {
  results: McpPresetCheckResponse[]
  ok: number
  failed: number
  skipped: number
  ms: number
}

/** BL-383c: PUT /api/mcp/presets/:id/workspace — off for this folder only */
export interface McpPresetWorkspaceBody {
  cwd: string
  off: boolean
}
