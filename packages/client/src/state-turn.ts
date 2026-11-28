// INV-6b: the running turn's own model calls (sub-agents included), counted for the live spend chip; kept out of state.ts (BL-342 cap)
/** INV-6b: one turn's model calls (sub-agents included), live */
export interface TurnUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** the server's estimate (paid providers only) */
  costUSD: number
  calls: number
}

export const emptyTurnUsage = (): TurnUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0, calls: 0 })

/** INV-6b: count one model call into the running turn */
export function addTurnUsage(t: TurnUsage, e: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; costUSD?: number }): TurnUsage {
  return { inputTokens: t.inputTokens + e.inputTokens, outputTokens: t.outputTokens + e.outputTokens, cacheReadTokens: t.cacheReadTokens + (e.cacheReadTokens ?? 0), costUSD: t.costUSD + (e.costUSD ?? 0), calls: t.calls + 1 }
}
