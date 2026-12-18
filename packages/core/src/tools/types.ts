import type { z } from 'zod'
import type { PermissionSubject } from '../permission/engine'
import type { BackgroundJobs } from './background'
import type { ToolImage } from '../context/images'
import type { SandboxPolicy, SandboxSupport } from '../sandbox'
import type { LspPool } from '../lsp/pool'
import type { AgentShell } from '../session/agent-shell'

export interface ToolContext {
  cwd: string
  /** absolute paths read in this session (write/edit require a prior read) */
  readFiles: Set<string>
  signal?: AbortSignal
  /** current task list (TodoWrite) */
  todos?: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>
  /** background shell jobs (Bash run_in_background, BashOutput, KillBash) */
  jobs?: BackgroundJobs
  /**
   * live output for the call being run (only set for tools with `progress: true`). Each chunk becomes a
   * `tool.progress` event; chunks are coalesced, so call it as often as output arrives.
   */
  progress?: (chunk: string) => void
  /** OS sandbox for Bash and background jobs (unset = no sandbox) */
  sandbox?: { policy: SandboxPolicy; support?: SandboxSupport }
  /** hand a foreground Bash command still running after `ms` over to `jobs` instead of killing it (unset = off) */
  autoBackground?: { ms: number; wakes: boolean }
  /**
   * does a deny rule forbid reading this absolute path with `tool`? Folder-wide tools (RepoMap,
   * CodeSymbol, CodeImpact, CodeCalls) use it to drop denied files inside the folder they scan. Unset = nothing denied.
   */
  readDenied?: (absPath: string, tool: string) => boolean
  /** why a deny rule forbids editing this absolute path (multi-file edits like RenameSymbol check each file) */
  editDenied?: (absPath: string) => string | undefined
  /**
   * a tool is about to change these files besides its subject paths (RenameSymbol) — the session snapshots
   * them for checkpoints/rewind. Only set while an edit tool runs.
   */
  editing?: (absPaths: string[]) => void
  /** language servers (default: the process-wide pool) */
  lsp?: LspPool
  /** P10: extra variables for Bash commands (a ticket worker's PATH stand-ins and execution variables) */
  commandEnv?: () => Record<string, string> | undefined
  /** A host can constrain the inherited environment for an isolated foreground command. */
  commandBaseEnv?: NodeJS.ProcessEnv
  /** Set to false for short-lived command records that should never spill raw output to disk. */
  spillOutput?: boolean
  /** Trusted host callback, separate from model-visible text. No invocation for background jobs. */
  onForegroundExit?: (code: number | null) => void
  /** the agent shell (folder + variables kept between Bash calls; main chats only) */
  shell?: AgentShell
}

export interface ToolResult {
  output: string
  isError?: boolean
  /**
   * image files that go with the output. Vision models get the pictures; text-only
   * models get a note with the path, so mention the path in `output` too.
   */
  images?: ToolImage[]
}

export interface AgentTool<I = any> {
  name: string
  description: string
  inputSchema: z.ZodType<I>
  kind: 'read' | 'edit' | 'exec'
  /** JSON Schema sent to the model instead of one derived from `inputSchema` (MCP tools) */
  jsonSchema?: Record<string, unknown>
  /** where the tool comes from, e.g. "mcp:inventory" (built-ins leave it unset) */
  source?: string
  /** describe the call for the permission engine */
  subject(input: I, ctx: ToolContext): PermissionSubject
  /**
   * look closer before the permission check (e.g. which page element a browser click hits) and report a
   * sensitive action — paying, sending, signing in, account changes, deleting — that must always be confirmed.
   */
  sensitive?(input: I, ctx: ToolContext): Promise<NonNullable<PermissionSubject['sensitive']> | undefined>
  /** optional human preview shown in permission prompts */
  preview?(input: I, ctx: ToolContext): Promise<string | undefined> | string | undefined
  execute(input: I, ctx: ToolContext): Promise<ToolResult>
  /** the tool streams live output through `ctx.progress` (it then gets its own copy of the context) */
  progress?: boolean
}

export function defineTool<I>(t: AgentTool<I>): AgentTool<I> {
  return t
}

export const MAX_OUTPUT_CHARS = 30_000

export function truncate(s: string, max = MAX_OUTPUT_CHARS): string {
  if (s.length <= max) return s
  const half = Math.floor(max / 2)
  return `${s.slice(0, half)}\n\n... [${s.length - max} characters truncated] ...\n\n${s.slice(-half)}`
}
