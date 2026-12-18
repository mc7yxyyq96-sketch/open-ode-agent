import { confirmedTodos } from '@ode/core/todo-history'
import { canMerge, changedFields, mergeChange, MODE_LABELS, settingsFromEvent, settingsText, type SessionSettings, type SettingsChange } from './settings'
import type { OutboundDraft, SpendLimitStatus } from '@ode/core'
import type { CheckResult, GoalRecord, GoalRound, HelperInfo, JobInfo, PlanExecuteMode, PlanRecord, QuestionAnswerBody, QueueItem, WireEvent } from '@ode/server'
import { foldMemoryRefreshed, type ExperienceRecordedItem, type ExperienceRefreshedItem, type ExperienceRetiredItem, type MemoryRefreshedItem, type MemorySuggestedItem, type SavedLessonNotice } from './state-lessons'
import { hookItem, isBackgroundTask, parseQuestionOutput, parseTaskOutput, QUESTION_TOOL, questionsOf, TASK_TOOL, type AskedQuestion, type HookItem } from './state-tools'
import { goalFailureCount, withPastGoal } from './state-goal'
import { stepPausedNotice } from './state-steps'
import { foldRewindUndone, foldRewound, type RewindNoticeInfo } from './state-rewind'
import { addTurnUsage, emptyTurnUsage, type TurnUsage } from './state-turn'
import { foldSpendEvent, settleBudget, type TurnBudgetItem } from './state-budget'
import { foldCompactionResult, type CompactionNoticeInfo } from './state-context'
export { withStepPause } from './state-steps'

// lesson rows, Task / hook / question helpers and goal helpers live in state-*.ts; re-exported unchanged
export { foldMemoryRefreshed, type ExperienceRecordedItem, type ExperienceRefreshedItem, type ExperienceRetiredItem, type MemoryRefreshedItem, type MemorySuggestedItem, type SavedLessonNotice } from './state-lessons'
export { describeHook, isBackgroundTask, parseQuestionOutput, parseTaskOutput, QUESTION_TOOL, questionsOf, TASK_TOOL, type AskedQuestion, type HookItem } from './state-tools'
export { GOAL_STATUS_LABEL, goalById, goalFailureCount, goalRunning, withPastGoal } from './state-goal'

export type TodoItem = { content: string; status: 'pending' | 'in_progress' | 'completed' }

export type ToolStatus = 'running' | 'awaiting' | 'done' | 'error' | 'denied'

export type ChatItem =
  /** `steered`: typed while the agent worked and added to the running turn */
  /** `index`: stored message index, the target for "Rewind to here" (unset for unsent/legacy items) */
  /** `blocked`: a UserPromptSubmit hook rejected it (never sent; the reason) */
  /** `images`: pictures the user attached */
  /** `notRemembered`: the message asked not to be remembered — with the composer switch or by saying so */
  | { kind: 'user'; id: string; text: string; steered?: boolean; index?: number; blocked?: string; images?: ToolImageInfo[]; notRemembered?: 'switch' | 'words' }
  /**
   * an automatic follow-up turn after background helpers finished (shown as a slim line, not a user bubble).
   * `skipped`: the chat did not continue on its own (`limit`: three in a row already; `spend`: the hard stop holds)
   */
  | { kind: 'auto-continue'; id: string; helpers: string[]; index?: number; skipped?: 'limit' | 'spend' }
  | { kind: 'assistant'; id: string; text: string; streaming: boolean }
  | { kind: 'reasoning'; id: string; text: string; streaming: boolean; startedAt?: number; ms?: number }
  | {
      kind: 'tool'
      id: string
      name: string
      input: any
      status: ToolStatus
      /** Server clock, starting after any permission decision. Older events have no clock. */
      callStartedAt?: number
      durationMs?: number
      output?: string
      isError?: boolean
      /** images the tool returned (screenshot, image file, MCP picture) */
      images?: ToolImageInfo[]
      /** whether the model got those images as pictures (false: text-only model, paths only; unset: unknown, e.g. reopened history) */
      imagesToModel?: boolean
      /** diff/command preview from the permission request */
      preview?: string
      permission?: { requestId: string; reason: string; suggestedRule?: string; decision?: string; message?: string; rule?: string; /** where an "always" rule was kept (unset = this chat) */ scope?: 'session' | 'project' | 'local' | 'user'; /** the agent's reason for running outside the OS sandbox (approve once only unless suggestedRule is set) */ outsideSandbox?: string; /** a sensitive browser action (payment, send, sign-in…): approve once only */ sensitive?: { category: string; reason: string; site?: string }; /** a built-in safety check asked (no "always" for it) */ safety?: true; draft?: OutboundDraft; /** an outbound draft approved with changed text */ edited?: true; /** Auto-review's reason — it let the step run (decision allow, no card) or still asked */ review?: string }
      /** AskUserQuestion: the questions, and the reply once given */
      question?: { requestId?: string; questions: AskedQuestion[]; reply?: QuestionAnswerBody; aborted?: boolean }
      /** PreToolUse / PostToolUse hook runs for this call */
      hooks?: HookItem[]
      /** Split: stable live snapshots for each isolated branch. */
      parallel?: import('@ode/core').SplitTaskState[]
      /** Task: the sub-agent this call started, with its own tool calls */
      agent?: SubagentInfo
      /** Task in a delegation plan: plan ids it is still waiting on before it starts (live only) */
      waitingOn?: string[]
      /**
       * live output while the call runs (ExternalAgent streams its CLI), tail-capped at LIVE_OUTPUT_MAX chars.
       * `elapsedMs` is the tool's clock at the last chunk and `at` the client time it arrived (elapsed now = elapsedMs + now − at).
       */
      live?: { text: string; elapsedMs: number; at: number; chunks: number; clipped?: boolean }
    }
  /** a hook run outside a tool call (UserPromptSubmit, Stop, SessionStart) that changed something or failed */
  | ({ kind: 'hook'; id: string } & HookItem)
  | { kind: 'error'; id: string; text: string }
  /**
   * the vision relay described images for the text-only model. `tokens`/`costUSD` come from the
   * usage event that follows; `failed` lists images it could not describe (or why the relay is unavailable).
   */
  | { kind: 'relay'; id: string; model: string; described: string[]; failed: Array<{ name: string; error: string }>; cached: number; durationMs: number; tokens?: number; costUSD?: number }
  /** `settings`: a mode/model/thinking change, for a structured row; `text` is its plain line */
  | { kind: 'notice'; id: string; text: string; settings?: SettingsChange; /** step cap: Continue resumes the same task */ resume?: { steps: number }; /** a rewind (undo button) */ rewind?: RewindNoticeInfo; /** pre-start compaction notice */ compaction?: CompactionNoticeInfo }
  /** the turn ended well, so its proposed lessons were recorded (new candidate, one more run, or ready to approve) */
  | { kind: 'experience'; id: string; items: ExperienceRecordedItem[] }
  /** lessons in this chat's prompt kept coinciding with chats that ended badly, so they were retired automatically */
  | { kind: 'experience-retired'; id: string; items: ExperienceRetiredItem[] }
  /** the lessons in this chat's prompt changed while the agent worked (followed from its next step) */
  | { kind: 'experience-refreshed'; id: string; items: ExperienceRefreshedItem[] }
  /** saved memories the user added / edited / forgot while the agent worked (used from its next step) */
  | { kind: 'memory-refreshed'; id: string; items: MemoryRefreshedItem[] }
  /** memory / lessons were switched on or off for this chat while the agent worked (applied from its next step) */
  | { kind: 'learning-switched'; id: string; memory: boolean; experience: boolean; changed: Array<'memory' | 'experience'>; memories: number; lessons: number }
  /** things the user said that could be remembered (suggestions; nothing is saved until accepted) */
  | { kind: 'memory'; id: string; items: MemorySuggestedItem[] }
  | {
      /**
       * a model call failed and is being retried. `state`: waiting for the next attempt, recovered (a later
       * attempt worked), failed (out of retries) or stopped (the user stopped the turn while it waited).
       */
      kind: 'retry'
      id: string
      state: 'waiting' | 'recovered' | 'failed' | 'stopped'
      attempt: number
      maxAttempts: number
      delayMs: number
      /** client clock: when the next attempt starts (for a countdown) */
      retryAt: number
      reason: 'rate_limit' | 'server' | 'network' | 'timeout'
      status?: number
      message: string
      /** a longer wait for the connection to come back mid-turn (`attempt` counts these waits) */
      resume?: true
    }
  | {
      /** the loop guard saw the same tool call (same input, same result) `count` times this turn */
      kind: 'loop'
      id: string
      tool: string
      count: number
      action: 'warned' | 'stopped'
    }
  /** today's paid spend reached 80% / the daily limit (warned), or hard stop refused or ended the work */
  | { kind: 'spend'; id: string; action: 'warned' | 'refused' | 'stopped'; status: SpendLimitStatus }
  | TurnBudgetItem
  /** the goal card (renders the session's goal from ChatState.goal) */
  | { kind: 'goal'; id: string; goalId: string }
  /** transcript divider where an acceptance round starts verifying or repairing */
  | { kind: 'goal-step'; id: string; round: number; maxRounds: number; phase: 'verifying' | 'repairing'; failures?: number }
  /** an acceptance round's verdict */
  | { kind: 'goal-verdict'; id: string; round: GoalRound; criteria: string[] }
  | {
      /** transcript divider: everything above was summarized for the model */
      kind: 'compaction'
      id: string
      status: 'running' | 'done' | 'failed'
      reason: 'auto' | 'manual'
      /** the chat was not full: the model did not start answering this long chat in time (core engine/slow-chat.ts) */
      cause?: 'slow'
      beforeTokens?: number
      afterTokens?: number
      messagesCompacted?: number
      summary?: string
      error?: string
    }

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>

