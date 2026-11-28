// send, config, files, usage and sub-agents (BL-342: split out of protocol.ts; types only, re-exported by protocol.ts)
import type { AgentEvent, MessageMatch, HookEntry, UsageDashboard, UsageSessionRow, HookLogEntry, HookStats, JobInfo, HelperInfo, McpServerStatus, PermissionMode, PlanExecuteMode, PlanRecord, GoalRecord, GoalRound, CheckResult, ProviderId, Session, SessionMeta, Starter, ThinkingLevel, WorkspaceProfile, SpendLimitStatus, StepInfo, ShellChange, SessionsDbStartNote } from '@ode/core'
import type { PermissionRuleListed, PermissionRulesError } from './protocol-sessions'
import type { AttentionKind } from './protocol-git'

type ModelMessage = ReturnType<Session['messages']>[number]

export type { PlanExecuteMode, PlanRecord, GoalRecord, GoalRound, CheckResult }

/** POST /api/sessions/:id/goal (BL-029b) */
export interface StartGoalBody {
  objective: string
  /** acceptance criteria, one per entry */
  criteria: string[]
  /** commands the app runs each acceptance round; a non-zero exit is a failure */
  checks?: string[]
  /** acceptance rounds, 1…6 (default 3) */
  maxRounds?: number
  /** mode to work in (default: the session's mode, or Ask before edits when it is in plan mode) */
  mode?: PlanExecuteMode
}

export interface StartGoalResponse {
  ok: true
  mode: PlanExecuteMode
  rounds: number
}

/** POST /api/sessions/:id/plan/execute (BL-029a) */
export interface ExecutePlanBody {
  /** mode to run the plan in (default `default`: ask before edits) */
  mode?: PlanExecuteMode
}

export interface ExecutePlanResponse {
  ok: true
  mode: PlanExecuteMode
  /** the user changed the document after the agent wrote it (the edited version is what runs) */
  edited: boolean
  /** the file is gone: the agent follows the plan from the conversation */
  missing: boolean
}

/** Events on a session's SSE stream: core events plus server-level ones, numbered per session. */
export type ServerEvent =
  | AgentEvent
  /** `index`: stored index of the turn's user message (rewind target) */
  /** `images` (BL-054): pictures the user attached to this message (saved files; fetch with GET /api/sessions/:id/image) */
  /** BL-246: `notRemembered` — the message asked not to be remembered (the composer switch, or saying so) */
  | { type: 'turn.start'; text: string; index?: number; images?: AttachedImage[]; notRemembered?: 'switch' | 'words' }
  /** the session was rewound to the user message at `index` (code, conversation or both); INV-2a: `kept` = files left as you changed them, `restorePoint` = what undo puts back; `session.rewind_undone` = it was undone */
  | { type: 'session.rewound'; index: number; code: boolean; conversation: boolean; prompt: string; restored: string[]; kept?: string[]; restorePoint?: number; /** INV-2b */ step?: StepInfo; /** INV-2c: a step + conversation rewind cut the chat mid-turn at this stored message (reload it) */ at?: number; /** INV-2d: the agent shell's folder / variables put back */ shell?: ShellChange } | { type: 'session.rewind_undone'; id: number; restored: string[]; kept: string[]; conversation: boolean; /** INV-2c: 'undo' = a redo; the chat came back / was cut again / had moved on; the point that reverses this */ kind?: 'rewind' | 'step' | 'undo' | 'edit'; chat?: 'restored' | 'cut' | 'changed'; redo?: number; /** INV-2d */ shell?: ShellChange }
  /** `providerLabel` (BL-104): the saved connection's name for `conn:` (or connection-backed built-in) providers */
  | { type: 'session.updated'; mode: PermissionMode; model: string; providerLabel?: string; thinking?: ThinkingLevel; /** BL-194: memory / lessons on for this chat now (effective) */ memory?: boolean; experience?: boolean; /** BL-202: switched mid-turn, not picked up by a step yet */ learningPending?: true; context?: { tokens: number; window: number; threshold: number } }
  | { type: 'hello'; busy: boolean }
  /** the pending-message list changed (steers waiting for the next model call, then queued turns) */
  | { type: 'queue.updated'; items: QueueItem[] }
  /** background shell jobs changed (started, printed output, ended); sent live, not replayed */
  | { type: 'jobs.updated'; jobs: JobInfo[] }
  /** BL-115c: background helpers changed (started, tool call, steered, ended); starts and ends are replayed */
  | { type: 'helpers.updated'; helpers: HelperInfo[] }
  /**
   * BL-115c: auto-continue (setting helpers.autoContinue). `started`: the idle chat starts a follow-up turn for these
   * finished helpers (a `turn.start` with the "[auto-continue]" text follows); `limit`: not started because three
   * automatic turns already ran since the last user message; `spend`: not started because the spend hard stop holds
   */
  | { type: 'helpers.continue'; action: 'started' | 'limit' | 'spend'; helpers: string[] }
  /**
   * BL-111: today's paid spend vs the daily limit. `warned`: near (80%) or over (warn-only); `refused`: hard stop
   * kept queued work from starting; `stopped`: hard stop ended this turn after the call that crossed the limit
   */
  | { type: 'spend.limit'; action: 'warned' | 'refused' | 'stopped'; status: SpendLimitStatus } | ({ type: 'turn.budget'; action: 'paused' | 'continued' | 'stopped' } & import('@ode/core').TurnBudgetAsk) // INV-6c: the per-turn budget paused / went on / ended this turn
  /**
   * BL-218: the chat's permission rules followed a settings file edited outside the Permissions panel (by hand, git,
   * another app). `changed`: the rules in force changed (`added` / `removed` file rules); `error`: a file can't be used
   * (bad JSON or rule) and the rules from before stay in force; neither: a broken file was fixed with no rule change.
   * Live only (a view that connects later reads GET …/permissions/rules).
   */
  | { type: 'permissions.rules'; changed: boolean; files: Array<{ path: string; source: 'user' | 'project' | 'local' }>; added: PermissionRuleListed[]; removed: PermissionRuleListed[]; error?: PermissionRulesError }

