/**
 * run checkpoint. A turn leaves a small marker in the session meta (`run`) after every step, and clears it when
 * the turn ends (done, error, abort). If the process dies mid-turn (app crash, kill, power loss) the marker stays, so the
 * next start can tell "this chat has an unfinished turn" and the history can be repaired: a crash between the assistant
 * message (with tool calls) and the tool results leaves orphan tool calls, which every provider rejects with a 400.
 */
import { createHash } from 'node:crypto'
import type { ModelMessage } from 'ai'
import { outboundCheck } from '../permission/outbound'
import { stableStringify } from '../resilience'

export interface RunMarker {
  /** one id per turn */
  runId: string
  /** process that owns the turn (so a live second window is never mistaken for a crash) */
  pid: number
  startedAt: string
  updatedAt: string
  /** stored index of the user message that started the turn */
  userIndex: number
  /** model call number inside the turn (1-based) */
  step: number
  /** waiting for the model, or running the tools of the last assistant message */
  phase: 'model' | 'tools'
  /** tool calls of the last assistant message that have no stored result yet */
  pending: string[]
  /** first words of the prompt, for the "continue" card */
  prompt: string
  /** the turn ended because the model connection kept failing (the process is fine; the turn is over) */
  cause?: 'model'
  /** the last connection error, for the card */
  error?: string
}

export interface InterruptedRun {
  /** from the marker; unset when only orphan tool calls were found (marker lost) */
  runId?: string
  startedAt?: string
  updatedAt?: string
  step: number
  phase: 'model' | 'tools'
  /** tool calls that never got a result */
  pending: Array<{ toolCallId: string; toolName: string }>
  prompt: string
  /** `crash` = the app stopped mid-turn; `model` = the model connection kept failing and the turn gave up */
  cause: 'crash' | 'model'
  /** the last connection error (cause `model`) */
  error?: string
}

export const RUN_PROMPT_MAX = 160

/** text the model gets in place of a result that never arrived */
export const INTERRUPTED_RESULT = 'Error: Interrupted — the app stopped before this tool finished. It may or may not have run; check the current state before repeating it.'

/** hidden note for the model on the next message after a crash */
export const INTERRUPTED_NOTE =
  'The previous turn was cut off (the app or the model connection stopped, not the user). Tool calls that had no result were marked as interrupted. Check the current state (files, git status) before repeating any of them, then carry on.'

/** hidden note for the model after a turn that ended because the model connection failed */
export const MODEL_DROPPED_NOTE =
  'The previous turn stopped because the connection to the model kept failing (not the user). Everything done so far is in the history above. Check the current state before repeating anything, then carry on.'

export const RUN_ERROR_MAX = 300

/**
 * (idea from dsh-superagent's recovery note; our words): added to the note above when the cut-off turn had already
 * called something that leaves this computer (the outbound list: push, e-mail, GitHub, web services, publish,
 * ssh / scp, cloud, sending MCP tools), so the model checks before doing it a second time.
 */
export const RECOVERY_CHECK_NOTE =
  'That turn had already started actions that reach outside this computer (for example a push, a message, a post or a deploy). Before repeating any of them, check the working directory, git status and the remote (or the other side) to see whether it already happened, and never send or publish the same thing twice.'

/** did the cut-off turn (from the stored user message `from` on) call a tool that leaves this computer? */
export function cutTurnWentOutside(messages: readonly ModelMessage[], from?: number): boolean {
  let start = from ?? -1
  if (start < 0) for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'user') { start = i; break }
  for (const m of messages.slice(Math.max(0, start))) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (const p of m.content) {
      if (p.type !== 'tool-call') continue
      const input = (p as { input?: unknown }).input as { command?: unknown } | undefined
      const command = typeof input?.command === 'string' ? input.command : undefined
      try {
        if (outboundCheck({ tool: p.toolName, kind: command !== undefined ? 'exec' : 'read', ...(command !== undefined ? { command } : {}) })) return true
      } catch {
        /* a command the parser cannot read is not counted */
      }
    }
  }
  return false
}

