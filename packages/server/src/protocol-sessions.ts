// session detail, rewind, fork, model choices, permissions, jobs (split out of protocol.ts; types only, re-exported by protocol.ts)
import type { CommandExplanation, CommandShell, AuditSummary, PermissionAuditEntry, JobInfo, HelperInfo, PermissionMode, ProviderId, QuestionReply, Session, SessionMeta, ThinkingLevel, InterruptedRun } from '@ode/core'
import type { QueueItem, TurnControl } from './protocol-chat'

/** Only operational metadata. No prompts, output, queued text, commands or approval payloads. */
export interface WorkBackgroundItem {
  sessionId: string
  title?: string
  status: 'waiting' | 'running' | 'pausing' | 'paused' | 'queued' | 'recoverable' | 'failed'
  attention?: 'question' | 'approval' | 'budget'
  queued: number
  helpers: number
  jobs: number
  control?: TurnControl
  progress?: Pick<NonNullable<SessionMeta['workCheckpoint']>, 'stage' | 'completed' | 'total' | 'long' | 'autoResume' | 'recoveries'>
}

type ModelMessage = ReturnType<Session['messages']>[number]

export interface SessionDetail {
  /** A read-only retry transcript can refer to a checkout already cleaned up. */
  retryTranscript?: boolean
  checkTranscript?: boolean
  meta: SessionMeta
  mode: PermissionMode
  busy: boolean
  messages: ModelMessage[]
  /** messages waiting: steers first, then queued turns */
  queue: QueueItem[]
  /** background shell jobs (Bash run_in_background), newest last */
  jobs: JobInfo[]
  /** background helpers (Task run_in_background), oldest first */
  helpers?: HelperInfo[]
  /** context size and window (present once the session has been built) */
  context?: { tokens: number; window: number; threshold: number }
  /** cumulative session token & USD spend hydrated from usage.jsonl (or live turns) */
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUSD: number }
  /** the model gets tool images (screenshots) as pictures; false = text-only, it gets the file paths */
  vision?: boolean
  /** text-only model with a vision relay: images are described by this model first */
  visionRelay?: string
  /** saved memories + Remember tool are on for this session */
  memory?: boolean
  /** set when the session overrides the memory.enabled setting */
  memoryOverride?: boolean
  /** learned lessons (approved experience + ProposeExperience) are on for this session (needs memory on) */
  experience?: boolean
  /** set when the session overrides the experience.enabled setting */
  experienceOverride?: boolean
  /** lessons would be on, but memory is off in this chat, so they are off too */
  experienceBlockedByMemory?: boolean
  /** the memory.enabled / experience.enabled settings a chat without its own switch follows */
  learningSettings?: { memory: boolean; experience: boolean }
  /** memory / lessons were switched while a turn runs; the agent picks it up before its next step */
  learningPending?: boolean
  /** the last turn was cut off by a crash / quit (nobody runs it now); the desktop shows a "Continue" card */
  interrupted?: InterruptedRun
}

/** POST /api/sessions/:id/interrupted/dismiss: "Not now" on the Continue card */
export interface DismissInterruptedResponse {
  ok: true
  /** false = there was nothing to repair */
  dismissed: boolean
}

export * from './protocol-rewind'

/** POST /api/sessions/:id/fork */
export interface ForkBody {
  /** stored index of a user message: the fork keeps everything before it; omit to copy the whole conversation */
  index?: number
  title?: string
}
/** take-over: hand a built-in browser tab to a session, or take it back with `session: null` */
export interface BrowserOwnerBody {
  session: string | null
}
export interface BrowserOwnerResponse {
  tab: { id: number; url: string; title: string; loading: boolean; owner?: string }
}

export interface ForkResponse {
  /** the new session (open it with GET /api/sessions/:id) */
  session: SessionDetail
  /** the user message the fork starts before, to edit and resend ('' for a full copy) */
  prompt: string
  copied: number
  checkpoints: number
}

export interface CompactBody {
  /** extra guidance for the summary, e.g. "keep the API design notes" */
  instructions?: string
}

