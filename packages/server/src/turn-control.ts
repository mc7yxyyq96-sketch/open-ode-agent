import { randomUUID } from 'node:crypto'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { TurnControl } from './protocol'

type Active = { id: string; signal: AbortSignal; state(): TurnControl['state']; change(action: 'pause' | 'resume'): void }
const active = new WeakMap<LiveSession, Active>()

/** A new id for every run prevents a late response from affecting a subsequent queued turn. */
export function beginTurnControl(session: LiveSession, signal: AbortSignal) {
  const id = randomUUID()
  let state: TurnControl['state'] = 'running'
  let wake: (() => void) | undefined
  function set(next: TurnControl['state']) {
    state = next
    session.emit({ type: 'turn.control', control: { id, state } })
  }
  active.set(session, {
    id, signal, state: () => state,
    change(action) {
      if (action === 'pause') {
        if (state === 'running') set('requested')
      } else if (state !== 'running') {
        wake?.()
        set('running')
      }
    },
  })
  return {
    id,
    /** Called ONLY at the main step boundary, after any independent budget gate. */
    hold() {
      if (state !== 'requested' || signal.aborted) return
      return new Promise<void>((resolve) => {
        const release = () => {
          signal.removeEventListener('abort', release)
          wake = undefined
          resolve()
        }
        wake = release
        signal.addEventListener('abort', release, { once: true })
        set('paused')
      })
    },
    close() {
      wake?.()
      if (active.get(session)?.id === id) active.delete(session)
    },
  }
}

export function currentTurnControl(session: LiveSession): TurnControl | undefined {
  const run = active.get(session)
  if (!run || run.signal.aborted || run.signal !== session.controller?.signal) return
  return { id: run.id, state: run.state() }
}

export function turnControlRoutes(app: Hono, live: Map<string, LiveSession>) {
  app.post('/api/sessions/:id/turn-control', async (c) => {
    const body = await c.req.json<{ turnId?: unknown; action?: unknown }>().catch(() => null)
    if (typeof body?.turnId !== 'string' || !body.turnId || (body.action !== 'pause' && body.action !== 'resume' && body.action !== 'stop'))
      return c.json({ error: 'Expected a turnId and pause, resume or stop action' }, 400)
    const session = live.get(c.req.param('id'))
    if (!session) return c.json({ error: 'session not found' }, 404)
    const run = active.get(session)
    if (!run || run.id !== body.turnId || run.signal.aborted || run.signal !== session.controller?.signal)
      return c.json({ error: 'This turn is no longer controllable', code: 'turn_inactive' }, 409)
    if (body.action === 'stop') session.controller.abort()
    else run.change(body.action)
    return c.json({ ok: true })
  })
}