/** what the user sends to carry on after a crash ("Continue" card, `agent --continue-turn`) */
export const CONTINUE_PROMPT = 'Continue the unfinished work from where you were interrupted.'

// Call ids change when the model retries. Match the original action, including nested inputs with
// reordered keys. A new timeout, description or background flag does not change a shell command.
function replayKey(name: string, input: unknown): string {
  const command = (input as { command?: unknown } | null)?.command
  const action = name === 'Bash' && typeof command === 'string' ? { command } : input
  return createHash('sha256').update(stableStringify([name, action])).digest('hex')
}

/**
 * Reconstruct the unfinished sequence from the session's own history. Pair each repair result
 * only with its preceding batch (a provider can reuse call ids). Includes repairs made before a
 * manual compaction, a second crash or a model outage. A final assistant reply ends the sequence.
 * No extra copy of commands or file contents is persisted.
 */
function replayKeys(messages: readonly ModelMessage[], pending: InterruptedRun['pending']): Set<string> {
  const keys = new Set<string>()
  const interrupted = new Map(pending.map((p) => [p.toolCallId, p.toolName]))
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'tool') {
      for (const p of m.content) {
        if (p.type === 'tool-result' && p.output.type === 'text' && p.output.value === INTERRUPTED_RESULT) interrupted.set(p.toolCallId, p.toolName)
      }
    } else if (m.role === 'assistant') {
      if (!Array.isArray(m.content) || !m.content.some((p) => p.type === 'tool-call')) break
      for (const p of m.content) {
        if (p.type === 'tool-call' && interrupted.get(p.toolCallId) === p.toolName) keys.add(replayKey(p.toolName, p.input))
      }
      interrupted.clear()
    }
  }
  return keys
}

export function newRunMarker(init: { runId: string; pid?: number; userIndex: number; prompt: string; now?: string }): RunMarker {
  const now = init.now ?? new Date().toISOString()
  return {
    runId: init.runId,
    pid: init.pid ?? process.pid,
    startedAt: now,
    updatedAt: now,
    userIndex: init.userIndex,
    step: 0,
    phase: 'model',
    pending: [],
    prompt: init.prompt.replace(/\s+/g, ' ').trim().slice(0, RUN_PROMPT_MAX),
  }
}

/** tool calls in the last assistant message that no later message answers (only the tail can be orphaned by a crash) */
export function orphanToolCalls(messages: readonly ModelMessage[]): Array<{ toolCallId: string; toolName: string }> {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant') {
      if (!Array.isArray(m.content)) return []
      const calls = m.content.flatMap((p) => (p.type === 'tool-call' ? [{ toolCallId: p.toolCallId, toolName: p.toolName }] : []))
      const answered = new Set(
        messages.slice(i + 1).flatMap((x) => (x.role === 'tool' ? x.content.flatMap((p) => (p.type === 'tool-result' ? [p.toolCallId] : [])) : [])),
      )
      return calls.filter((c) => !answered.has(c.toolCallId))
    }
    if (m.role === 'tool') continue
    return [] // a user message after the last assistant message: nothing pending
  }
  return []
}

