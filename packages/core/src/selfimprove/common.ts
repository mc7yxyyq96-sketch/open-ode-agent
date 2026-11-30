/**
 * Shared parts of the two self-improvement features: `ode optimize` (P2, GEPA-style offline optimization of one skill
 * or sub-agent role) and harness evolution (P3, RRSI / Harness²-style, experimental).
 *
 * Both are switched on by default, but nothing runs on its own and nothing takes effect on its own:
 * - a run starts only when the user asks for it, after the estimate (calls, tokens, cost) was shown and confirmed;
 * - every run has a budget (USD and call count) with sensible defaults; a managed policy can lower the ceiling
 *   or forbid the feature entirely (`optimize.allowed` / `evolve.allowed: false`);
 * - the evaluation chats run in throwaway worktrees with the network off for commands; model calls go through the
 *   app's own masking (脱敏) and outbound allowlist;
 * - results wait for the user's approval and every applied change can be rolled back.
 */
import type { EnterprisePolicy } from '../enterprise/config'
import { dataCipher } from '../enterprise/at-rest'

export class SelfImproveError extends Error {
  constructor(
    message: string,
    readonly code: 'off' | 'locked' | 'over-budget' | 'confirm' | 'no-encryption' | 'bad-input' | 'not-found' | 'busy' | 'state' | 'sandbox' | 'unsafe' = 'bad-input',
  ) {
    super(message)
    this.name = 'SelfImproveError'
  }
}

export const OPTIMIZE_DEFAULTS = { maxUsd: 2, maxMetricCalls: 40 } as const
export const EVOLVE_DEFAULTS = { maxUsd: 5, maxRounds: 3, candidatesPerRound: 2, repeats: 2 } as const
/** a user can raise a budget up to this (a managed `maxUsd` can only lower it) */
export const MAX_BUDGET_USD = 500

export interface FeatureSettings {
  /** the user's switch (default on) AND the policy allows it */
  enabled: boolean
  /** the policy allows the feature */
  allowed: boolean
  /** a managed policy forbids it (the switch is shown locked) */
  locked: boolean
  /** budget for one run, USD */
  maxUsd: number
  /** ceiling a managed policy put on maxUsd, if any */
  maxUsdCeiling?: number
}

export interface OptimizeSettings extends FeatureSettings {
  maxMetricCalls: number
}
export interface EvolveSettings extends FeatureSettings {
  maxRounds: number
}

type SettingsIn = { optimize?: { enabled?: boolean; maxUsd?: number; maxMetricCalls?: number }; evolve?: { enabled?: boolean; maxUsd?: number; maxRounds?: number } } | undefined
type PolicyIn = Partial<Pick<EnterprisePolicy, 'optimize' | 'evolve' | 'locked'>> | undefined

function feature(sec: 'optimize' | 'evolve', s: SettingsIn, policy: PolicyIn, defUsd: number): FeatureSettings {
  const pol = policy?.[sec]
  const allowed = pol?.allowed !== false
  const ceiling = typeof pol?.maxUsd === 'number' ? pol.maxUsd : undefined
  const want = s?.[sec]?.maxUsd ?? defUsd
  const maxUsd = Math.min(want, ceiling ?? MAX_BUDGET_USD)
  return {
    enabled: allowed && s?.[sec]?.enabled !== false,
    allowed,
    locked: !allowed && !!policy?.locked?.includes(`${sec}.allowed`),
    maxUsd,
    ...(ceiling !== undefined ? { maxUsdCeiling: ceiling } : {}),
  }
}

/** effective `ode optimize` settings: on by default; the enterprise policy can only switch it off or cap the budget */
export function optimizeSettings(s: SettingsIn, policy?: PolicyIn): OptimizeSettings {
  return { ...feature('optimize', s, policy, OPTIMIZE_DEFAULTS.maxUsd), maxMetricCalls: s?.optimize?.maxMetricCalls ?? OPTIMIZE_DEFAULTS.maxMetricCalls }
}

/** effective harness-evolution settings: on by default; the enterprise policy can only switch it off or cap the budget */
export function evolveSettings(s: SettingsIn, policy?: PolicyIn): EvolveSettings {
  return { ...feature('evolve', s, policy, EVOLVE_DEFAULTS.maxUsd), maxRounds: s?.evolve?.maxRounds ?? EVOLVE_DEFAULTS.maxRounds }
}

/** throw unless the feature may run (switched on, allowed by the policy) */
export function assertFeatureOn(name: 'optimize' | 'evolve', f: FeatureSettings): void {
  if (!f.allowed) throw new SelfImproveError(`${name === 'optimize' ? 'ode optimize' : 'Harness evolution'} is not allowed by your administrator.`, 'locked')
  if (!f.enabled) throw new SelfImproveError(`${name === 'optimize' ? 'ode optimize' : 'Harness evolution'} is switched off in settings.`, 'off')
}

