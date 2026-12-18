import type { AgentTree } from './agent-depth'
import type { ChildMessageResult, ChildState, TeamCommand, TeamControl, TeamControlEvent } from '../agents/child-talk'
import type { InterruptedRun } from '../session/run-state'
import { type LanguageModel, type ModelMessage } from 'ai'
import { type CompactionSettings } from '../context/compact'
import { type AgentRole, type TaskLimits, type RoleModels, type RoleModelSource, BackgroundHelpers } from '../agents'
import type { AgentEvent, ApprovalDecision, RuleScope } from '../events'
import { HookRunner, type HooksConfig } from '../hooks'
import { type PluginContents } from '../plugins'
import { type BuiltSystemPrompt } from '../instructions/system-prompt'
import type { ReplyLanguage } from '../instructions/reply-language'
import { PermissionEngine, type PermissionMode, type PermissionRules } from '../permission/engine'
import { type CheckpointStore, type RewindOptions, type RewindPlan, type RewindResult } from '../session/checkpoints'
import { type SessionStore } from '../session/store'
import { type ToolImage, type VisionSettings } from '../context/images'
import { BackgroundJobs, ToolRegistry, type AgentTool } from '../tools'
import type { LspPool } from '../lsp/pool'
import { type LoopGuardSettings, type StreamSettings } from '../resilience'
import { type ToolWatchdogSettings } from './watchdog'
import { type PlanExecuteMode, type PlanRecord } from '../plan/document'
import { type GoalRecord, type GoalSpec } from '../goal'
import { type PermissionAuditSink } from '../permission/audit'
import { type SandboxPolicy, type SandboxSupport } from '../sandbox'
import { type QuestionReply, type UserQuestion } from '../tools/ask-user'
import { type LocalModelSettings } from '../context/local-model'