export type ToolImageInfo = {
  path: string
  mediaType: string
  width?: number
  height?: number
  bytes?: number
  name?: string
  /** a vision relay model described it for the text-only session model (live only) */
  describedBy?: string
}

export type SubagentInfo = {
  control?: import('@ode/core').TeamControl
  id: string
  role: string
  description: string
  model?: string
  status: 'running' | 'done' | 'failed' | 'interrupted'
  steps?: number
  toolCalls?: number
  tokens?: number
  durationMs?: number
  /** when the child started (client clock; live only) */
  startedAt?: number
  /** estimated spend so far (paid providers only; live only) */
  costUSD?: number
  /** the child's final report (also the Task tool output, minus the stats footer) */
  summary?: string
  /** the child's tool calls, newest last (live only; not rebuilt from history) */
  items: ToolItem[]
}

export interface ChatState {
  items: ChatItem[]
  todos: TodoItem[]
  busy: boolean
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUSD: number }
  /** usage of the turn now running (or the last one), counted from its `turn.start`; undefined before the first live turn */
  turn?: TurnUsage
  turnControl?: import('@ode/server').TurnControl
  lastSeq: number
  /** context window usage from the latest model call (for the composer ring) */
  context?: { tokens: number; window: number; threshold: number }
  /** messages typed while busy: steers for the running turn first, then queued turns */
  queue: QueueItem[]
  /** background shell jobs (live via `jobs.updated`) */
  jobs: JobInfo[]
  /** background helpers (live via `helpers.updated`) */
  helpers: HelperInfo[]
  /** items.length when the current model step started: a retried step's partial output is cut back to here */
  stepMark?: number
  /** the session's saved plan (plan mode → PresentPlan), from `plan.saved` / session meta */
  plan?: PlanRecord
  /** the latest goal run, and its check commands in the current round (live) */
  goal?: GoalRecord
  goalChecks?: GoalCheckState[]
  /** earlier goals of this session, oldest first: their transcript cards stay (collapsed) */
  pastGoals?: GoalRecord[]
  /** the session's current mode/model/thinking (seeded on open, then from `session.updated`) */
  settings?: SessionSettings
}

export type GoalCheckState = { command: string; state: 'running' | 'passed' | 'failed'; result?: CheckResult }

export const emptyState = (init?: Partial<Pick<ChatState, 'context' | 'usage'>>): ChatState => ({
  items: [],
  todos: [],
  busy: false,
  usage: init?.usage ? { ...init.usage } : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 },
  lastSeq: 0,
  ...(init?.context ? { context: { ...init.context } } : {}),
  queue: [],
  jobs: [],
  helpers: [],
})