export interface CreateSessionBody {
  /** project folder (absolute) */
  cwd?: string
  provider?: ProviderId
  model?: string
  mode?: PermissionMode
  thinking?: ThinkingLevel
  /** run the session in a new task worktree of the repo at `cwd` (`name` labels it and names the branch) */
  worktree?: { name?: string; base?: string }
  /** only these installed plugins (names) for this session; unset = every enabled plugin for the workspace */
  plugins?: string[]
  /** memory on/off for this session (unset = the memory.enabled setting) */
  memory?: boolean
  /** learned lessons on/off for this session (unset = the experience.enabled setting) */
  experience?: boolean
}


/** one model that may be picked, with the thinking levels it accepts (empty = no thinking control) */
export interface ModelChoiceModel {
  id: string
  thinking: ThinkingLevel[]
  /** feat/model-picker: display name, one-line description, badge (限时免费) and the provider's default level */
  name?: string
  description?: string
  badge?: string
  thinkingDefault?: ThinkingLevel
  /** list price in CNY per 1M tokens (off-peak); unset = not known (most connections) */
  price?: { inCny: number; cachedInCny: number; outCny: number }
  /** costs nothing (the mock / test model) */
  free?: boolean
}
/** a provider this computer can use right now (key set / connection on) and its enabled models */
export interface ModelChoice {
  provider: string
  /** saved connection name, if any (clients name built-ins themselves) */
  label?: string
  defaultModel: string
  models: ModelChoiceModel[]
}
/** what may be picked — no key names, folders or connection details */
export interface ModelChoicesResponse {
  choices: ModelChoice[]
  /** what a new chat gets when nothing is picked */
  defaultProvider?: string
  defaultModel?: string
  /** DeepSeek peak hours right now — listed DeepSeek prices are doubled */
  peakNow?: boolean
}

export interface UpdateSessionBody {
  mode?: PermissionMode
  provider?: ProviderId
  model?: string
  /** a level from the provider's `thinking` list, or null for the provider default */
  thinking?: ThinkingLevel | null
  /** rename (trimmed, 1–200 characters) */
  title?: string
  /** pin to the top of the list (clears archived) or unpin */
  pinned?: boolean
  /** move to / out of "Archived" (clears pinned); allowed while a turn runs */
  archived?: boolean
  /** only these installed plugins from the next turn on; null = every enabled plugin (409 during a turn) */
  plugins?: string[] | null
  /** memory on/off for this session; null = follow the memory.enabled setting (409 during a turn) */
  memory?: boolean | null
  /** learned lessons on/off for this session; null = follow the experience.enabled setting (409 during a turn) */
  experience?: boolean | null
  /** true = other chats' PastChats never search or open this chat; false = it may be found again (allowed while a turn runs) */
  keepOutOfPastChats?: boolean
}

/** GET /api/sessions/:id/export?format=markdown|json */
export interface ExportResponse {
  format: 'markdown' | 'json'
  /** suggested file name */
  filename: string
  mimeType: string
  content: string
  /** secrets hidden in `content` */
  redacted: number
}

/** GET /api/sessions/:id/permissions — the session's permission audit trail (sub-agents included), oldest first */
export interface PermissionAuditResponse {
  sessionId: string
  entries: PermissionAuditEntry[]
  summary: AuditSummary
  /** older decisions of this session not sent (ask again with `?until=` the oldest one's time) */
  earlier?: number
}

/** one chat named in GET /api/permissions (title from the session store; `missing` when it was deleted) */
export interface PermissionAuditChat {
  id: string
  title?: string
  cwd?: string
  missing?: boolean
}

/** GET /api/permissions?limit= — the permission audit trail of every chat, oldest first */
export interface PermissionAuditAllResponse {
  entries: PermissionAuditEntry[]
  summary: AuditSummary
  chats: PermissionAuditChat[]
  /** older decisions not sent (ask again with `?until=` the oldest one's time) */
  earlier?: number
}

/** where a permission rule comes from */
export type PermissionRuleSource = 'user' | 'project' | 'local' | 'session'

/** one rule in force for a session */
export interface PermissionRuleEntry {
  list: 'allow' | 'ask' | 'deny'
  rule: string
  source: PermissionRuleSource
}