export interface SessionOptions {
  /** Bind image sharing to the saved destination and budget at the start of a development turn. */
  pinVisualDestination?: (id: string) => () => boolean
  /** @internal Installed only by the development scheduler in an isolated author. */
  authorVisual?: Pick<import('./author-visual').AuthorVisual, 'begin' | 'repair' | 'launchCommands' | 'invalidate' | 'framework'>
  /** Control changes may occur while a child is held and no generator can yield. */
  onTeamControl?: (event: TeamControlEvent) => void
  /** sending / publishing / pushing / paying / deleting always asks (default off; enterprise mode turns it on) */
  outboundGate?: boolean
  /** the host's Full access risk-switch check; without consent a Full access chat works like Auto (sub-agents copy it) */
  fullAccessGate?: () => boolean
  /** Auto-review — true = an ask the safety checks don't guard gets a quick model review first (asked each call) */
  autoReview?: () => boolean
  /** an ordinary chat finished a review (not used for bots) */
  onAutoReview?: (e: { allow: boolean }) => void
  /** Auto-review uses this model when it returns one; throw → ask (fail closed); unset / undefined = the chat's model */
  reviewModel?: () => LanguageModel | undefined
  model: LanguageModel
  /** display id, e.g. "anthropic/claude-sonnet-4-5" */
  modelId?: string
  cwd: string
  /** the session runs in an agent task worktree: told to the model so it commits on its branch */
  worktree?: { branch: string; root: string; base: string }
  mode?: PermissionMode
  rules?: PermissionRules
  tools?: AgentTool[]
  store?: SessionStore
  sessionId?: string
  /** override the generated system prompt */
  systemPrompt?: string
  skillDirs?: string[]
  home?: string
  /** Step cap for one turn. Omit (or `0`) for no cap. */
  maxSteps?: number
  /** tools added to the built-ins (or to `tools`), e.g. McpManager.tools() */
  extraTools?: AgentTool[]
  /** register the Skill tool when skills are found (default true) */
  skillTool?: boolean
  /** skill names this session must not see (per-bot Skills tab off list); empty / unset = all on */
  disabledSkills?: string[]
  /** plugins for this session (from `resolvePlugins`): their skills and agent roles are added; MCP servers go to the caller's McpManager */
  plugins?: PluginContents[]
  /** context compaction (auto at 80% of the model's window by default) */
  compaction?: CompactionSettings
  /** retries, backoff and timeouts for model calls */
  stream?: StreamSettings
  /** stop waiting for a tool that hangs or ignores a stop (defaults: 15 min, 3 s after stop) */
  toolWatchdog?: ToolWatchdogSettings
  /** run independent read-only calls of one step at once (default on; env ODE_PARALLEL_READS=0 turns it off) */
  parallelReads?: boolean
  /** withhold code-nav/LSP tool schemas until LoadCodeTools (default on for cloud; env ODE_DEFER_CODE_TOOLS=0 off) */
  deferCodeTools?: boolean
  /** stop a model that repeats the same tool call (default warn at 3, stop at 5); `false` turns it off */
  loopGuard?: LoopGuardSettings | false
  /** image tool results: { enabled (unset = by model id), maxImages, maxPixels } */
  vision?: VisionSettings
  /** speed-ups for a model on a local server (fast image reading, fast compaction, lean tools, context length) */
  localModels?: LocalModelSettings
  /** the model runs on a local server (unset = asked from the model: saved local connections say so) */
  localModel?: boolean
  /** offer the AskUserQuestion tool (default true; turn off for non-interactive runs) */
  askUser?: boolean
  /** only tools whose name passes are offered at all (a restricted preset, e.g. ticket mode's router session) */
  toolAllow?: (name: string) => boolean
  /** checked before a tool runs (after its input parses); a text refuses the call with that text */
  toolGuard?: (name: string, input: unknown) => string | undefined
  /** P10: extra variables for the commands this session runs (Bash and its jobs), asked per command */
  commandEnv?: () => Record<string, string> | undefined
  /** in plan mode, offer PresentPlan and save the plan to `.ode/plans/<session>.md` (default true; sub-agents never) */
  planTool?: boolean
  /**
   * background shell jobs (Bash run_in_background). Pass one to keep jobs alive across session rebuilds
   * (e.g. a model switch); by default the session creates its own.
   */
  jobs?: BackgroundJobs
  /** long foreground commands move to a background job after `ms` (`sessionAutoBackground`); unset = killed at the timeout */
  autoBackground?: { ms: number; wakes: boolean }
  /**
   * background helpers (Task with run_in_background). Pass one to keep helpers alive across session
   * rebuilds; by default the session creates its own.
   */
  helpers?: BackgroundHelpers
  /**
   * OS sandbox for Bash and background jobs (`resolveSandboxPolicy(settings.sandbox)`); unset or mode
   * "full" = none. `sandboxSupport` skips detection (tests, or a caller that already probed).
   */
  sandbox?: SandboxPolicy
  sandboxSupport?: SandboxSupport
  /**
   * commands need approval one by one, even in auto mode (`execApprovalFor(resolveSandbox(…))`: the saved
   * sandbox can't start here, or this system has none, and commands run without it). Sub-agents inherit it.
   */
  execApproval?: string
  /**
   * after a successful edit, ask the language server for errors in the edited files and append the new ones
   * to the tool result (off by default; silent when clean or when no server covers the file)
   */
  autoDiagnostics?: boolean
  /** 'warnings' makes auto-diagnostics list new warnings too (default 'errors') */
  autoDiagnosticsLevel?: 'errors' | 'warnings'
  /** language-server pool for the LSP tools (default: the process-wide shared pool) */
  lsp?: LspPool
  /** where file snapshots go (default: the store's checkpoint store, else in memory) */
  checkpoints?: CheckpointStore
  /** user hooks (from settings `hooks`); none by default */
  hooks?: HooksConfig
  /** settings `disableAllHooks`: plugin hooks don't run either */
  disableAllHooks?: boolean
  /** JSONL file every hook run is appended to (off when unset) */
  hookLog?: string
  /** base env for hook commands (default process.env; provider API keys are always removed) */
  hookEnv?: NodeJS.ProcessEnv
  /** permission audit trail (JSONL file and/or callback); off when unset */
  permissionAudit?: PermissionAuditSink
  /**
   * hide the user's real secret values (secret-looking env vars, registered vault keys) in tool output
   * before the model or the transcript sees it (default true)
   */
  redactToolOutput?: boolean
  /**
   * sub-agent roles for the Task tool. Default: built-ins plus `~/.ode/agents` and `.ode/agents` when
   * the session uses the built-in tools (`tools` unset); `false` turns the Task tool off.
   */
  agents?: AgentRole[] | false
  /**
   * model per role from Settings → Sub-agents (`agentModels`). A pinned model beats the role file and the
   * Task call's `model`; "inherit" always runs the role on this session's model.
   */
  roleModels?: RoleModels
  /**
   * long-term memory: the user's saved memories for this folder go into the system prompt and the Remember
   * tool is offered (default off here; the server and CLI turn it on from settings). Sub-agents never get it.
   */
  memory?: boolean
  /**
   * while memory is on, the end of a turn that went well suggests memories from the user's message
   * (stored as suggestions; only the user accepts them). Default true; false turns it off.
   */
  memoryAutoLearn?: boolean
  /**
   * while memory is on, the PastChats tool lets the agent search and read the user's earlier chats in `store`
   * (default on; false = the `memory.pastChats` setting is off). Sub-agents never get it.
   */
  pastChats?: boolean
  /** Recheck host privacy settings before reusing a result from a different chat. */
  canReadWorkHistory?: () => boolean
  canReadWorkLessons?: () => boolean
  /**
   * experience store — approved lessons from earlier successful runs go into the prompt and the agent may
   * propose new ones (ProposeExperience). Follows `memory` (default on when memory is on; false turns it off).
   */
  experience?: boolean
  /**
   * lessons that keep coinciding with chats that end badly (stuck in a loop / out of steps) are retired
   * automatically (default on; false = the `experience.autoRetire` setting is off: outcomes are still noted).
   */
  experienceAutoRetire?: boolean | (() => boolean)
  /**
   * reply in this language (resolved by the client from the `replyLanguage` setting and its interface
   * language; see `resolveReplyLanguage`). Change it later with `setReplyLanguage`. Sub-agents never get it
   * (their reports go to the parent model, which answers the user).
   */
  replyLanguage?: ReplyLanguage
  /** writer slots and per-turn cap for sub-agents */
  taskLimits?: Partial<TaskLimits>
  /** turn a model id ("provider/model" or a bare model) into a model, for roles/Task calls that pick one */
  resolveModel?: (id: string) => { model: LanguageModel; id: string }
  /** @internal sub-agents: text placed in front of the generated system prompt */
  agentPreamble?: string
  /**
   * keep an "always" rule the user approved in a settings file (scope project / local / user). Resolves once
   * the rule is in force in this session's engine (the host reloads the rules); throws to keep it in this chat only.
   */
  saveRule?: (rule: string, scope: Exclude<RuleScope, 'session'>) => Promise<void> | void
  /**
   * extra system-prompt text read before every model call (e.g. a team's role notes)
   */
  systemExtra?: () => string | undefined
  /** @internal sub-agents: record file snapshots in the parent's checkpoint (so rewinding the parent undoes them) */
  checkpointTo?: { sessionId: string; index: () => number }
  /** @internal sub-agents: file audit lines under the parent session, tagged with the role */
  auditTo?: { sessionId: string; agent: string }
  /** @internal this session's level in a sub-agent tree (main chat 0) and the tree's shared Task budget */
  agentDepth?: number
  agentTree?: AgentTree
  /** levels of sub-agents allowed (1–3); unset = the user's `agents.maxDepth` setting, default 1 */
  maxAgentDepth?: number
}