export type WireEvent = ServerEvent & {
  seq: number
  costUSD?: number // server-side estimate for `usage` events (DeepSeek only for now)
}

/**
 * A message typed while the agent was busy. `steer`: added to the running turn before its next model call.
 * `queue`: sent as a new turn once the current one finishes (queued turns wait after a stop or an error).
 */
export interface QueueItem {
  id: string
  /** may be empty when `images` are given */
  text: string
  kind: 'queue' | 'steer'
  at: string
  /** BL-054c: images that go with the message (already saved; thumbnails via GET /api/sessions/:id/image) */
  images?: AttachedImage[]
  /** BL-246: sent with the "Don't remember this message" switch on (kept until it runs) */
  remember?: false
}

/** POST /api/sessions/:id/messages. Without `delivery`, a busy session answers 409. */
export interface SendBody {
  /** may be empty when `attachments` are given */
  text: string
  /** when a turn is running: `queue` (default for the desktop) runs it afterwards, `steer` injects it */
  delivery?: 'queue' | 'steer'
  /**
   * BL-054: images for this message (PNG / JPEG / GIF / WebP, at most 6, 4.5 MB each, base64). BL-054c: also
   * allowed with `delivery` while a turn runs (they ride with the queued / steering message).
   */
  attachments?: Array<{ name?: string; mediaType?: string; data: string }>
  /** BL-115a: false = "don't remember this" (nothing from this message is suggested as a memory) */
  remember?: boolean
}

/** BL-054: an image the user attached, as recorded on the message */
export interface AttachedImage {
  path: string
  mediaType: string
  name?: string
  width?: number
  height?: number
  bytes?: number
}

export interface SendResponse {
  ok: true
  /** set when the message did not start a turn */
  pending?: QueueItem
}

/** PATCH /api/sessions/:id/queue/:itemId */
export interface UpdateQueueBody {
  text?: string
  /** move between "steer this turn" and "send after this turn" (steer needs a running turn) */
  kind?: 'queue' | 'steer'
  /** BL-054c: paths of attached images to take off the message (text or at least one image must remain) */
  removeImages?: string[]
}

export interface ModelInfo {
  name?: string
  description?: string
  badge?: string; vision?: boolean
  thinkingDefault?: ThinkingLevel; /** image / video model (messages become generation prompts); unset = chat */ kind?: 'image' | 'video'
}

export interface ProviderInfo {
  id: ProviderId
  models: string[]
  defaultModel: string
  /** BL-MODE-6: the model a Coding chat starts with until the user picks one there (a strong coder; unset = defaultModel) */
  codingModel?: string
  /** thinking levels this provider accepts (empty = no thinking control) */
  thinking: ThinkingLevel[]
  /** BL-052b: models whose levels differ from `thinking` (e.g. GLM-5 always thinks, Gemini 3 low/high); a level they lack is sent as the nearest one */
  modelThinking?: Record<string, ThinkingLevel[]>
  /**
   * Picker details per model (relay model lists): display name, one-line description, a badge
   * such as 限时免费, and the level the provider uses when none is picked (shown as the selected effort).
   */
  modelInfo?: Record<string, ModelInfo>
  available: boolean // API key env var present (the value never leaves the server)
  reachable?: false // t261u: a keyless model server (Ollama, LM Studio…) that did not answer just now; pickers leave it out
  keyEnv?: string
  /** display name (a saved connection's name); unset = the provider id */
  label?: string
  /** BL-050b: the saved connection behind this entry (`conn:<id>` providers, or the one backing a built-in) */
  connection?: { id: string; preset: string; protocol: string; tint?: string; enabled?: boolean; keySource?: 'stored' | 'env' | 'none' | 'missing' }
}