/** modes a plan can be executed in, with the labels the UI shows */
export const PLAN_MODES: Array<{ mode: PlanExecuteMode; label: string; hint: string }> = [
  { mode: 'default', label: 'Ask before edits', hint: 'Approve each edit and command' },
  { mode: 'acceptEdits', label: 'Accept edits', hint: 'Edits apply; commands still ask' },
  { mode: 'auto', label: 'Auto', hint: 'Run without asking (rules still apply)' },
  { mode: 'fullAccess', label: 'Full access', hint: 'No Approve prompts — only your deny rules block (Codex-style)' },
]
export const PLAN_MODE_LABEL = Object.fromEntries(PLAN_MODES.map((m) => [m.mode, m.label])) as Record<PlanExecuteMode, string>

/** the saved plan still waits to be executed (shown as the plan-ready strip) */
export const planPending = (plan: PlanRecord | undefined, mode: string): plan is PlanRecord => !!plan && mode === 'plan' && !plan.executedAt

/** @deprecated use MODE_LABELS from './settings' */
export const MODE_NAMES: Record<string, string> = MODE_LABELS

let n = 0
const clip = (t: string, max = 48) => {
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}
const uid = (p: string) => `${p}-${++n}`

/**
 * the helper ids of an automatic follow-up turn's text ("[auto-continue] Background helper h-1 finished. …"),
 * or undefined for a normal message. Mirrors core's `parseHelperContinue` (drift test in client tests).
 */
export function parseAutoContinue(text: string | undefined): string[] | undefined {
  if (typeof text !== 'string') return undefined
  const m = /^\[auto-continue\] Background (?:helpers?|jobs?) ((?:h|bg)-\d+(?:, (?:h|bg)-\d+)*) finished\./.exec(text.trim())
  return m ? m[1].split(', ') : undefined
}

function updateTool(items: ChatItem[], id: string, f: (t: Extract<ChatItem, { kind: 'tool' }>) => Partial<Extract<ChatItem, { kind: 'tool' }>>) {
  return items.map((it) => (it.kind === 'tool' && it.id === id ? ({ ...it, ...f(it) } as ChatItem) : it))
}

function finishStreaming(items: ChatItem[]) {
  return items.map((it) => ((it.kind === 'assistant' || it.kind === 'reasoning') && it.streaming ? { ...it, streaming: false } : it))
}

/** Fold a sub-agent's tool event into its Task card (same rules as top-level tool items). */
function applyChildEvent(st: ChatState, e: WireEvent & { agent: { toolCallId: string } }): ChatState {
  const { agent, seq: _seq, ...rest } = e as any
  return {
    ...st,
    items: updateTool(st.items, agent.toolCallId, (t) => {
      if (!t.agent) return {}
      const sub = applyEvent({ ...emptyState(), items: t.agent.items }, rest as WireEvent)
      return { agent: { ...t.agent, items: sub.items.filter((it): it is ToolItem => it.kind === 'tool') } }
    }),
  }
}

const CHILD_EVENTS = new Set(['tool.call', 'permission.request', 'permission.result', 'tool.result', 'hook.result', 'tool.progress'])

/** live output kept per tool call (the tail; the full output arrives with the result) */
export const LIVE_OUTPUT_MAX = 16_000

/** Append a `tool.progress` chunk to a tool's live output. */
export function appendLive(prev: ToolItem['live'], text: string, elapsedMs: number, at = Date.now()): NonNullable<ToolItem['live']> {
  let all = (prev?.text ?? '') + text
  let clipped = prev?.clipped
  if (all.length > LIVE_OUTPUT_MAX) {
    all = all.slice(-LIVE_OUTPUT_MAX)
    const nl = all.indexOf('\n')
    if (nl >= 0 && nl < 400) all = all.slice(nl + 1)
    clipped = true
  }
  return { text: all, elapsedMs, at, chunks: (prev?.chunks ?? 0) + 1, ...(clipped ? { clipped } : {}) }
}