/** how an "always" answer is kept */
export interface RespondOptions {
  /** where the rule goes (default: this chat only) */
  scope?: RuleScope
  /** approve an outbound draft with this text instead (core `applyDraftEdit`; ignored for anything else) */
  edit?: { body: string }
}

export interface Session {
  id: string
  modelId: string
  permissions: PermissionEngine
  tools: ToolRegistry
  system: BuiltSystemPrompt
  messages(): ModelMessage[]
  /** the unfinished turn a crash left behind (undefined when the last turn ended cleanly or runs now) */
  interrupted(): InterruptedRun | undefined
  planFirstError(): string | undefined
  /** Validate the team against this live session before admitting the turn. */
  teamError(profile: TeamProfile, workResume?: string, workRetry?: string, workResearch?: true): string | undefined
  /** Check the live PastChats policy and, for a file check, Read permissions. */
  canReadWorkLibrary(absolute?: string): boolean
  workHistory(): { id: string; title: string; summary: string; updatedAt: string }[]
  /** Run one user turn; yields events until `done`. */
  send(text: string, opts?: SendOptions): AsyncGenerator<AgentEvent>
  /** Answer a pending `permission.request`. A deny `message` is passed back to the model. */
  respond(requestId: string, decision: ApprovalDecision, message?: string, opts?: RespondOptions): void
  /** ids of permission requests waiting for an answer */
  pendingRequests(): string[]
  /**
   * Answer a pending `question.request` (AskUserQuestion). Throws when the id is unknown or the reply
   * does not fit the questions (wrong count, unknown option, several picks on a single-choice question).
   */
  answerQuestion(requestId: string, reply: QuestionReply): void
  /** questions waiting for an answer */
  pendingQuestions(): Array<{ requestId: string; toolCallId: string; questions: UserQuestion[] }>
  setMode(mode: PermissionMode): void
  /** the OS sandbox Bash runs in now, and whether this machine supports it */
  sandbox(): { policy: SandboxPolicy; support: SandboxSupport }
  /** change the sandbox for the next commands (running background jobs keep theirs) */
  setSandbox(policy: SandboxPolicy): void
  /** the latest plan this session presented (plan mode), if any */
  plan(): PlanRecord | undefined
  /**
   * switch to `mode` and run the saved plan as a new turn (the document as it is on disk now, so
   * the user's edits count). Throws when there is no plan or a turn is running.
   */
  executePlan(mode: PlanExecuteMode, opts?: { signal?: AbortSignal }): AsyncGenerator<AgentEvent>
  /** the latest goal run, if any */
  goal(): GoalRecord | undefined
  /** goals this session ran before the latest one, oldest first (capped at 20) */
  pastGoals(): GoalRecord[]
  /**
   * Goal mode. Works on `spec.objective`, then runs up to `maxRounds` acceptance rounds (check
   * commands + a GoalVerdict from the agent), repairing only concrete failures. Yields one `done` at the end.
   * `mode` switches the permission mode first (plan mode can't edit, so it is refused).
   */
  runGoal(spec: GoalSpec, opts?: { mode?: PlanExecuteMode; signal?: AbortSignal; /** the caller already ran `goalCheckHookBlocks` (skip the start-up hook check) */ hooksChecked?: boolean }): AsyncGenerator<AgentEvent>
  /**
   * Goal check commands that the permission deny rules refuse. Checks run without an approval prompt (the user
   * wrote them), but deny rules still apply: `runGoal` throws when any check is refused, and every round
   * re-checks before running a command.
   */
  goalCheckDenials(checks: string[]): Array<{ command: string; reason: string }>
  /**
   * run the PreToolUse hooks (as a `Bash` call) for each check once, before a goal starts; the checks a
   * hook blocks (`by: 'hook'`). Clients call it after `goalCheckDenials` to refuse the goal up front. Each round
   * runs the hooks again before every check, so a hook that changes its mind later still stops it.
   */
  goalCheckHookBlocks(checks: string[], opts?: { signal?: AbortSignal }): Promise<Array<{ command: string; reason: string; by: 'hook' }>>
  /** what the model sees next call: the latest compaction summary plus the messages after it */
  contextMessages(): ModelMessage[]
  /** current context size (provider-reported where possible, otherwise estimated) */
  contextUsage(): { tokens: number; window: number; threshold: number }
  /** Summarize the history so far into one message (manual `/compact`). Refused while a turn runs. */
  compact(opts?: { signal?: AbortSignal; instructions?: string }): AsyncGenerator<AgentEvent, boolean>
  /**
   * Steer the running turn: the text is added as a user message before the next model call (after the
   * current tool calls finish). If the model is already writing its final answer, the turn continues with
   * one more step so the message is not lost. Returns the steer id. Throws when no turn is running.
   */
  steer(text: string, id?: string, images?: ToolImage[], remember?: boolean): string
  /** steering messages not yet delivered to the model */
  pendingSteers(): SteerItem[]
  /** withdraw an undelivered steering message; returns it, or undefined when it was already delivered */
  cancelSteer(id: string): SteerItem | undefined
  /** background shell jobs started by this session */
  readonly jobs: BackgroundJobs
  /** background helpers (sub-agents started with Task run_in_background) */
  readonly helpers: BackgroundHelpers
  /** talk to one of this chat's sub-agents (Task children): where it is, send it a message (steer / wake up), stop it */
  readonly childAgents: {
    state(childId: string): ChildState
    control(childId: string, command: TeamCommand): TeamControl | 'stopping'
    message(childId: string, text: string): ChildMessageResult
    stop(childId: string): Promise<boolean>
  }
  /** what rewinding to the user message at stored index `index` would restore and drop */
  rewindPreview(index: number): RewindPlan
  /**
   * Rewind to the user message at `index`: restore the files edited since (code), drop that message and
   * everything after it (conversation), or both. Refused while a turn runs. Shell side effects stay.
   */
  rewind(index: number, opts: RewindOptions): RewindResult
  /** user hooks configured for this session */
  readonly hooks: HookRunner
  /** sub-agent roles the Task tool offers (empty when it is off) */
  readonly agents: Array<AgentRole & { modelSource?: RoleModelSource; pinned?: string }>
  /** the model gets tool images (screenshots, image files) as pictures; otherwise their paths only */
  readonly vision: boolean
  /** model that describes images for this text-only session model (settings `vision.relay`), when set */
  readonly visionRelay?: string
  /** Explicit screenshot checks use only this session's own model or configured relay. */
  resolveVisualReviewer?(): Promise<import('../tools/vision-review').VisionReviewer | undefined>
  /** a turn is running */
  readonly busy: boolean
  /** long-term memory is on (memories in the prompt, Remember tool offered) */
  readonly memory: boolean
  /** the experience store is on (approved lessons in the prompt, ProposeExperience offered) */
  readonly experience: boolean
  /**
   * switch memory / lessons for this chat. While a turn runs it is applied before the agent's next step (the
   * prompt is rebuilt, the memory / lesson tools are hidden or offered, `learning.switched` is emitted); when idle, right
   * away. `memory` / `experience` above report the asked-for values; `learningPending` is true until a step picks it up.
   */
  setLearning(next: { memory?: boolean; experience?: boolean }): void
  readonly learningPending: boolean
  /** `steer()` would be accepted right now (a turn is running and has not finished) */
  readonly acceptsSteer: boolean
  /** the language replies are asked for (undefined = no hint; the model mirrors the user) */
  readonly replyLanguage: ReplyLanguage | undefined
  /** change the reply language; the system prompt is rebuilt when it changes (from the next model call) */
  setReplyLanguage(l: ReplyLanguage | undefined): void
}

