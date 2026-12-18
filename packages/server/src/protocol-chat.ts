// send, config, files, usage and sub-agents (split out of protocol.ts; types only, re-exported by protocol.ts)
import type { AgentEvent, MessageMatch, HookEntry, UsageDashboard, UsageSessionRow, HookLogEntry, HookStats, JobInfo, HelperInfo, McpServerStatus, PermissionMode, PlanExecuteMode, PlanRecord, GoalRecord, GoalRound, CheckResult, ProviderId, Session, SessionMeta, Starter, ThinkingLevel, WorkspaceProfile, SpendLimitStatus, StepInfo, ShellChange, SessionsDbStartNote } from '@ode/core'
import type { PermissionRuleListed, PermissionRulesError } from './protocol-sessions'
import type { AttentionKind } from './protocol-git'

type ModelMessage = ReturnType<Session['messages']>[number]

export type { PlanExecuteMode, PlanRecord, GoalRecord, GoalRound, CheckResult }
export type { WorkHistoryItem } from '@ode/core/work-memory'
export type { WorkLesson, WorkLessonPage, WorkLessonChange } from '@ode/core'
export type { WorkBaseline, WorkBaselinePage, WorkBaselineChange, BaselineSample, WorkInsight } from '@ode/core'
export type { WorkFilePreview } from '@ode/core'
export type { WorkLibraryItem, WorkLibraryPage, WorkLibraryQuery, WorkFileState } from '@ode/core'

/** POST /api/sessions/:id/goal */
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

/** POST /api/sessions/:id/plan/execute */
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

/** Cooperative suspension belongs to one foreground turn. Only "paused" means the generator is held. */
export interface TurnControl {
  id: string
  state: 'running' | 'requested' | 'paused'
}

/** Events on a session's SSE stream: core events plus server-level ones, numbered per session. */
export type ServerEvent =
  | AgentEvent
  /** `index`: stored index of the turn's user message (rewind target) */
  /** `images`: pictures the user attached to this message (saved files; fetch with GET /api/sessions/:id/image) */
  /** `notRemembered` — the message asked not to be remembered (the composer switch, or saying so) */
  | { type: 'turn.start'; text: string; index?: number; images?: AttachedImage[]; notRemembered?: 'switch' | 'words'; controlId?: string }
  | { type: 'turn.control'; control: TurnControl }
  | import('@ode/core').TeamControlEvent
  /** the session was rewound to the user message at `index` (code, conversation or both); `kept` = files left as you changed them, `restorePoint` = what undo puts back; `session.rewind_undone` = it was undone */
  | { type: 'session.rewound'; index: number; code: boolean; conversation: boolean; prompt: string; restored: string[]; kept?: string[]; restorePoint?: number; step?: StepInfo; /** a step + conversation rewind cut the chat mid-turn at this stored message (reload it) */ at?: number; /** the agent shell's folder / variables put back */ shell?: ShellChange } | { type: 'session.rewind_undone'; id: number; restored: string[]; kept: string[]; conversation: boolean; /** 'undo' = a redo; the chat came back / was cut again / had moved on; the point that reverses this */ kind?: 'rewind' | 'step' | 'undo' | 'edit'; chat?: 'restored' | 'cut' | 'changed'; redo?: number; shell?: ShellChange }
  /** `providerLabel`: the saved connection's name for `conn:` (or connection-backed built-in) providers */
  | { type: 'session.updated'; mode: PermissionMode; model: string; providerLabel?: string; thinking?: ThinkingLevel; /** memory / lessons on for this chat now (effective) */ memory?: boolean; experience?: boolean; /** switched mid-turn, not picked up by a step yet */ learningPending?: true; context?: { tokens: number; window: number; threshold: number } }
  | { type: 'hello'; busy: boolean }
  /** the pending-message list changed (steers waiting for the next model call, then queued turns) */
  | { type: 'queue.updated'; items: QueueItem[] }
  /** background shell jobs changed (started, printed output, ended); sent live, not replayed */
  | { type: 'jobs.updated'; jobs: JobInfo[] }
  /** background helpers changed (started, tool call, steered, ended); starts and ends are replayed */
  | { type: 'helpers.updated'; helpers: HelperInfo[] }
  /**
   * auto-continue (setting helpers.autoContinue). `started`: the idle chat starts a follow-up turn for these
   * finished helpers (a `turn.start` with the "[auto-continue]" text follows); `limit`: not started because three
   * automatic turns already ran since the last user message; `spend`: not started because the spend hard stop holds
   */
  | { type: 'helpers.continue'; action: 'started' | 'limit' | 'spend'; helpers: string[] }
  /**
   * today's paid spend vs the daily limit. `warned`: near (80%) or over (warn-only); `refused`: hard stop
   * kept queued work from starting; `stopped`: hard stop ended this turn after the call that crossed the limit
   */
  | { type: 'spend.limit'; action: 'warned' | 'refused' | 'stopped'; status: SpendLimitStatus } | ({ type: 'turn.budget'; action: 'paused' | 'continued' | 'stopped' } & import('@ode/core').TurnBudgetAsk) // the per-turn budget paused / went on / ended this turn
  /**
   * the chat's permission rules followed a settings file edited outside the Permissions panel (by hand, git,
   * another app). `changed`: the rules in force changed (`added` / `removed` file rules); `error`: a file can't be used
   * (bad JSON or rule) and the rules from before stay in force; neither: a broken file was fixed with no rule change.
   * Live only (a view that connects later reads GET …/permissions/rules).
   */
  | { type: 'permissions.rules'; changed: boolean; files: Array<{ path: string; source: 'user' | 'project' | 'local' }>; added: PermissionRuleListed[]; removed: PermissionRuleListed[]; error?: PermissionRulesError }