/** Pure reducer: fold one server event into the chat state. */
export function applyEvent(s: ChatState, e: WireEvent): ChatState {
  if ('seq' in e && typeof e.seq === 'number') {
    if (e.type !== 'hello' && e.seq <= s.lastSeq) return s // duplicate from a replay
  }
  const st: ChatState = { ...s, lastSeq: e.type === 'hello' ? s.lastSeq : Math.max(s.lastSeq, e.seq ?? 0) }
  const last = st.items[st.items.length - 1]
  if ((e as any).agent && CHILD_EVENTS.has(e.type)) return applyChildEvent(st, e as any)
  switch (e.type) {
    case 'subagent.waiting':
      return { ...st, items: updateTool(st.items, e.toolCallId, () => ({ waitingOn: e.waitingOn })) }
    case 'subagent.start':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, () => ({
          waitingOn: undefined,
          agent: { id: e.agentId, role: e.role, description: e.description, model: e.model, status: 'running', ...(e.control ? { control: e.control } : {}), startedAt: Date.now(), items: [] },
        })),
      }
    case 'subagent.control':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, (t) =>
          t.agent?.id === e.agentId && t.agent.status === 'running' && t.agent.control
            ? { agent: { ...t.agent, control: e.control } } : {}),
      }
    case 'subagent.done':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, (t) => ({
          agent: {
            ...(t.agent ?? { id: e.agentId, role: e.role, description: '', items: [] }),
            status: e.status,
            control: undefined,
            steps: e.steps,
            toolCalls: e.toolCalls,
            tokens: e.inputTokens + e.outputTokens,
            durationMs: e.durationMs,
            summary: e.summary,
          },
        })),
      }
    case 'hello':
      return { ...st, busy: e.busy, turnControl: e.busy ? st.turnControl : undefined }
    case 'turn.control':
      return st.busy && st.turnControl?.id === e.control.id ? { ...st, turnControl: e.control } : st
    case 'turn.start': {
      st.turnControl = e.controlId ? { id: e.controlId, state: 'running' } : undefined
      const auto = parseAutoContinue(e.text)
      if (auto) return { ...st, busy: true, turn: emptyTurnUsage(), items: [...st.items, { kind: 'auto-continue', id: uid('ac'), helpers: auto, ...(e.index !== undefined ? { index: e.index } : {}) }] }
      return { ...st, busy: true, turn: emptyTurnUsage(), items: [...st.items, { kind: 'user', id: uid('u'), text: e.text, ...(e.index !== undefined ? { index: e.index } : {}), ...(e.images?.length ? { images: e.images } : {}), ...(e.notRemembered ? { notRemembered: e.notRemembered } : {}) }] }
    }
    case 'helpers.continue':
      // `started` is followed by the turn.start that draws the line; a skip gets its own line
      if (e.action === 'started') return st
      return { ...st, items: [...st.items, { kind: 'auto-continue', id: uid('ac'), helpers: e.helpers, skipped: e.action }] }
    case 'session.rewound':
      return foldRewound(st, e, uid('n'), clip)
    case 'session.rewind_undone':
      return foldRewindUndone(st, e)
    case 'reasoning.delta': {
      if (last?.kind === 'reasoning' && last.streaming)
        return { ...st, items: [...st.items.slice(0, -1), { ...last, text: last.text + e.text }] }
      // a streaming reasoning block that is not last (answer text arrived first): keep appending to it
      const open = st.items.findIndex((it) => it.kind === 'reasoning' && it.streaming)
      if (open >= 0) return { ...st, items: st.items.map((it, i) => (i === open && it.kind === 'reasoning' ? { ...it, text: it.text + e.text } : it)) }
      const r: ChatItem = { kind: 'reasoning', id: uid('r'), text: e.text, streaming: true, startedAt: Date.now() }
      // thinking always sits above the answer it led to, even if a provider streams it after the text began
      if (last?.kind === 'assistant' && last.streaming) return { ...st, items: [...st.items.slice(0, -1), r, last] }
      return { ...st, items: [...st.items, r] }
    }
    case 'reasoning.done':
      return {
        ...st,
        items: st.items.map((it) =>
          it.kind === 'reasoning' && it.streaming ? { ...it, streaming: false, ms: it.startedAt ? Date.now() - it.startedAt : undefined } : it,
        ),
      }
    case 'message.delta':
      if (last?.kind === 'assistant' && last.streaming)
        return { ...st, items: [...st.items.slice(0, -1), { ...last, text: last.text + e.text }] }
      return { ...st, items: [...finishStreaming(st.items), { kind: 'assistant', id: uid('a'), text: e.text, streaming: true }] }
    case 'message.done':
      if (last?.kind === 'assistant' && last.streaming)
        return { ...st, items: [...st.items.slice(0, -1), { ...last, text: e.text || last.text, streaming: false }] }
      return e.text ? { ...st, items: [...st.items, { kind: 'assistant', id: uid('a'), text: e.text, streaming: false }] } : st
    case 'tool.call':
      return {
        ...st,
        items: [...finishStreaming(st.items), { kind: 'tool', id: e.toolCallId, name: e.name, input: e.input, status: 'running', ...(e.toolEventAt != null ? { callStartedAt: e.toolEventAt } : {}) }],
      }
    case 'permission.request':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, (t) => ({
          status: 'awaiting',
          ...(t.callStartedAt != null ? { callStartedAt: undefined } : {}),
          preview: e.preview,
          permission: { requestId: e.requestId, reason: e.reason, suggestedRule: e.suggestedRule, ...(e.outsideSandbox !== undefined ? { outsideSandbox: e.outsideSandbox } : {}), ...(e.sensitive ? { sensitive: e.sensitive } : {}), ...(e.safety ? { safety: true as const } : {}), ...(e.draft ? { draft: e.draft } : {}), ...(e.review ? { review: e.review } : {}) },
        })),
      }
    case 'question.request':
      return {
        ...st,
        items: updateTool(finishStreaming(st.items), e.toolCallId, () => ({ status: 'awaiting', question: { requestId: e.requestId, questions: e.questions } })),
      }
    case 'question.result':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, (t) => ({
          status: e.aborted ? 'denied' : 'running',
          question: { ...(t.question ?? { questions: [] }), requestId: e.requestId, reply: e.reply, ...(e.aborted ? { aborted: true } : {}) },
        })),
      }
    case 'permission.result':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, (t) => ({
          status: e.decision === 'deny' || e.decision === 'deny_rule' || e.decision === 'deny_hook' ? 'denied' : 'running',
          ...(e.toolEventAt != null ? { callStartedAt: e.toolEventAt } : {}),
          permission: t.permission
            ? { ...t.permission, decision: e.decision, message: e.message, rule: e.rule, ...(e.scope ? { scope: e.scope } : {}), ...(e.edited ? { edited: true as const } : {}) }
            : e.decision === 'deny_rule'
              ? { requestId: e.requestId, reason: 'blocked by a deny rule', decision: e.decision }
              : e.decision === 'deny_hook'
                ? { requestId: e.requestId, reason: 'blocked by a PreToolUse hook', decision: e.decision, message: e.message }
                : e.review ? { requestId: e.requestId, reason: 'auto-review', decision: e.decision, review: e.review } : undefined,
        })),
      }
    case 'split.task':
      return { ...st, items: updateTool(st.items, e.toolCallId, (t) => ({ parallel: t.parallel?.some((task) => task.id === e.task.id) ? t.parallel.map((task) => task.id === e.task.id ? e.task : task) : [...(t.parallel ?? []), e.task] })) }
    case 'tool.progress':
      return { ...st, items: updateTool(st.items, e.toolCallId, (t) => ({ live: appendLive(t.live, e.text, e.elapsedMs) })) }
    case 'tool.result':
      return {
        ...st,
        items: updateTool(st.items, e.toolCallId, (t) => ({
          status: t.status === 'denied' ? 'denied' : e.isError ? 'error' : 'done',
          output: e.output,
          isError: e.isError,
          ...(t.status === 'running' && t.callStartedAt != null && e.toolEventAt != null && e.toolEventAt >= t.callStartedAt
            ? { durationMs: e.toolEventAt - t.callStartedAt } : {}),
          ...(e.images?.length ? { images: e.images, imagesToModel: e.imagesToModel } : {}),
        })),
      }
    case 'queue.updated':
      return { ...st, queue: e.items }
    case 'jobs.updated':
      return { ...st, jobs: e.jobs }
    case 'helpers.updated': {
      // a helper that ended without its own subagent.done reaching us (lost event, reconnect): settle its Task card
      const ended = new Map(e.helpers.filter((h) => h.status !== 'running').map((h) => [h.toolCallId, h] as const))
      const items = ended.size
        ? st.items.map((it) => {
            if (it.kind !== 'tool' || !it.agent || it.agent.status !== 'running') return it
            const h = ended.get(it.id)
            if (!h) return it
            const status = h.status === 'stopped' ? ('interrupted' as const) : h.status
            const agent = { ...it.agent, status, items: it.agent.items.map((c) => (c.status === 'running' || c.status === 'awaiting' ? { ...c, status: 'error' as const, output: c.output ?? 'Interrupted' } : c)) }
            return { ...it, agent }
          })
        : st.items
      return { ...st, helpers: e.helpers, items }
    }
    case 'steer.applied':
      return {
        ...st,
        // A steer received during a manual pause may land just after step.start.
        // Retrying a failed stream must not roll back that user message.
        ...(st.stepMark === st.items.length ? { stepMark: st.items.length + 1 } : {}),
        queue: st.queue.filter((q) => !e.ids.includes(q.id)),
        items: [...finishStreaming(st.items), { kind: 'user', id: uid('u'), text: e.text, steered: true, ...(e.notRemembered ? { notRemembered: e.notRemembered } : {}), ...(e.index !== undefined ? { index: e.index } : {}), ...(e.images?.length ? { images: e.images } : {}) }],
      }
    case 'todo.update':
      return { ...st, todos: e.todos }
    case 'vision.relay': {
      if ((e as { agent?: unknown }).agent) return st
      const paths = new Map(e.described.map((d) => [d.path, e.model]))
      const items = st.items.map((it) =>
        (it.kind === 'user' || it.kind === 'tool') && it.images?.some((i) => paths.has(i.path))
          ? ({ ...it, images: it.images.map((i) => (paths.has(i.path) ? { ...i, describedBy: e.model } : i)) } as ChatItem)
          : it,
      )
      const relay: ChatItem = {
        kind: 'relay',
        id: uid('v'),
        model: e.model,
        described: e.described.map((d) => d.name),
        failed: e.failed.map((f) => ({ name: f.name, error: f.error })),
        cached: e.cached,
        durationMs: e.durationMs,
      }
      return { ...st, items: [...items, relay] }
    }
    case 'usage': {
      const ag = (e as { agent?: { toolCallId: string } }).agent
      const lastItem = st.items[st.items.length - 1]
      if (!ag && e.model && lastItem?.kind === 'relay' && lastItem.model === e.model && lastItem.tokens === undefined) {
        const relay = { ...lastItem, tokens: e.inputTokens + e.outputTokens, ...(e.costUSD !== undefined ? { costUSD: e.costUSD } : {}) }
        // fold the cost onto the relay row, then count it in the totals as usual
        return applyEvent({ ...st, lastSeq: s.lastSeq, items: [...st.items.slice(0, -1), relay] }, e)
      }
      // a sub-agent's model call: also count it on its Task card (tokens while running, cost always)
      const items = ag
        ? updateTool(st.items, ag.toolCallId, (t) =>
            t.agent
              ? {
                  agent: {
                    ...t.agent,
                    ...(t.agent.status === 'running' ? { tokens: (t.agent.tokens ?? 0) + e.inputTokens + e.outputTokens } : {}),
                    ...(e.costUSD !== undefined ? { costUSD: (t.agent.costUSD ?? 0) + e.costUSD } : {}),
                  },
                }
              : {},
          )
        : st.items
      return {
        ...st,
        items,
        usage: {
          inputTokens: st.usage.inputTokens + e.inputTokens,
          outputTokens: st.usage.outputTokens + e.outputTokens,
          cacheReadTokens: st.usage.cacheReadTokens + (e.cacheReadTokens ?? 0),
          costUSD: st.usage.costUSD + (e.costUSD ?? 0),
        },
        ...(st.turn ? { turn: addTurnUsage(st.turn, e) } : {}),
      }
    }
    case 'context.usage':
      return { ...st, context: { tokens: e.tokens, window: e.window, threshold: e.threshold } }
    case 'context.compacting':
      return {
        ...st,
        busy: true,
        items: [...finishStreaming(st.items), { kind: 'compaction', id: uid('c'), status: 'running', reason: e.reason, ...(e.cause ? { cause: e.cause } : {}), beforeTokens: e.tokens }],
      }
    case 'context.compacted':
    case 'context.compact_failed':
      return foldCompactionResult(st, e, () => uid('n'))
    case 'hook.result': {
      // a goal check's Bash hooks are shown on the goal card (from the check result), not in the transcript
      if (e.toolCallId && /^goal-check-\d+-\d+$/.test(e.toolCallId)) return st
      const h = hookItem(e)
      if (e.toolCallId && st.items.some((it) => it.kind === 'tool' && it.id === e.toolCallId))
        return { ...st, items: updateTool(st.items, e.toolCallId, (t) => ({ hooks: [...(t.hooks ?? []), h] })) }
      if (e.effect === 'blocked_prompt') {
        // the prompt bubble stays (so it can be edited and resent) but it was never stored: no rewind target
        const i = st.items.map((it) => it.kind === 'user').lastIndexOf(true)
        const items = st.items.map((it, j) => {
          if (j !== i || it.kind !== 'user') return it
          const { index: _drop, ...rest } = it
          return { ...rest, blocked: e.message ?? 'blocked by a hook' }
        })
        return { ...st, items }
      }
      // quiet successful runs (a Stop hook at the end of every turn) stay out of the transcript
      if (h.outcome === 'ok' && h.effect !== 'context') return st
      return { ...st, items: [...finishStreaming(st.items), { kind: 'hook', id: uid('h'), ...h }] }
    }
    case 'step.start':
      return { ...st, stepMark: st.items.length }
    case 'stream.retry': {
      const mark = Math.min(st.stepMark ?? st.items.length, st.items.length)
      const prev = st.items.findIndex((it, i) => i >= mark && it.kind === 'retry')
      const retry: ChatItem = {
        kind: 'retry',
        id: prev >= 0 ? st.items[prev].id : uid('rt'),
        state: 'waiting',
        attempt: e.attempt,
        maxAttempts: e.maxAttempts,
        delayMs: e.delayMs,
        retryAt: Date.now() + e.delayMs,
        reason: e.kind,
        ...(e.status !== undefined ? { status: e.status } : {}),
        message: e.message,
        ...(e.resume ? { resume: true as const } : {}),
      }
      // the failed attempt's half-streamed text is dropped: the retry streams the whole step again
      const kept = e.discarded ? st.items.slice(0, mark) : st.items.filter((_, i) => i !== prev)
      return { ...st, items: [...finishStreaming(kept), retry] }
    }
    case 'stream.recovered':
      return { ...st, items: st.items.map((it) => (it.kind === 'retry' && it.state === 'waiting' ? { ...it, state: 'recovered' as const, attempt: e.attempts } : it)) }
    case 'memory.suggested':
      return e.items.length ? { ...st, items: [...finishStreaming(st.items), { kind: 'memory', id: uid('ms'), items: e.items }] } : st
    case 'experience.recorded':
      return e.items.length ? { ...st, items: [...finishStreaming(st.items), { kind: 'experience', id: uid('xp'), items: e.items }] } : st
    case 'experience.retired':
      return e.items.length ? { ...st, items: [...finishStreaming(st.items), { kind: 'experience-retired', id: uid('xr'), items: e.items }] } : st
    case 'experience.refreshed': {
      if (!e.items.length) return st
      const last = st.items[st.items.length - 1]
      // several changes in a row (nothing said in between) fold into one row; the latest change of a lesson wins
      if (last?.kind === 'experience-refreshed') {
        const merged = [...last.items.filter((x) => !e.items.some((y) => y.id === x.id)), ...e.items]
        return { ...st, items: [...st.items.slice(0, -1), { ...last, items: merged }] }
      }
      return { ...st, items: [...finishStreaming(st.items), { kind: 'experience-refreshed', id: uid('xf'), items: e.items }] }
    }
    case 'memory.refreshed': {
      if (!e.items.length) return st
      const last = st.items[st.items.length - 1]
      // back-to-back changes (nothing said in between) fold into one row
      if (last?.kind === 'memory-refreshed') {
        const merged = foldMemoryRefreshed(last.items, e.items)
        return { ...st, items: merged.length ? [...st.items.slice(0, -1), { ...last, items: merged }] : st.items.slice(0, -1) }
      }
      const items = foldMemoryRefreshed([], e.items)
      return items.length ? { ...st, items: [...finishStreaming(st.items), { kind: 'memory-refreshed', id: uid('mf'), items }] } : st
    }
    case 'learning.switched': {
      if (!e.changed?.length) return st
      const last = st.items[st.items.length - 1]
      const next = { memory: e.memory, experience: e.experience, memories: e.memories, lessons: e.lessons }
      // back-to-back switches (nothing said in between) fold into one row: the latest state wins
      if (last?.kind === 'learning-switched') {
        const changed = (['memory', 'experience'] as const).filter((k) => last.changed.includes(k) || e.changed.includes(k))
        return { ...st, items: [...st.items.slice(0, -1), { ...last, ...next, changed }] }
      }
      return { ...st, items: [...finishStreaming(st.items), { kind: 'learning-switched', id: uid('ls'), ...next, changed: [...e.changed] }] }
    }
    case 'spend.limit':
    case 'turn.budget':
      return { ...st, items: foldSpendEvent(st.items, e, () => uid('sp'), finishStreaming) }
    case 'loop.detected':
      return { ...st, items: [...finishStreaming(st.items), { kind: 'loop', id: uid('lp'), tool: e.tool, count: e.count, action: e.action }] }
    case 'error':
      return {
        ...st,
        items: [...st.items.map((it) => (it.kind === 'retry' && it.state === 'waiting' ? { ...it, state: 'failed' as const } : it)), { kind: 'error', id: uid('e'), text: e.message }],
      }
    case 'done': {
      const settle = <T extends ChatItem>(it: T): T => {
        if (it.kind !== 'tool') return it
        let t = it as ToolItem
        // a background helper outlives the turn that started it; its card keeps going (approvals included)
        if (isBackgroundTask(t)) return it
        if (t.status === 'running' || t.status === 'awaiting') t = { ...t, status: 'error', output: t.output ?? 'Interrupted' }
        if (t.agent && (t.agent.status === 'running' || t.agent.items.some((c) => c.status === 'running' || c.status === 'awaiting')))
          t = { ...t, agent: { ...t.agent, control: undefined, status: t.agent.status === 'running' ? 'interrupted' : t.agent.status, items: t.agent.items.map(settle) } }
        return t as T
      }
      let items = finishStreaming(st.items)
        .map(settle)
        .map((it) => (it.kind === 'retry' && it.state === 'waiting' ? { ...it, state: 'stopped' as const } : it))
        .map(settleBudget)
      if (e.reason === 'aborted') items = [...items, { kind: 'notice', id: uid('n'), text: 'Stopped by you.' }]
      if (e.reason === 'max_steps') items = [...items, stepPausedNotice(uid('n'), e.steps)]
      return { ...st, busy: false, items, stepMark: undefined, turnControl: undefined }
    }
    case 'goal.started':
      return {
        ...st,
        goal: e.goal,
        goalChecks: [],
        ...(st.goal && st.goal.id !== e.goal.id ? { pastGoals: withPastGoal(st.pastGoals, st.goal) } : {}),
        items: [...st.items, { kind: 'goal', id: uid('g'), goalId: e.goal.id }],
      }
    case 'goal.phase': {
      const failures = e.phase === 'repairing' ? goalFailureCount(e.goal.rounds.at(-1)) : undefined
      return {
        ...st,
        goal: e.goal,
        goalChecks: e.phase === 'verifying' ? [] : st.goalChecks,
        items: [...finishStreaming(st.items), { kind: 'goal-step', id: uid('gs'), round: e.round, maxRounds: e.goal.maxRounds, phase: e.phase, ...(failures !== undefined ? { failures } : {}) }],
      }
    }
    case 'goal.check': {
      const list = [...(st.goalChecks ?? [])]
      const i = list.findIndex((c) => c.command === e.command)
      const next: GoalCheckState = { command: e.command, state: e.state, ...(e.result ? { result: e.result } : {}) }
      if (i >= 0) list[i] = next
      else list.push(next)
      return { ...st, goalChecks: list }
    }
    case 'goal.verdict':
      return { ...st, goal: e.goal, items: [...finishStreaming(st.items), { kind: 'goal-verdict', id: uid('gv'), round: e.round, criteria: e.goal.criteria }] }
    case 'goal.finished':
      return { ...st, goal: e.goal }
    case 'plan.saved':
      return { ...st, plan: e.plan }
    case 'plan.executed':
      return {
        ...st,
        plan: e.plan,
        items: [...finishStreaming(st.items), { kind: 'notice', id: uid('n'), text: `Executing plan “${clip(e.plan.title, 60)}” · ${PLAN_MODE_LABEL[e.plan.executedMode ?? 'default']}` }],
      }
    case 'session.updated': {
      const now = settingsFromEvent(e)
      const from = st.settings
      const context = e.context ? { tokens: e.context.tokens, window: e.context.window, threshold: e.context.threshold } : st.context
      let change: SettingsChange = { now, ...(from ? { from } : {}), changed: changedFields(now, from) }
      let items = st.items
      // nothing said since the last settings notice: fold this change into it (only one made the same way)
      const tail = items.at(-1)
      if (tail?.kind === 'notice' && tail.settings && canMerge(tail.settings, change)) {
        change = mergeChange(tail.settings, change)
        items = items.slice(0, -1)
      }
      if (from && !change.changed.length) return { ...st, settings: now, ...(context ? { context } : {}), items }
      return { ...st, settings: now, ...(context ? { context } : {}), items: [...items, { kind: 'notice', id: uid('n'), text: settingsText(change), settings: change }] }
    }
    default:
      return st
  }
}