/** the tool message that closes the orphans (appended to the store before the next user message) */
export function closeOrphans(orphans: ReadonlyArray<{ toolCallId: string; toolName: string }>): ModelMessage | undefined {
  if (!orphans.length) return undefined
  return {
    role: 'tool',
    content: orphans.map((o) => ({ type: 'tool-result' as const, toolCallId: o.toolCallId, toolName: o.toolName, output: { type: 'text' as const, value: INTERRUPTED_RESULT } })),
  }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Is there an unfinished turn nobody is running? `live` says whether a turn of this session runs right now in this
 * process. A marker owned by another live process is not a crash (a second window works on the chat).
 */
export function interruptedRun(
  meta: { run?: RunMarker },
  messages: readonly ModelMessage[],
  opts: { live?: boolean; pid?: number; alive?: (pid: number) => boolean } = {},
): InterruptedRun | undefined {
  if (opts.live) return undefined
  const me = opts.pid ?? process.pid
  const alive = opts.alive ?? pidAlive
  const run = meta.run
  // a model-failure marker belongs to a turn that is over, whoever wrote it
  if (run && run.cause !== 'model' && run.pid !== me && alive(run.pid)) return undefined
  const names = new Map(orphanToolCalls(messages).map((c) => [c.toolCallId, c] as const))
  const pending = [...names.values()]
  if (!run && !pending.length) return undefined
  return {
    ...(run ? { runId: run.runId, startedAt: run.startedAt, updatedAt: run.updatedAt } : {}),
    step: run?.step ?? 0,
    phase: run?.phase ?? 'tools',
    pending,
    prompt: run?.prompt ?? '',
    cause: run?.cause === 'model' && !pending.length ? 'model' : 'crash',
    ...(run?.error ? { error: run.error } : {}),
  }
}

interface MetaStore {
  get(id: string): { meta: { run?: RunMarker }; messages: ModelMessage[] } | undefined
  append(id: string, ...messages: ModelMessage[]): void
  updateMeta(id: string, patch: { run?: RunMarker }): void
}

/**
 * The checkpoint of one session: `mark(marker)` starts a run, `mark(patch)` updates it, `mark(undefined)` clears it.
 * Best effort (a store hiccup never breaks a turn) and kept in memory, so a step costs one small meta write, not a history read.
 */
export function createRunCheckpoint(store: MetaStore, id: string) {
  let cur: RunMarker | undefined
  let failed: string | undefined
  let replays = new Set<string>()
  return {
    /** An approval authorizes only that call. Another identical attempt must ask again. */
    isInterruptedReplay(name: string, input: unknown): boolean {
      return replays.size > 0 && replays.has(replayKey(name, input))
    },
    mark(m: RunMarker | Partial<RunMarker> | undefined) {
      try {
        if (m === undefined) {
          // a turn the model connection gave up on keeps its marker (cause `model`), so the chat offers "Continue"
          if (cur && failed) store.updateMeta(id, { run: { ...cur, phase: 'model', pending: [], cause: 'model', error: failed.slice(0, RUN_ERROR_MAX), updatedAt: new Date().toISOString() } })
          else if (cur) store.updateMeta(id, { run: undefined })
          cur = failed = undefined
        } else if ('runId' in m && m.runId) {
          failed = undefined
          cur = m as RunMarker
          store.updateMeta(id, { run: cur })
        } else if (cur) {
          cur = { ...cur, ...m, updatedAt: new Date().toISOString() }
          store.updateMeta(id, { run: cur })
        }
      } catch {
        /* the checkpoint is best effort */
      }
    },
    /** the model connection gave up for good (retryable error): the turn's end keeps a `model` marker */
    fail(message: string) {
      failed = message || 'The model connection failed'
    },
    /** a crash (or a model failure) left an unfinished turn: close its orphan tool calls; returns the note for the model, or '' */
    repair(): string {
      const s = store.get(id)
      const cut = s && interruptedRun(s.meta, s.messages)
      replays = replayKeys(s?.messages ?? [], cut?.pending ?? [])
      if (!cut) return ''
      const outside = cutTurnWentOutside(s.messages, s.meta.run?.userIndex)
      const fix = closeOrphans(orphanToolCalls(s.messages))
      if (fix) store.append(id, fix)
      const note = cut.cause === 'model' ? MODEL_DROPPED_NOTE : INTERRUPTED_NOTE
      return outside ? `${note} ${RECOVERY_CHECK_NOTE}` : note
    },
  }
}

/**
 * "Not now" on the Continue card. Closes the orphan tool calls and clears the marker, so the chat is clean and the
 * card does not come back. Returns false when there was nothing to repair (or a live process owns the turn).
 */
export function dismissInterrupted(
  store: MetaStore,
  id: string,
  opts: { live?: boolean; pid?: number; alive?: (pid: number) => boolean } = {},
): boolean {
  const s = store.get(id)
  if (!s || !interruptedRun(s.meta, s.messages, opts)) return false
  const fix = closeOrphans(orphanToolCalls(s.messages))
  if (fix) store.append(id, fix)
  store.updateMeta(id, { run: undefined })
  return true
}