export type WireEvent = ServerEvent & {
  seq: number
  /** Server time (ms) at call, permission decision or result. Preserved across event replays. */
  toolEventAt?: number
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
  /** images that go with the message (already saved; thumbnails via GET /api/sessions/:id/image) */
  images?: AttachedImage[]
  /** sent with the "Don't remember this message" switch on (kept until it runs) */
  remember?: false
}

/** POST /api/sessions/:id/messages. Without `delivery`, a busy session answers 409. */
export interface SendBody {
  /** Request a validated checklist before running other actions. */
  planFirst?: true
  /** Explicit, one-turn team request. Only valid for an idle, non-plan chat with no queued work or images. */
  team?: import('@ode/core').TeamProfile
  /** If the desktop preview displayed a Git starting commit, check it again before planning. */
  developHead?: string
  /** Reject an element-specific request if the local input revision is no longer available. */
  liveBase?: { entry: string; digest: string; stack?: import('@ode/core').LiveStack }
  /** Explicit, one-turn preview and browser acceptance request. */
  visual?: import('@ode/core').VisualSpec
  /** Displayed destination when the user opted in to sending preview images. */
  visualRecipient?: string
  /** Latest completed WorkTeam id here, or an explicit project-history reference. */
  workResume?: string
  /** Resume an interrupted run in this chat. Exclusive with workResume and workResearch. */
  workRetry?: string
  /** One-turn opt-in to searching for pages in addition to explicit links. */
  workResearch?: true
  /** Opt this one fresh work turn into extended checks and eligible crash recovery. */
  workLong?: true
  /** Optional fresh-turn selection. An interrupted task restores its own mode. */
  workMode?: import('@ode/core').WorkMode
  /** may be empty when `attachments` are given */
  text: string
  /** when a turn is running: `queue` (default for the desktop) runs it afterwards, `steer` injects it */
  delivery?: 'queue' | 'steer'
  /**
   * images for this message (PNG / JPEG / GIF / WebP, at most 6, 4.5 MB each, base64). also
   * allowed with `delivery` while a turn runs (they ride with the queued / steering message).
   */
  attachments?: Array<{ name?: string; mediaType?: string; data: string }>
  /** false = "don't remember this" (nothing from this message is suggested as a memory) */
  remember?: boolean
}