type Part = { type: string; [k: string]: any }

/** images recorded on a stored tool-result part (core keeps them under providerOptions.agent.images) */
function imagesOfPart(p: Part): ToolImageInfo[] {
  const list = p.providerOptions?.agent?.images
  return Array.isArray(list) ? list.filter((x: any) => x && typeof x.path === 'string' && typeof x.mediaType === 'string') : []
}

const GOAL_STEP_RE = /^(?:Verify the goal · round (\d+) of (\d+)|Repair (\d+) failures? · round (\d+) of (\d+))$/

/** Rebuild chat items from persisted model messages (used when reopening a session). */
export function historyToItems(
  messages: Array<{ role: string; content: unknown }>,
  compactions: Array<{ index: number; reason: 'auto' | 'manual'; beforeTokens: number; afterTokens: number; summary: string }> = [],
  goal?: GoalRecord,
  /** earlier goals of the session (meta.pastGoals, oldest first): their cards and rounds are rebuilt too */
  pastGoals: GoalRecord[] = [],
  /** saved lesson chips (meta.lessonsRecorded): each goes where its turn ended (before stored message `index`) */
  lessons: ReadonlyArray<{ index: number; items: ExperienceRecordedItem[] }> = [],
  /** saved retired / changed-lesson rows (meta.lessonNotices), each where it happened */
  notices: ReadonlyArray<SavedLessonNotice> = [],
  /** user messages that asked not to be remembered (meta.notRemembered), by stored message index */
  notRemembered: ReadonlyArray<{ index: number; by: 'switch' | 'words' }> = [],
): { items: ChatItem[]; todos: TodoItem[] } {
  const notRem = new Map(notRemembered.map((e) => [e.index, e.by] as const))
  // a goal's verify / repair turns become dividers, with each round's verdict after its verify turn
  const goals = [...pastGoals.filter((g) => g.id !== goal?.id), ...(goal ? [goal] : [])]
  let nextGoal = 0
  let active: GoalRecord | undefined
  const shown = new Set<string>()
  const pushVerdict = (g: GoalRecord, r: GoalRound) => {
    items.push({ kind: 'goal-verdict', id: uid('gv'), round: r, criteria: g.criteria })
    shown.add(`${g.id}:${r.round}`)
  }
  let verdictDue: number | undefined
  const flushVerdict = () => {
    const r = verdictDue !== undefined ? active?.rounds.find((x) => x.round === verdictDue) : undefined
    if (r && active) pushVerdict(active, r)
    verdictDue = undefined
  }
  // checks-only rounds have no verify turn: their verdicts close the goal's part of the transcript
  const closeGoal = () => {
    flushVerdict()
    if (active) for (const r of active.rounds) if (!shown.has(`${active.id}:${r.round}`)) pushVerdict(active, r)
  }
  const items: ChatItem[] = []
  const todos = confirmedTodos(messages) ?? []
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>()
  let prevIndex = 0
  const dividers = [...compactions].sort((a, b) => a.index - b.index)
  const chips = lessons.filter((l) => Array.isArray(l?.items) && l.items.length && Number.isFinite(l.index)).sort((a, b) => a.index - b.index)
  const rows = notices
    .filter(
      (l) =>
        Number.isFinite(l?.index) &&
        (l.type === 'switched'
          ? Array.isArray(l.changed) && l.changed.length > 0
          : (l?.type === 'retired' || l?.type === 'refreshed' || l?.type === 'memory') && Array.isArray(l.items) && l.items.length > 0),
    )
    .sort((a, b) => a.index - b.index)
  const flushDividers = (upTo: number) => {
    // a turn's lesson chip comes before a compaction made at the same point (the chip ended that turn); a saved
    // retired / changed-lesson row comes after a chip at the same point (the live events arrive in that order)
    while ((chips.length && chips[0].index <= upTo) || (rows.length && rows[0].index <= upTo)) {
      if (chips.length && chips[0].index <= upTo && (!rows.length || chips[0].index <= rows[0].index)) {
        items.push({ kind: 'experience', id: uid('xp'), items: chips.shift()!.items.map((x) => ({ ...x })) })
        continue
      }
      const n = rows.shift()!
      // memories changed / memory or lessons switched while it worked
      if (n.type === 'memory') {
        const folded = foldMemoryRefreshed([], n.items)
        if (folded.length) items.push({ kind: 'memory-refreshed', id: uid('mf'), items: folded })
        continue
      }
      if (n.type === 'switched') {
        items.push({ kind: 'learning-switched', id: uid('ls'), memory: !!n.memory, experience: !!n.experience, changed: [...n.changed], memories: n.memories ?? 0, lessons: n.lessons ?? 0 })
        continue
      }
      if (n.type === 'retired') {
        items.push({ kind: 'experience-retired', id: uid('xr'), items: n.items.map((x) => ({ ...x })) })
        continue
      }
      // the latest change of a lesson wins, as the live rows fold
      const folded: ExperienceRefreshedItem[] = []
      for (const x of n.items) {
        const k = folded.findIndex((y) => y.id === x.id)
        if (k >= 0) folded.splice(k, 1)
        folded.push({ ...x })
      }
      items.push({ kind: 'experience-refreshed', id: uid('xf'), items: folded })
    }
    while (dividers.length && dividers[0].index <= upTo) {
      const c = dividers.shift()!
      items.push({
        kind: 'compaction',
        id: uid('c'),
        status: 'done',
        reason: c.reason,
        beforeTokens: c.beforeTokens,
        afterTokens: c.afterTokens,
        messagesCompacted: c.index - prevIndex,
        summary: c.summary,
      })
      prevIndex = c.index
    }
  }
  for (const [mi, m] of messages.entries()) {
    flushDividers(mi)
    const parts: Part[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : ((m.content as Part[]) ?? [])
    if (m.role === 'user') {
      // a rewind note for the model rides in its own part; it is not the user's text
      const text = parts.filter((p) => p.type === 'text' && !p.text.startsWith('<system-reminder>')).map((p) => p.text).join('')
      const step = active ? GOAL_STEP_RE.exec(text) : null
      if (step) {
        flushVerdict()
        const verify = step[1] !== undefined
        const round = Number(verify ? step[1] : step[4])
        items.push({ kind: 'goal-step', id: uid('gs'), round, maxRounds: Number(verify ? step[2] : step[5]), phase: verify ? 'verifying' : 'repairing', ...(verify ? {} : { failures: Number(step[3]) }) })
        if (verify) verdictDue = round
        continue
      }
      const starts = parts.some((p) => p.type === 'text' && p.text.startsWith('<system-reminder>Goal mode.'))
      const k = starts ? goals.findIndex((g, i) => i >= nextGoal && g.objective === text) : -1
      if (k >= 0) closeGoal()
      const images = parts.flatMap((p) => (p.type === 'text' ? imagesOfPart(p) : []))
      const auto = images.length ? undefined : parseAutoContinue(text)
      if (auto) {
        items.push({ kind: 'auto-continue', id: uid('ac'), helpers: auto, index: mi })
        continue
      }
      const by = notRem.get(mi)
      if (text || images.length) items.push({ kind: 'user', id: uid('u'), text, index: mi, ...(images.length ? { images } : {}), ...(by ? { notRemembered: by } : {}) })
      if (k >= 0) {
        active = goals[k]
        nextGoal = k + 1
        items.push({ kind: 'goal', id: uid('g'), goalId: active.id })
      }
    } else if (m.role === 'assistant') {
      for (const p of parts) {
        if (p.type === 'reasoning' && p.text) items.push({ kind: 'reasoning', id: uid('r'), text: p.text, streaming: false })
        else if (p.type === 'text' && p.text) items.push({ kind: 'assistant', id: uid('a'), text: p.text, streaming: false })
        else if (p.type === 'tool-call') {
          const t = { kind: 'tool' as const, id: p.toolCallId, name: p.toolName, input: p.input, status: 'done' as ToolStatus }
          tools.set(p.toolCallId, t)
          items.push(t)
          if (p.toolName === 'TodoWrite') t.status = 'running'
          if (p.toolName === QUESTION_TOOL) Object.assign(t, { question: { questions: questionsOf(p.input) } })
        }
      }
    } else if (m.role === 'tool') {
      for (const p of parts) {
        if (p.type !== 'tool-result') continue
        const t = tools.get(p.toolCallId)
        if (!t) continue
        const o = p.output
        const output = typeof o === 'string' ? o : o?.type === 'text' || o?.type === 'error-text' ? o.value : JSON.stringify(o?.value ?? o)
        // the loop stores failures as text prefixed with "Error: "
        const isError = o?.type === 'error-text' || o?.type === 'error-json' || /^Error: /.test(output ?? '')
        const text = isError ? (output ?? '').replace(/^Error: /, '') : output
        const images = imagesOfPart(p)
        if (images.length) t.images = images
        Object.assign(t, {
          output: text,
          isError,
          status: /^(The user denied|Permission denied|Interrupted|Blocked by a PreToolUse hook)/.test(text ?? '') ? 'denied' : isError ? 'error' : 'done',
        })
        const blocked = /^Blocked by a PreToolUse hook: ([\s\S]*)$/.exec(text ?? '')
        if (blocked) t.permission = { requestId: '', reason: 'blocked by a PreToolUse hook', decision: 'deny_hook', message: blocked[1] }
        if (t.name === TASK_TOOL) {
          const r = parseTaskOutput(text ?? '')
          if (r.sessionId)
            t.agent = {
              id: r.sessionId,
              role: r.role ?? String(t.input?.subagent_type ?? ''),
              description: String(t.input?.description ?? ''),
              status: r.status ?? 'done',
              toolCalls: r.toolCalls,
              tokens: r.tokens,
              durationMs: r.durationMs,
              summary: r.summary,
              items: [],
            }
        }
        if (t.question) {
          const reply = isError ? undefined : parseQuestionOutput(t.question.questions, text ?? '')
          t.question = { ...t.question, ...(reply ? { reply } : {}), ...(/^Interrupted/.test(text ?? '') ? { aborted: true } : {}) }
        }
      }
    }
  }
  for (const tool of tools.values()) {
    if (tool.name === 'TodoWrite' && tool.status === 'running') Object.assign(tool, { status: 'error', isError: true, output: 'Plan update was not confirmed.' })
  }
  flushDividers(messages.length)
  closeGoal()
  return { items, todos }
}
