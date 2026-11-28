import type { PermissionMode } from './permission/engine'
import type { QuestionReply, UserQuestion } from './tools/ask-user'
import type { HookRun } from './hooks'
import type { ToolImage } from './context/images'
import type { PlanRecord } from './plan/document'
import type { OutboundDraft } from './permission/outbound-draft'
import type { CheckResult, GoalRecord, GoalRound } from './goal'

export type ApprovalDecision = 'approve' | 'approve_always' | 'deny'
/**
 * BL-280: where an "always" rule is kept: this chat only (session, the default), this project for everyone
 * (project: .ode/settings.json), this project on this computer only (local: .ode/settings.local.json) or every
 * project (user: ~/.ode/settings.json). Same scopes as the Permissions page.
 */
export type RuleScope = 'session' | 'project' | 'local' | 'user'
export const RULE_SCOPES: RuleScope[] = ['session', 'project', 'local', 'user']

/** Set on events a sub-agent produced (forwarded through the parent's event stream). */
export interface AgentRef {
  /** the child session id */
  id: string
  /** the parent's Task call that started it */
  toolCallId: string
  role: string
  /** BL-115c: set when the sub-agent is a background helper ("h-1") */
  helper?: string
}

export type SubagentStatus = 'done' | 'failed' | 'interrupted'

