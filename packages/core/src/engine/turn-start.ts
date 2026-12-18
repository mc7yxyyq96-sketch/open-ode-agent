// (P0 kernel): the start of a turn, moved verbatim out of loop.ts `turn` (no behavior change).
// SessionStart (first turn of this session object) and UserPromptSubmit hooks, the hidden reminders for the model
// (rewind note, cut-off turn, handed-over browser tabs, ended helpers, send context, the don't-remember note), the
// stored user message with its images, the run marker and the not-remembered tag.
import { helperNote, type BackgroundHelpers } from '../agents'
import { imageMeta } from '../context/images'
import type { AgentEvent } from '../events'
import type { HookDecision, HookRunner } from '../hooks'
import { NO_REMEMBER } from '../memory'
import { REWIND_NOTE_TAG } from '../session/checkpoints'
import { newRunMarker, type RunMarker } from '../session/run-state'
import { withNotRemembered, type SessionStore } from '../session/store'
import { jobEndedNote, type ToolContext } from '../tools'
import { DONT_REMEMBER_NOTE, type SendOptions, type SessionOptions } from './types'

export type HookOpts = () => { signal: AbortSignal | undefined; permissionMode: string }
export interface TurnStartDeps {
  o: SessionOptions
  id: string
  store: SessionStore
  hooks: HookRunner
  hookEvents: (d: HookDecision, blockedEffect?: Extract<AgentEvent, { type: 'hook.result' }>['effect']) => Generator<AgentEvent>
  ctx: ToolContext
  helpers: BackgroundHelpers
  repairRun: () => string
  runMark: (m: RunMarker | Partial<RunMarker> | undefined) => void
  /** the stored index of the new user message (checkpoint key of the running turn) */
  setUserIndex: (i: number) => void
}

export function createTurnStart({ o, id, store, hooks, hookEvents, ctx, helpers, repairRun, runMark, setUserIndex }: TurnStartDeps) {
  /** SessionStart hooks run before the first turn of this session object */
  let sessionStarted = false
  /** hooks, reminders and the stored user message; false = the turn already ended (its `done` was yielded) */
  return async function* startTurn(text: string, opts: SendOptions, hookOpts: HookOpts): AsyncGenerator<AgentEvent, boolean> {
    const signal = opts.signal
    /** hidden context for the model (rewind note, hook output); clients don't show these parts */
    const reminders: string[] = []
    if (!sessionStarted) {
      sessionStarted = true
      if (hooks.has('SessionStart')) {
        const source = store.get(id)!.messages.length ? 'resume' : 'startup'
        const d = await hooks.run('SessionStart', { source }, { subject: source, ...hookOpts() })
        yield* hookEvents(d)
        if (d.context) reminders.push(`SessionStart hook output:\n${d.context}`)
      }
    }
    if (hooks.has('UserPromptSubmit')) {
      const d = await hooks.run('UserPromptSubmit', { prompt: text }, hookOpts())
      yield* hookEvents(d, 'blocked_prompt')
      if (signal?.aborted) return (yield { type: 'done', reason: 'aborted' }, false)
      // a blocked prompt is not stored and never reaches the model
      if (d.blocked) return (yield { type: 'done', reason: 'blocked' }, false)
      if (d.context) reminders.push(`UserPromptSubmit hook output:\n${d.context}`)
    }
    if (signal?.aborted) return (yield { type: 'done', reason: 'aborted' }, false)
    { const cut = repairRun(); if (cut) reminders.push(cut) } // /b: a crash or a dead model connection cut the last turn off
    const metaNow = store.get(id)!.meta
    const note = metaNow.rewindNote
    if (note || metaNow.stepPause) store.updateMeta(id, { ...(note ? { rewindNote: undefined } : {}), ...(metaNow.stepPause ? { stepPause: undefined } : {}) })
    if (note) reminders.unshift(note)
    // helpers that finished since the model last heard of them
    for (const h of helpers.takeEnded()) reminders.push(helperNote(h))
    // background jobs that ended on their own since the model last heard of them (an automatic turn, or the user's next message)
    for (const j of ctx.jobs?.pendingEnded() ?? []) (ctx.jobs!.markNoticed(j.id), reminders.push(jobEndedNote(j)))
    for (const c of opts.context ?? []) if (c.trim()) reminders.push(c)
    const { userIndex } = appendUserInput(store, id, text, opts, reminders)
    setUserIndex(userIndex)
    runMark(newRunMarker({ runId: `${id}:${Date.now().toString(36)}`, userIndex, prompt: text }))
    return true
  }
}

/** Direct and mid-turn user messages share hidden reminders, image metadata and the same privacy marker. */
export function appendUserInput(store: SessionStore, id: string, text: string, opts: Pick<SendOptions, 'images' | 'remember' | 'dontRemember'>, reminders: string[] = []) {
  // the switch is not in the message's words, so the model is told (it then doesn't save it with Remember)
  if (opts.dontRemember) reminders.push(DONT_REMEMBER_NOTE)
  const attached = imageMeta(opts.images)
  store.append(id, {
    role: 'user',
    content:
      reminders.length || attached
        ? [
            ...reminders.map((r) => ({ type: 'text' as const, text: `<${REWIND_NOTE_TAG}>${r}</${REWIND_NOTE_TAG}>\n\n` })),
            { type: 'text' as const, text, ...(attached ? { providerOptions: attached } : {}) },
          ]
        : text,
  })
  const userIndex = store.get(id)!.messages.length - 1
  // tag a message that asked not to be remembered (the switch, or saying so) so reopened chats show it
  const notRemBy = opts.dontRemember ? 'switch' : opts.remember !== false && NO_REMEMBER.test(text) ? 'words' : undefined
  if (notRemBy) {
    try {
      store.updateMeta(id, { notRemembered: withNotRemembered(store.get(id)!.meta.notRemembered, { index: userIndex, by: notRemBy }) })
    } catch {
      /* the message is still not remembered; only the tag is lost */
    }
  }
  return { userIndex, notRemembered: notRemBy } as const
}