/** GET /api/sessions/:id/permissions/rules — the rules in force for this chat (settings files + "don't ask again" + bot) */
export interface PermissionRulesResponse {
  sessionId: string
  mode: PermissionMode
  /** the shell the chat's commands run in here (decides how a command line is split) */
  shell: CommandShell
  rules: PermissionRuleEntry[]
  /** settings files, user first; `exists` false when the file isn't there */
  files: Array<{ source: 'user' | 'project' | 'local'; path: string; exists: boolean }>
  /** commands must be approved one by one (the chosen sandbox can't start here) */
  execApproval?: string
  /** a settings file whose rules can't be used now (`kept`: the chat keeps the rules it had before) */
  rulesError?: PermissionRulesError
}

/** a rule in one of the lists (no source) */
export interface PermissionRuleListed {
  list: 'allow' | 'ask' | 'deny'
  rule: string
}

/** why a settings file's permission rules can't be used (bad JSON, a bad rule) */
export interface PermissionRulesError {
  file: string
  message: string
  source?: 'user' | 'project' | 'local'
  /** the chat still uses the rules it had before the file broke */
  kept?: boolean
}

/** a rule to add or take out, and where it lives ("session" = only this chat, until it closes) */
export interface PermissionRuleRef {
  list: 'allow' | 'ask' | 'deny'
  rule: string
  source: 'user' | 'project' | 'local' | 'session'
}

/** POST /api/sessions/:id/permissions/rules/change — remove and/or add one rule; answers with fresh rules. */
export interface PermissionRuleChangeBody {
  remove?: PermissionRuleRef
  add?: PermissionRuleRef
}

export interface PermissionRuleChangeResponse extends PermissionRulesResponse {
  /** false when nothing changed (the rule was already there) */
  changed: boolean
  /** the settings files written, if any */
  wrote: string[]
}

/** POST /api/sessions/:id/permissions/check — what would happen if the agent ran `command` now (nothing is run) */
export interface PermissionCheckBody {
  /**
   * a shell command, or a tool call: `Edit(src/app.ts)`, `Read(.env)`, `WebFetch(https://…)` or just the
   * address, `mcp__server__tool`. The answer's explanation.call is set for tool calls.
   */
  command: string
  /** check this tool instead of reading `command` (then `command` is its target: a path, address or command) */
  tool?: string
  /** default: the shell commands run in on this computer */
  shell?: CommandShell
  /** default: the chat's mode */
  mode?: PermissionMode
}

export interface PermissionCheckResponse {
  command: string
  mode: PermissionMode
  explanation: CommandExplanation
}

export interface PermissionAnswerBody {
  decision: 'approve' | 'approve_always' | 'deny'
  message?: string
  /**
   * where an "always" rule is kept — this chat (session, the default), this project (project / local) or
   * every project (user). A rule that can't be saved there stays in this chat.
   */
  scope?: 'session' | 'project' | 'local' | 'user'
  edit?: { body: string } // approve an outbound draft with this text (only drafts; core answerProblem checks it)
}

/**
 * answering an approval / question that was answered a moment ago (a double tap, or two windows
 * answering together) → 409 with `code: 'already_answered'` and what the answer was, instead of a bare 404.
 */
export interface AlreadyAnsweredResponse {
  error: string
  code: 'already_answered'
  kind: 'approval' | 'question'
  /** approvals: the decision that was made (approve, approve_always, deny, deny_rule…) */
  decision?: string
  /** questions: the question was skipped (or the turn stopped) */
  skipped?: boolean
  /** ISO time of the earlier answer */
  at: string
}

/** POST /api/sessions/:id/questions/:requestId — one answer per question (`selected` option labels and/or `text`), or `{ skipped: true }` */
export type QuestionAnswerBody = QuestionReply

/** GET /api/sessions/:id/jobs/:jobId/output?since= : output from an absolute offset (the agent's own read cursor is untouched) */
export interface JobOutputResponse {
  job: JobInfo
  output: string
  /** characters before `since` that the ring buffer already dropped */
  missed: number
  /** pass as `since` to get only newer output */
  next: number
}