export type AgentEvent =
  | { type: 'session.start'; sessionId: string; model: string; mode: PermissionMode }
  | { type: 'step.start'; step: number }
  | { type: 'reasoning.delta'; text: string }
  | { type: 'reasoning.done'; text: string }
  | { type: 'message.delta'; text: string }
  | { type: 'message.done'; text: string }
  | { type: 'tool.call'; toolCallId: string; name: string; input: unknown; agent?: AgentRef }
  | {
      type: 'permission.request'
      requestId: string
      toolCallId: string
      name: string
      input: unknown
      reason: string
      /** Human-readable preview (diff for edits, command for bash). */
      preview?: string
      /** rule that "allow for this session" would add (BL-280: also offered for some commands outside the sandbox) */
      suggestedRule?: string
      /**
       * BL-091: the call runs outside the OS sandbox; the model's reason. Approve once only, unless suggestedRule is
       * set (BL-280: a `BashOutsideSandbox(...)` rule for this kind of command; dangerous commands never get one)
       */
      outsideSandbox?: string
      /** BL-098: a sensitive browser action (payment, send, sign-in, account change, delete); approve once only */
      sensitive?: { category: string; reason: string; site?: string }
      /**
       * BL-222: a built-in safety check asks (sudo, rm -rf, secret files, writes outside the workspace…). Rules and
       * auto mode can't skip it, so there is no "always" rule: approve_always counts as approve once.
       */
      safety?: true
      /** BL-355b: structured draft for an outbound / irreversible ask (mail, push, post, MCP send…) */
      draft?: OutboundDraft
      /** BL-270a: Auto-review looked first and still asks: its one-line reason (zh) */
      review?: string
      agent?: AgentRef
    }
  | {
      type: 'permission.result'
      requestId: string
      toolCallId: string
      decision: ApprovalDecision | 'allow' | 'deny_rule' | 'deny_hook'
      /** the user's reason when denying (or the hook's reason for deny_hook); it is passed back to the model */
      message?: string
      /** rule added by approve_always */
      rule?: string
      /** BL-280: where that rule was kept (unset = this chat) */
      scope?: RuleScope
      /** INV-7d: the outbound draft was approved with text the person changed */
      edited?: true
      /** BL-270a: allowed by Auto-review (decision 'allow'): its one-line reason (zh) */
      review?: string
      agent?: AgentRef
    }
  | {
      /** the agent asked the user something (AskUserQuestion); the turn waits for `session.answerQuestion()` */
      type: 'question.request'
      requestId: string
      toolCallId: string
      questions: UserQuestion[]
    }
  | { type: 'question.result'; requestId: string; toolCallId: string; reply: QuestionReply; aborted?: boolean }
  | {
      /**
       * BL-094c: live output of a running tool call (ExternalAgent streams its CLI's stdout/stderr). `text` is the new
       * output since the last event (append it); `elapsedMs` counts from the moment the tool started running. Not stored
       * in the transcript: the final `tool.result` carries the output.
       */
      type: 'tool.progress'
      toolCallId: string
      name: string
      text: string
      elapsedMs: number
      agent?: AgentRef
    }
  | { type: 'split.task'; toolCallId: string; task: import('./agents/split').SplitTaskState }
  | { type: 'tool.result'; toolCallId: string; name: string; output: string; isError: boolean; agent?: AgentRef; images?: ToolImage[]; imagesToModel?: boolean }
  | {
      /**
       * BL-054b: the session's text-only model got descriptions of images from the relay model (`vision.relay`).
       * Emitted before a model call when images were newly described or failed; a `usage` event with `model` follows.
       */
      type: 'vision.relay'
      model: string
      described: Array<{ path: string; name: string }>
      failed: Array<{ path: string; name: string; error: string }>
      /** descriptions reused from the cache in this call */
      cached: number
      durationMs: number
      agent?: AgentRef
    }
  | { type: 'todo.update'; todos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }> }
  | {
      type: 'usage'
      inputTokens: number
      outputTokens: number
      /** input tokens served from the provider's prompt cache */
      cacheReadTokens?: number
      /** input tokens written to the provider's prompt cache (Anthropic cache breakpoints, BL-052b) */
      cacheWriteTokens?: number
      reasoningTokens?: number
      /** wall time of the model call (request to last token), for tokens/s */
      durationMs?: number
      /** a sub-agent's model call */
      agent?: AgentRef
      /** model id when it differs from the session's (a sub-agent on another model) */
      model?: string
    }
  | {
      type: 'context.usage'
      /** tokens in the model context as of the last model call */
      tokens: number
      window: number
      /** auto compaction triggers at tokens >= window * threshold */
      threshold: number
    }
  | {
      type: 'context.compacting'
      reason: 'auto' | 'manual'
      tokens: number
      /** an automatic compaction of a chat that is not full: the model did not start answering this long chat in time (engine/slow-chat.ts) */
      cause?: 'slow'
    }
  | {
      type: 'context.compacted'
      reason: 'auto' | 'manual'
      beforeTokens: number
      afterTokens: number
      /** stored messages now represented by the summary */
      messagesCompacted: number
      summary: string
      /** message index the compaction covers up to (for transcript dividers) */
      index: number
    }
  | { type: 'context.compact_failed'; reason: 'auto' | 'manual'; message: string }
  | {
      /** steering messages were added to the conversation as one user message, before the next model call */
      type: 'steer.applied'
      ids: string[]
      text: string
      /** stored index of the new user message (rewind target) */
      index: number
      /** BL-054c: images attached to the steering messages (saved files; recorded on the new user message) */
      images?: Array<ToolImage & { name?: string }>
    }
  | {
      /** the turn ended before these steering messages reached the model (stop, error, step limit) */
      type: 'steer.unapplied'
      items: Array<{ id: string; text: string; at: string; images?: Array<ToolImage & { name?: string }> }>
    }
  | ({
      /** a user hook finished (see `HookRun`); `effect` says what it changed in the turn */
      type: 'hook.result'
      effect?: 'blocked_tool' | 'blocked_prompt' | 'continued' | 'stopped' | 'feedback' | 'context'
      agent?: AgentRef
    } & HookRun)
  | {
      /** a Task call started a sub-agent (its tool calls follow with `agent` set) */
      type: 'subagent.start'
      toolCallId: string
      agentId: string
      role: string
      description: string
      model: string
    }
  | {
      /** a planned Task call waits for the tasks it depends on (`depends_on`) before it starts */
      type: 'subagent.waiting'
      toolCallId: string
      /** the task's plan id, when it has one */
      taskId?: string
      waitingOn: string[]
    }
  | {
      type: 'subagent.done'
      toolCallId: string
      agentId: string
      role: string
      status: SubagentStatus
      steps: number
      toolCalls: number
      inputTokens: number
      outputTokens: number
      durationMs: number
      /** the child's final report (what the parent model gets, before the footer) */
      summary: string
    }
  | {
      /**
       * a model call failed in a way worth retrying (rate limit, 5xx, dropped connection, timeout); the loop waits
       * `delayMs` and calls again. `discarded`: the failed call had already streamed text/reasoning, which clients
       * should drop (the retry streams the step again from the start).
       */
      type: 'stream.retry'
      /** 1-based retry number and the most that will be tried */
      attempt: number
      maxAttempts: number
      delayMs: number
      kind: 'rate_limit' | 'server' | 'network' | 'timeout'
      status?: number
      message: string
      discarded: boolean
      /** BL-301b: a longer wait for the connection to come back (the normal retries ran out mid-turn); `attempt` counts these waits */
      resume?: true
    }
  | { /** a model call succeeded after `attempts` retries */ type: 'stream.recovered'; attempts: number }
  | {
      /**
       * the model repeated one tool call (same input, same result) `count` times this turn: at the warn threshold
       * the model is told so in the tool result; at the stop threshold the turn ends with `done` reason `loop`
       */
      type: 'loop.detected'
      tool: string
      count: number
      action: 'warned' | 'stopped'
    }
  /** BL-029a: plan mode saved the plan document (`document`: its text as written) */
  | { type: 'plan.saved'; plan: PlanRecord; document: string }
  /** the user started executing the plan (the mode has been switched; the turn follows) */
  | { type: 'plan.executed'; plan: PlanRecord; text: string }
  /** BL-029b: a goal run started (the work turn follows) */
  | { type: 'goal.started'; goal: GoalRecord }
  /** an acceptance round is verifying, or repairing the failures it found */
  | { type: 'goal.phase'; goal: GoalRecord; round: number; phase: 'verifying' | 'repairing' }
  /** a check command the user gave is running / finished */
  | { type: 'goal.check'; round: number; command: string; state: 'running' | 'passed' | 'failed'; result?: CheckResult }
  /** the verdict of an acceptance round */
  | { type: 'goal.verdict'; goal: GoalRecord; round: GoalRound }
  /** the goal run ended: passed, failed (out of rounds), inconclusive, stopped or error */
  | { type: 'goal.finished'; goal: GoalRecord }
  | { type: 'error'; message: string }
  /** BL-083: the turn ended well, so its ProposeExperience lessons were recorded as evidence (new candidates or +1 run) */
  /** BL-115a: the turn-end pass suggested memories from the user's message (pending until the user accepts them) */
  | { type: 'memory.suggested'; items: Array<{ id: string; text: string; scope: 'user' | 'project'; kind: 'preference' | 'fact'; confidence: number; seen: number; created: boolean }> }
  /** BL-196: lessons in this turn's prompt kept coinciding with chats that ended badly, so they were retired automatically (undo brings them back) */
  | { type: 'experience.retired'; items: Array<{ id: string; kind: 'rule' | 'skill'; title: string; failed: number; ok: number; reason: string }> }
  /** BL-198: lessons changed while this turn ran (retired / deleted / edited / approved elsewhere); the prompt was rebuilt before the next step */
  | { type: 'experience.refreshed'; items: Array<{ id: string; title: string; change: 'retired' | 'deleted' | 'edited' | 'approved' | 'removed' }> }
  /** BL-200: saved memories changed while this turn ran (added / edited / forgotten in the app or the terminal); the prompt was rebuilt before the next step. Memories this chat's own Remember saved are not listed (the agent already knows them). */
  | { type: 'memory.refreshed'; items: Array<{ id: string; text: string; scope: 'user' | 'project'; change: 'added' | 'edited' | 'forgotten' | 'removed' }> }
  /** BL-202: memory and/or lessons were switched on or off for this chat while this turn ran; applied from this step (counts = what the prompt now carries) */
  | { type: 'learning.switched'; memory: boolean; experience: boolean; changed: Array<'memory' | 'experience'>; memories: number; lessons: number }
  | { type: 'experience.recorded'; items: Array<{ id: string; kind: 'rule' | 'skill'; title: string; status: 'candidate' | 'active' | 'retired'; runs: number; ready: boolean; created: boolean }> }
  /** `blocked`: a UserPromptSubmit hook rejected the prompt (it was not stored or sent); `loop`: the loop guard stopped a repeating tool call */
  | { type: 'done'; reason: 'stop' | 'max_steps' | 'aborted' | 'error' | 'blocked' | 'loop'; /** model steps taken when the turn paused at the step cap */ steps?: number }
