// BL-111 daily-limit notes + INV-6c per-turn budget card, folded into the transcript; kept out of state.ts (BL-342 cap)
import type { SpendLimitStatus, TurnBudgetAsk } from '@ode/core'

/**
 * INV-6c: the turn reached its per-turn budget. `paused`: waiting for the user (continue / stop); `continued` / `stopped`:
 * answered; `ended`: the turn ended another way while paused (Stop, closed). One card per pause, updated in place.
 */
export type TurnBudgetItem = { kind: 'turn-budget'; id: string; action: 'paused' | 'continued' | 'stopped' | 'ended' } & TurnBudgetAsk

type SpendItem = { kind: 'spend'; id: string; action: 'warned' | 'refused' | 'stopped'; status: SpendLimitStatus }
type Item = { kind: string; id: string }
type SpendEvent = { type: 'spend.limit'; action: SpendItem['action']; status: SpendLimitStatus } | ({ type: 'turn.budget'; action: 'paused' | 'continued' | 'stopped' } & TurnBudgetAsk)

/** fold a `spend.limit` / `turn.budget` event; `finish` = state.ts finishStreaming */
export function foldSpendEvent<T extends Item>(items: T[], e: SpendEvent, id: () => string, finish: (items: T[]) => T[]): T[] {
  const last = items[items.length - 1] as Item | undefined
  if (e.type === 'spend.limit') {
    const item = { kind: 'spend', id: id(), action: e.action, status: e.status } as SpendItem
    // one refusal note at a time (each finished turn / queue drain may repeat it)
    if (last?.kind === 'spend' && (last as SpendItem).action === e.action && e.action === 'refused') return [...items.slice(0, -1), { ...item, id: last.id } as unknown as T]
    return [...finish(items), item as unknown as T]
  }
  const { type: _t, ...ask } = e
  const open = items.findLastIndex((it) => it.kind === 'turn-budget' && (it as unknown as TurnBudgetItem).action === 'paused')
  if (e.action !== 'paused' && open >= 0) return items.map((it, i) => (i === open ? ({ ...it, ...ask } as T) : it))
  return [...finish(items), { kind: 'turn-budget', id: id(), ...ask } as unknown as T]
}

/** the turn ended while a budget card still waited (Stop pressed, chat closed) */
export const settleBudget = <T extends Item>(it: T): T => (it.kind === 'turn-budget' && (it as unknown as TurnBudgetItem).action === 'paused' ? { ...it, action: 'ended' } : it)