/** an image the user attached, as recorded on the message */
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
  /** paths of attached images to take off the message (text or at least one image must remain) */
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
  /** the model a Coding chat starts with until the user picks one there (a strong coder; unset = defaultModel) */
  codingModel?: string
  /** thinking levels this provider accepts (empty = no thinking control) */
  thinking: ThinkingLevel[]
  /** models whose levels differ from `thinking` (e.g. GLM-5 always thinks, Gemini 3 low/high); a level they lack is sent as the nearest one */
  modelThinking?: Record<string, ThinkingLevel[]>
  /**
   * Picker details per model (relay model lists): display name, one-line description, a badge
   * such as 限时免费, and the level the provider uses when none is picked (shown as the selected effort).
   */
  modelInfo?: Record<string, ModelInfo>
  available: boolean // API key env var present (the value never leaves the server)
  reachable?: false // a keyless model server (Ollama, LM Studio…) that did not answer just now; pickers leave it out
  keyEnv?: string
  /** display name (a saved connection's name); unset = the provider id */
  label?: string
  /** the saved connection behind this entry (`conn:<id>` providers, or the one backing a built-in) */
  connection?: { id: string; preset: string; protocol: string; tint?: string; enabled?: boolean; keySource?: 'stored' | 'env' | 'none' | 'missing' }
}

export interface ConfigResponse extends SessionsDbStartNote {
  /** Servers without this flag would ignore the team option and run an ordinary turn instead. */
  teamTurns?: true
  /** A model-authored, read-only team with two or three independent workers. */
  dynamicTeamTurns?: true
  /** Explicit isolated development, separate from the read-only team profiles. */
  developTeamTurns?: true
  /** General tasks with scoped research, review and optional export. */
  workTeamTurns?: true
  workHistory?: true
  workLibrary?: true
  workPreview?: true
  /** Explicitly opened local projects, in a private browser separate from chat. */
  livePreview?: true
  visualChecks?: true
  visualRuntime?: true
  workLessons?: true
  workBaselines?: true
  workRetry?: true
  workResearch?: true
  workLong?: true
  workModes?: true
  planFirstTurns?: true
  version: string
  home: string
  providers: ProviderInfo[]
  modes: PermissionMode[]
  defaultProvider?: ProviderId
  /** this computer can drive the screen (composer Screen control); false/undefined = grey the toggle out */
  screenAvailable?: boolean
}

export interface SessionSummary extends SessionMeta {
  updatedAt: string
  busy: boolean
  /** the running turn waits on the user (an approval or an AskUserQuestion),*/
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

/** GET /api/file?cwd=&path=: one workspace file for the read-only code peek (Read limits apply) */
export type FilePeekResponse =
  | { ok: true; path: string; rel: string; text: string; lines: number; size: number; mtimeMs: number; truncated: boolean }
  | { ok: false; code: 'outside' | 'secret' | 'denied' | 'missing' | 'not-a-file' | 'binary'; rel: string; message: string }

/** GET /api/file/stat?cwd=&path=: size + mtime of a peekable file (same refusals as /api/file, nothing read) */
export type FileStatResponse =
  | { ok: true; rel: string; size: number; mtimeMs: number }
  | { ok: false; code: 'outside' | 'secret' | 'denied' | 'missing' | 'not-a-file' | 'binary'; rel: string; message: string }

/** a line around a match (only with `ctx`) */
export interface SearchContextLineRes {
  line: number
  text: string
  /** leading whitespace width (tab = 4) */
  indent: number
}

/** GET /api/search/files?cwd=&q=&regex=1&case=1&word=1&include=&exclude=&ctx=0..5: text search in a workspace (peek limits apply; `ctx` context lines, cancelled when the request is aborted) */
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