/** results and evaluation sets are stored encrypted only: refuse to write them in the clear */
export function assertEncryption(): void {
  if (!dataCipher()) throw new SelfImproveError('Local data encryption is off, so evaluation sets and results cannot be stored safely. Turn encryption on in Settings → Security & privacy.', 'no-encryption')
}

// ---------------------------------------------------------------------------------------------------------------
// cost

/** what one evaluation chat and one model call (reflection / proposal) are assumed to cost before a run */
export interface TokenGuess {
  evalIn: number
  evalOut: number
  callIn: number
  callOut: number
}
export const DEFAULT_TOKEN_GUESS: TokenGuess = { evalIn: 30_000, evalOut: 3_000, callIn: 12_000, callOut: 2_500 }

/** USD for a token count, or undefined when the model's price is unknown (the mock model is free) */
export type PriceFn = (u: { inputTokens: number; outputTokens: number }) => number | undefined

export interface CostEstimate {
  /** evaluation chats (headless runs) */
  evalRuns: number
  /** other model calls (reflection / proposal) */
  modelCalls: number
  inputTokens: number
  outputTokens: number
  /** estimated USD; undefined when the price is unknown (then only the call caps apply) */
  usd?: number
  maxUsd: number
  /** the estimate is above the budget: the run is refused until the budget is raised or the run made smaller */
  overBudget: boolean
}

function costOf(evalRuns: number, modelCalls: number, g: TokenGuess, price: PriceFn | undefined, maxUsd: number): CostEstimate {
  const inputTokens = evalRuns * g.evalIn + modelCalls * g.callIn
  const outputTokens = evalRuns * g.evalOut + modelCalls * g.callOut
  const usd = price?.({ inputTokens, outputTokens })
  const r = (n: number) => Math.round(n * 10_000) / 10_000
  return { evalRuns, modelCalls, inputTokens, outputTokens, ...(usd !== undefined ? { usd: r(usd) } : {}), maxUsd, overBudget: usd !== undefined && usd > maxUsd }
}

/** `ode optimize`: the seed is scored on every task, then each step = 1 reflection + a minibatch, a winner also the rest */
export function estimateOptimize(o: { tasks: number; maxMetricCalls: number; minibatch?: number; price?: PriceFn; maxUsd: number; guess?: TokenGuess }): CostEstimate {
  const mb = Math.min(o.minibatch ?? 3, o.tasks)
  const evalRuns = Math.max(o.tasks, o.maxMetricCalls)
  const steps = Math.max(0, Math.floor((evalRuns - o.tasks) / Math.max(1, mb)))
  return costOf(evalRuns, steps, o.guess ?? DEFAULT_TOKEN_GUESS, o.price, o.maxUsd)
}

/** harness evolution: per round, the current harness and each candidate run every task `repeats` times; 1 proposal call */
export function estimateEvolve(o: { tasks: number; rounds: number; candidatesPerRound: number; repeats: number; price?: PriceFn; maxUsd: number; guess?: TokenGuess }): CostEstimate {
  let evalRuns = 0
  for (let r = 0; r < o.rounds; r++) evalRuns += (1 + annealed(o.candidatesPerRound, r, o.rounds)) * o.tasks * o.repeats
  return costOf(evalRuns, o.rounds, o.guess ?? DEFAULT_TOKEN_GUESS, o.price, o.maxUsd)
}

/** candidates in round `r` of `rounds`: the full number first, fewer later, never below 1 (annealed budget) */
export function annealed(perRound: number, r: number, rounds: number): number {
  if (rounds <= 1) return Math.max(1, perRound)
  return Math.max(1, Math.round(perRound * (1 - r / rounds)))
}

/** counts what a run actually spent and says when it must stop */
export class BudgetMeter {
  calls = 0
  usd = 0
  /** some calls had no known price */
  unpriced = false
  constructor(
    readonly maxUsd: number,
    readonly maxCalls: number,
  ) {}
  charge(c: { usd?: number; calls?: number }) {
    this.calls += c.calls ?? 1
    if (c.usd === undefined) this.unpriced = true
    else this.usd += c.usd
  }
  /** room for `n` more calls within both caps */
  canSpend(n = 1): boolean {
    return this.calls + n <= this.maxCalls && this.usd < this.maxUsd
  }
  get exhausted(): boolean {
    return !this.canSpend(1)
  }
  view() {
    return { calls: this.calls, usd: Math.round(this.usd * 10_000) / 10_000, unpriced: this.unpriced, maxUsd: this.maxUsd, maxCalls: this.maxCalls }
  }
}

/** a short random id for runs and candidates */
export const shortId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

/** placeholders the masking puts in text: a result must never carry one */
export const PLACEHOLDER_RE = /<(?:SECRET|EMAIL|PHONE|IP|HOST|TERM)_\d+>/