export interface ConfigResponse extends SessionsDbStartNote {
  version: string
  home: string
  providers: ProviderInfo[]
  modes: PermissionMode[]
  defaultProvider?: ProviderId
  /** BL-372: this computer can drive the screen (composer Screen control); false/undefined = grey the toggle out */
  screenAvailable?: boolean
}

export interface SessionSummary extends SessionMeta {
  updatedAt: string
  busy: boolean
  /** the running turn waits on the user (an approval or an AskUserQuestion), BL-084 */
  attention?: AttentionKind
  /** search hit context (GET /api/sessions?q=) */
  snippet?: string
  /** [start, end) ranges of the query terms in `snippet` */
  snippetRanges?: Array<[number, number]>
  matchedIn?: 'title' | 'cwd' | 'message'
  /** the best matching message: open the session at `match.index` */
  match?: MessageMatch
  /** how many messages of the session match */
  matchCount?: number
}

/** GET /api/sessions/:id/search?q= — every matching message of one session, in order */
export interface SessionSearchResponse {
  q: string
  matches: MessageMatch[]
}

export interface McpResponse {
  cwd: string
  /** settings files consulted, lowest precedence first */
  configFiles: string[]
  servers: McpServerStatus[]
}

/** GET /api/files?cwd= : workspace files for `@` mentions (ripgrep, respects .gitignore) */
export interface FilesResponse {
  cwd: string
  files: string[]
  /** directories with a trailing `/` */
  dirs: string[]
  truncated: boolean
}

/** BL-106: GET /api/file?cwd=&path= : one workspace file for the read-only code peek (Read limits apply) */
export type FilePeekResponse =
  | { ok: true; path: string; rel: string; text: string; lines: number; size: number; mtimeMs: number; truncated: boolean }
  | { ok: false; code: 'outside' | 'secret' | 'denied' | 'missing' | 'not-a-file' | 'binary'; rel: string; message: string }

/** BL-106c: GET /api/file/stat?cwd=&path= : size + mtime of a peekable file (same refusals as /api/file, nothing read) */
export type FileStatResponse =
  | { ok: true; rel: string; size: number; mtimeMs: number }
  | { ok: false; code: 'outside' | 'secret' | 'denied' | 'missing' | 'not-a-file' | 'binary'; rel: string; message: string }

/** BL-106e: a line around a match (only with `ctx`) */
export interface SearchContextLineRes {
  line: number
  text: string
  /** leading whitespace width (tab = 4) */
  indent: number
}

/** BL-106d: GET /api/search/files?cwd=&q=&regex=1&case=1&word=1&include=&exclude=&ctx=0..5 : text search in a workspace (peek limits apply; BL-106e: `ctx` context lines, cancelled when the request is aborted) */
export interface SearchFilesResponse {
  cwd: string
  files: { path: string; count: number; lines: { line: number; text: string; pre: number; ranges: [number, number][]; indent?: number; before?: SearchContextLineRes[]; after?: SearchContextLineRes[] }[] }[]
  total: number
  truncated: boolean
  skipped: { secret: number; denied: number }
  error?: string
  ms: number
}

/** GET /api/workspace?cwd= : a read-only project profile plus repo-derived starter prompts */
export interface WorkspaceResponse {
  cwd: string
  profile: WorkspaceProfile
  starters: Starter[]
}

/** GET /api/hooks: configured hooks for a workspace plus recent runs from the hook log */
export interface HooksResponse {
  cwd: string
  /** settings files that can hold hooks, lowest precedence first */
  configFiles: string[]
  /** hook log the runs come from */
  logFile: string
  hooks: (HookEntry & { stats?: HookStats })[]
  /** recent runs in this workspace, newest first */
  runs: HookLogEntry[]
  disabled: boolean
  /** files that set `disableAllHooks` */
  disabledBy: string[]
  /** the file the desktop toggle writes (.agent/settings.local.json) */
  localFile: string
}

/** GET /api/usage?days=&cwd=&tz=: paid model calls from the usage ledger */
export interface UsageResponse extends Omit<UsageDashboard, 'sessions'> {
  /** the ledger the numbers come from */
  file: string
  /** folder filter applied, if any */
  cwd?: string
  sessions: (UsageSessionRow & { title?: string; /** still in the session store (can be opened) */ exists: boolean })[]
}

/** GET /api/sessions/:id/agents: a sub-agent (Task) session */
export interface SubagentSummary {
  /** the child session id */
  id: string
  /** the parent's Task tool call */
  toolCallId?: string
  role: string
  description: string
  /** provider/model the child ran on */
  model: string
  createdAt: string
  updatedAt: string
  status: 'running' | 'done' | 'failed' | 'interrupted'
  steps?: number
  toolCalls?: number
  tokens?: number
  durationMs?: number
  /** estimated spend (paid providers only) */
  costUSD?: number
  messageCount?: number
}

/** GET /api/sessions/:id/agents/:childId */
export interface SubagentTranscript {
  agent: SubagentSummary
  messages: ModelMessage[]
}
