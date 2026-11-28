// connections, server info, external agents, code index, sandbox, remote, GitHub (BL-342: split out of protocol.ts; types only, re-exported by protocol.ts)
import type { CodeIndexStatus, CodeIndexWarm, LspStatus } from '@ode/core'

// ---- BL-050a: provider connections (keys never appear in any response) ----
export interface ConnectionSummary {
  id: string
  name: string
  preset: string
  protocol: 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini'
  baseURL: string
  keyEnv?: string
  /** where the key comes from: stored in the OS keychain, an env var, not needed (local) or missing */
  key: 'stored' | 'env' | 'none' | 'missing'
  /** last 4 characters of a stored key, e.g. "••••3f9a" */
  keyHint?: string
  models: { id: string; enabled: boolean; contextWindow?: number }[]
  enabled: boolean
  /** this connection backs a built-in provider (deepseek / openai / anthropic) */
  builtin?: string
  /** sessions can use it now: on, has a key (or needs none) and, unless built-in, an enabled model */
  usable: boolean
  createdAt: string
  updatedAt: string
  refreshedAt?: string
  /** BL-282b: deploy choice saved for this connection (absent = automatic) */
  deploy?: 'self-hosted' | 'cloud'
  /** optional context window override (tokens) saved for models on this connection */
  contextWindow?: number
  /** INV-6d2: what the user pays on this connection, ¥ per 1M tokens (model id or `*` → in / cachedIn / out) */
  prices?: Record<string, { in: number; cachedIn?: number; out: number }>
  /** BL-291: sticky session-affinity cache routing (absent/true = enabled, false = disabled) */
  sessionAffinity?: boolean
  /** BL-282b: treated as a self-hosted model server (the choice, or decided from URL / models) */
  selfHosted: boolean
  /** BL-282b: why (see core `deployInfo`) */
  deployReason: string
}
export interface ConnectionsResponse {
  connections: ConnectionSummary[]
}
export interface ConnectionBody {
  name?: string
  preset?: string
  protocol?: ConnectionSummary['protocol']
  baseURL?: string
  keyEnv?: string | null
  models?: { id: string; enabled: boolean; contextWindow?: number }[]
  enabled?: boolean
  /** BL-282b: 'auto' or null = decide automatically */
  deploy?: 'auto' | 'self-hosted' | 'cloud' | null
  /** optional context window override (tokens); null clears it */
  contextWindow?: number | null
  /** INV-6d2: the connection's price table (¥ per 1M tokens); null or {} clears it */
  prices?: Record<string, { in: number; cachedIn?: number; out: number }> | null
  /** BL-291: sticky session-affinity cache routing; null resets to default (true) */
  sessionAffinity?: boolean | null
}
/** BL-282b: GET /api/connections/:id/server-info — what a self-hosted server says about itself */
export interface ServerInfoResponse {
  kind: 'ollama' | 'vllm' | 'sglang' | 'lmstudio' | 'llamacpp' | 'xinference' | 'unknown'
  model?: string
  contextWindow?: number
  contextSource?: string
  /** thinking switches this server refused (learned in this run) */
  refused: string[]
  /** the off switch was accepted but replies still carried reasoning (/no_think is used for Qwen3) */
  ignored: boolean
}
/** POST /api/connections/:id/probe-key: check a key before it is saved (it is not stored by this call) */
export interface ProbeKeyResponse {
  ok: boolean
  /** auth = key rejected; network / timeout = no answer (keep the last list) */
  kind?: 'auth' | 'network' | 'timeout' | 'not-found' | 'http' | 'html' | 'not-json' | 'unreachable' | 'empty'
  error?: string
  /** chat models the endpoint lists (retired ones dropped) */
  models: string[]
}
export interface ConnectionTestResponse {
  ok: boolean
  latencyMs: number
  status?: number
  error?: string
  /** BL-273c: why it failed, or `empty` when it answered with no models */
  kind?: 'auth' | 'not-found' | 'html' | 'not-json' | 'http' | 'timeout' | 'unreachable' | 'empty'
  /** models the endpoint listed */
  models: string[]
  /** refresh only: the merged list now saved */
  connection?: ConnectionSummary
  /** refresh only: ids that were not there before */
  added?: string[]
}

/** BL-070c: GET /api/code-index?cwd= (and POST /api/code-index/rebuild) — the RepoMap/code-tools index of a folder */
export type CodeIndexResponse = CodeIndexStatus
/** BL-MODE-6: POST /api/code-index/warm {cwd} — background load started / running / ready, or why not */
export type CodeIndexWarmResponse = CodeIndexWarm
/** BL-070c: DELETE /api/code-index?cwd= (one folder) or ?all=1 (every cached folder) */
export interface CodeIndexClearResponse {
  /** cache files deleted and their size */
  files: number
  bytes: number
  status?: CodeIndexResponse
}

/** BL-072c: GET /api/lsp?cwd= — known language servers, which run, recent failures, the auto-diagnostics switch */
export type LspStatusResponse = LspStatus
/** BL-072c: POST /api/lsp/start|restart|stop — ok=false with error when a server couldn't start */
export interface LspActionResponse {
  ok: boolean
  error?: string
  /** stop: how many servers were stopped */
  stopped?: number
  status: LspStatusResponse
}

/** BL-091: GET /api/sandbox?cwd= — the OS sandbox new sessions in that workspace get */
export interface SandboxResponse {
  /** effective policy (user settings, tightened by the workspace's) */
  policy: { mode: 'read-only' | 'workspace-write' | 'full'; network: boolean; writableRoots: string[] }
  /** BL-091c: the mode is the machine's default (no `sandbox.mode` in any settings file) or someone's choice */
  source: 'default' | 'settings'
  /** BL-091c: what an unset mode becomes here; `reason`/`fix` when the default couldn't turn the sandbox on */
  default: { mode: 'read-only' | 'workspace-write' | 'full'; reason?: string; fix?: string }
  /**
   * BL-209: the saved mode can't start on this machine (e.g. Windows), so new sessions run without the sandbox
   * and every command asks first; `policy` is then mode `full`. Fixed by picking Off (or the default).
   */
  fallback?: { from: 'read-only' | 'workspace-write' | 'full'; reason: string; fix?: string }
  /** what ~/.ode/settings.json says (the part Settings can change) */
  user: { mode?: 'read-only' | 'workspace-write' | 'full'; network?: boolean }
  support: { available: boolean; backend: 'bubblewrap' | 'seatbelt' | 'none'; path?: string; reason?: string; fix?: string; unverified?: boolean }
  /** cwd only: folders commands may write, and the spots inside them kept read-only */
  layout?: { writable: string[]; protect: string[] }
  settingsFile: string
}
/** BL-091: PUT /api/sandbox — only mode and network, in ~/.ode/settings.json */
export interface SandboxBody {
  /** null = forget the choice and use the default (BL-091c) */
  mode?: 'read-only' | 'workspace-write' | 'full' | null
  network?: boolean
}