/** the hidden note a message sent with the "Don't remember this message" switch carries for the model */
export const DONT_REMEMBER_NOTE = "The user turned on \"Don't remember this message\" for this message: don't save anything from it as a memory (no Remember call for it). It still counts for this conversation."

export type TeamProfile = 'brief' | 'code' | 'dynamic' | 'develop' | 'work'

export type WorkMode = 'quick' | 'council'

/** This also runs at the HTTP boundary before any provider is initialized. */
export function workModeError(text: unknown, opts: SendOptions) {
  if (opts.workMode === undefined) return
  if (opts.team !== 'work' || opts.workRetry !== undefined || (opts.workMode !== 'quick' && opts.workMode !== 'council'))
    return 'Choose a supported mode for a fresh general task.'
  if (opts.workMode === 'quick' && (opts.workLong !== undefined || opts.workResearch !== undefined ||
      opts.workResume !== undefined || typeof text !== 'string' || /(?:https?|ftp):\/\/|\bwww\./i.test(text)))
    return 'Quick checks require a local request without links, history, research or sustained execution.'
}

export interface SendOptions {
  /** Host-approved local preview for this development turn only. */
  visual?: import('../live-types').VisualSpec
  /** One validated checklist, followed by execution under ordinary permissions. */
  planFirst?: true
  /** One explicit team turn. Only develop can dispatch writers. Never inherited by a subsequent message. */
  team?: TeamProfile
  /** Only the id of the last completed work result in this chat, never caller-provided content. */
  workResume?: string
  /** Existing same-chat checkpoint, exclusive with new research or a prior selection. */
  workRetry?: string
  /** Allow the coordinator to propose new public searches. Network calls still require approval. */
  workResearch?: true
  /** One explicit, bounded long-running work turn. Resumption inherits this from its saved plan. */
  workLong?: true
  /** One-shot general task mode. Resuming uses the saved selection only. */
  workMode?: WorkMode
  /** @internal Claimed by the server only when recovering an eligible crashed work turn. */
  workAuto?: true
  /** Full Git commit captured by the host while admitting a development request. */
  developHead?: string
  signal?: AbortSignal
  /** hidden context for the model, sent with the user message (clients don't show it) */
  context?: string[]
  /**
   * images the user attached (already saved as files, e.g. by `saveAttachments`). They are recorded on
   * the user message's text part and reach vision models as pictures; text-only models get their paths.
   */
  images?: ToolImage[]
  /** false = "don't remember this": nothing from this message is suggested as a memory */
  remember?: boolean
  /**
   * the user turned on the "Don't remember this message" switch: same as `remember: false`, and the message is
   * tagged (meta.notRemembered, by 'switch') so every client shows it was honoured. Internal sends (goal / plan runs)
   * use plain `remember: false` and are not tagged.
   */
  dontRemember?: boolean
}

export interface SteerItem {
  id: string
  /** A steering message may go back into the queue after an interruption. */
  remember?: false
  /** may be empty when `images` are given */
  text: string
  at: string
  /** saved images that go with this message (recorded on the user message like `send` images) */
  images?: Array<ToolImage & { name?: string }>
}

/**
 * a detected server context above this is used as this (a slow self-hosted GPU would spend minutes
 * reading a 256K prompt; compaction keeps turns fast). A context set in Settings is used as set.
 */
export const SERVER_WINDOW_CAP = 131_072
