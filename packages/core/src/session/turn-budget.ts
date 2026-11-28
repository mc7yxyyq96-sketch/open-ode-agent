/**
 * INV-6c: a per-turn budget. While a chat's turn runs, every priced model call adds to the turn's spend; once it
 * reaches the budget the turn pauses before its next step and asks the user: continue (another budget's worth may
 * be spent before the next ask) or stop. Unlike the daily hard stop (BL-111) nothing is refused up front and the
 * user decides at the moment it matters. Pure bookkeeping; the server does the pausing.
 */
export interface TurnBudgetAsk {
  /** spent by this turn so far (CNY, list-price estimate) */
  spentCny: number
  /** the per-turn budget (CNY) */
  budgetCny: number
  /** the point this ask fires at (budget × n after n − 1 continues) */
  limitCny: number
  /** how many times the user said continue in this turn */
  continued: number
}

export class TurnBudget {
  private spent = 0
  private limit: number
  private continued = 0
  constructor(public readonly budgetCny: number) {
    this.limit = budgetCny
  }
  /** a budget that never asks (unset / 0 / not a number) */
  get off(): boolean {
    return !(this.budgetCny > 0) || !Number.isFinite(this.budgetCny)
  }
  get spentCny(): number {
    return this.spent
  }
  /** add one call's cost; undefined (unpriced) adds nothing */
  add(cny: number | undefined): void {
    if (typeof cny === 'number' && Number.isFinite(cny) && cny > 0) this.spent += cny
  }
  /** the ask to show now, or undefined when the turn may go on */
  check(): TurnBudgetAsk | undefined {
    if (this.off || this.spent < this.limit) return undefined
    return { spentCny: round(this.spent), budgetCny: this.budgetCny, limitCny: round(this.limit), continued: this.continued }
  }
  /** the user said continue: another budget's worth from what is spent now */
  allowMore(): void {
    this.continued++
    this.limit = this.spent + this.budgetCny
  }
}

const round = (n: number) => Math.round(n * 1e4) / 1e4

/** One-line English text (CLI / API / logs) */
export function turnBudgetText(a: TurnBudgetAsk, action: 'paused' | 'stopped' | 'continued'): string {
  const used = `¥${a.spentCny.toFixed(a.spentCny < 1 ? 3 : 2)} of the ¥${a.budgetCny} per-turn budget`
  if (action === 'stopped') return `Stopped: this turn spent ${used}.`
  if (action === 'continued') return `Continuing: this turn has spent ${used}; it asks again after another ¥${a.budgetCny}.`
  return `Paused: this turn has spent ${used}. Continue or stop?`
}
