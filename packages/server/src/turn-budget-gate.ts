/**
 * BL-111 + INV-6c: what runTurn checks after every priced model call.
 * - the daily limit note / hard stop (moved here from app.ts unchanged), and
 * - the per-turn budget (`spendLimit.turnCny`): once the turn's spend reaches it, the server stops pulling events from
 *   the core turn at its next `step.start` (the async generator stays suspended there, before the next model call;
 *   pausing at the `usage` itself would leave the stream's stall timer running), emits `turn.budget paused` and waits for the user: continue → another budget's worth, stop →
 *   the turn ends like a hard stop (`done` blocked). Stop / closing the chat while paused ends it as a normal stop.
 * Bots, ticket runs and scheduled (step-bounded) runs never pause: nobody is there to answer; the daily limit covers them.
 */
import { estimateDeepSeekCostUSD, SPEND_LIMIT_CODE, TurnBudget, USD_TO_CNY, type AgentEvent, type SpendLimitStatus } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'

interface Pause {
  budget: TurnBudget
  answer?: (go: boolean) => void
}
const pauses = new WeakMap<LiveSession, Pause>()


/** cost of one call in CNY: the server's estimate, else (mock demos / tests) the ODE_FORECAST_MOCK_MODEL stand-in */
export function callCny(l: LiveSession, e: Extract<AgentEvent, { type: 'usage' }>, costUSD: number | undefined, env: Record<string, string | undefined>): number | undefined {
  const standIn = l.provider === 'mock' ? env.ODE_FORECAST_MOCK_MODEL?.trim() : undefined
  const usd = costUSD ?? (standIn ? estimateDeepSeekCostUSD(standIn, e) : undefined)
  return usd === undefined ? undefined : usd * USD_TO_CNY
}

export interface TurnGate {
  /** daily-limit note (and hard stop) — at turn start and after each priced call */
  note(): void
  /** after a `usage` event was emitted: daily note, and the call's cost counts toward the per-turn budget */
  afterUsage(e: Extract<AgentEvent, { type: 'usage' }>, costUSD: number | undefined): void
  /** before an event is passed on: at the chat's next `step.start` past the budget, wait for the user's answer */
  hold(e: AgentEvent): Promise<void>
  /** a `done aborted` caused by a limit: emits the limit's note + `done blocked` and returns true */
  endedByLimit(e: AgentEvent): boolean
}

export function turnGate(l: LiveSession, o: { spendGate: (l: LiveSession) => SpendLimitStatus | undefined; turnCny?: number; env: Record<string, string | undefined> }): TurnGate {
  l.spendStopped = undefined
  const p: Pause = { budget: new TurnBudget(o.turnCny ?? 0) }
  pauses.set(l, p)
  let budgetStopped = false
  const note = () => {
    const st = o.spendGate(l)
    const act = st && l.spendNotes.check(st)
    if (!st || !act) return
    if (act === 'warned') return l.emit({ type: 'spend.limit', action: 'warned', status: st })
    // hard stop: no more model calls in this turn
    l.spendStopped = st
    l.controller?.abort()
  }
  return {
    note,
    afterUsage(e, costUSD) {
      note()
      if (!p.budget.off) p.budget.add(callCny(l, e, costUSD, o.env))
    },
    async hold(e) {
      // only before the chat's own next model call: the core is between steps there (no stream, no stall timer);
      // a sub-agent's steps go on (they may run side by side) but their spend counts toward the next ask
      if (e.type !== 'step.start' || (e as { agent?: unknown }).agent) return
      const signal = l.controller?.signal
      const ask = p.budget.check()
      if (!signal || signal.aborted || !ask) return
      l.emit({ type: 'turn.budget', action: 'paused', ...ask })
      const go = await new Promise<boolean>((resolve) => {
        p.answer = resolve
        signal.addEventListener('abort', () => resolve(false), { once: true })
      })
      p.answer = undefined
      if (signal.aborted) return // Stop pressed (or the chat closed) while paused: an ordinary stop
      if (go) {
        p.budget.allowMore()
        l.emit({ type: 'turn.budget', action: 'continued', ...ask, continued: ask.continued + 1 })
        return
      }
      budgetStopped = true
      l.emit({ type: 'turn.budget', action: 'stopped', ...ask })
      l.controller?.abort()
    },
    endedByLimit(e) {
      if (e.type !== 'done' || e.reason !== 'aborted' || !(l.spendStopped || budgetStopped)) return false
      if (l.spendStopped) l.emit({ type: 'spend.limit', action: 'stopped', status: l.spendStopped })
      l.emit({ type: 'done', reason: 'blocked' })
      return true
    },
  }
}

/** the user's answer to a paused turn; false = nothing is waiting */
export function answerTurnBudget(l: LiveSession, go: boolean): boolean {
  const p = pauses.get(l)
  if (!p?.answer) return false
  p.answer(go)
  return true
}

/** is this chat's turn paused at its budget right now (for GET views / a reconnecting client) */
export const turnBudgetWaiting = (l: LiveSession) => !!pauses.get(l)?.answer

/** POST /api/sessions/:id/turn-budget { answer: 'continue' | 'stop' } */
export function turnBudgetRoutes(app: Hono, o: { live: Map<string, LiveSession> }): void {
  app.post('/api/sessions/:id/turn-budget', async (c) => {
    const l = o.live.get(c.req.param('id'))
    if (!l) return c.json({ error: 'session not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as { answer?: unknown }
    if (b.answer !== 'continue' && b.answer !== 'stop') return c.json({ error: "answer must be 'continue' or 'stop'" }, 400)
    if (!answerTurnBudget(l, b.answer === 'continue')) return c.json({ error: 'this chat is not paused at its per-turn budget', code: `${SPEND_LIMIT_CODE}_turn_not_paused` }, 409)
    return c.json({ ok: true })
  })
}
