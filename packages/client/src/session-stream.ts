import { applyEvent, emptyState, type ChatState } from './state'
import { syncDetailContext } from './state-context'
import type { SessionDetail, WireEvent } from '@ode/server'

/**
 * BL-stream-leak: the desktop UI keeps one live ChatState for the open
 * session. Events from a previous subscribe must not land after the user switches
 * away, and a slower open() must not overwrite a newer one.
 *
 * `generation` is bumped on every open/home; `viewId` is the session the UI claims.
 * An event is accepted only while both still match the bind that created the listener.
 */
export function sessionStreamCurrent(opts: {
  sessionId: string
  generation: number
  getGeneration: () => number
  getViewId: () => string | undefined
}): boolean {
  return opts.getGeneration() === opts.generation && opts.getViewId() === opts.sessionId
}

export function bindSessionStream(opts: {
  sessionId: string
  generation: number
  getGeneration: () => number
  getViewId: () => string | undefined
  onEvent: (e: WireEvent) => void
}): (e: WireEvent) => void {
  return (e) => {
    if (!sessionStreamCurrent(opts)) return
    opts.onEvent(e)
  }
}

/** In-memory stand-in for the desktop reducer: one ChatState, switched by session id. */
export function createSessionViewStore() {
  let generation = 0
  let viewId: string | undefined
  let state: ChatState = emptyState()
  const listeners = new Map<string, (e: WireEvent) => void>()

  return {
    get state() {
      return state
    },
    get viewId() {
      return viewId
    },
    get generation() {
      return generation
    },
    /** Claim a session and install its event listener (drops the previous one). */
    open(sessionId: string, initial: ChatState = emptyState()) {
      generation += 1
      viewId = sessionId
      state = initial
      const gen = generation
      const onEvent = bindSessionStream({
        sessionId,
        generation: gen,
        getGeneration: () => generation,
        getViewId: () => viewId,
        onEvent: (e) => {
          state = applyEvent(state, e)
        },
      })
      listeners.set(sessionId, onEvent)
      return { generation: gen, onEvent }
    },
    /** Sync `detail.context` and historical `detail.usage` onto the active session state (ignored if the user already switched away). */
    syncDetail(sessionId: string, detail?: Pick<SessionDetail, 'context' | 'usage'> | null) {
      if (viewId !== sessionId) return
      state = syncDetailContext(state, detail)
    },
    /** Simulate a late/stale delivery from a session's stream (may be ignored). */
    push(sessionId: string, e: WireEvent) {
      listeners.get(sessionId)?.(e)
    },
    home() {
      generation += 1
      viewId = undefined
      state = emptyState()
    },
  }
}
