/**
 * RRSI-style selection: a candidate harness replaces the current one only when
 * 1. guard: no single task got much worse (mean drop on a task ≤ `guard`),
 * 2. noise floor: the mean gain ΔS is above max(minGain, z · standard error of the difference), so a lucky run on a
 *    noisy evaluation does not count,
 * 3. cost rule: when it costs more per task (relative ΔC > 0), the gain must pay for it: ΔS ≥ costPerDoubling · ΔC
 *    (with the default 0.1, twice the cost needs at least +0.1 mean score); cheaper with no loss always passes 3.
 * Pure and deterministic (unit-tested against hand-computed cases).
 */

export interface SelectInput {
  /** scores per task, one entry per repeat (0..1) */
  base: number[][]
  cand: number[][]
  /** mean cost per task run (USD, or tokens when no price is known; same unit for both) */
  baseCost: number
  candCost: number
}

export interface SelectRules {
  minGain: number
  z: number
  costPerDoubling: number
  guard: number
}
export const DEFAULT_RULES: SelectRules = { minGain: 0.05, z: 2, costPerDoubling: 0.1, guard: 0.5 }

export type Verdict = 'accept' | 'reject-guard' | 'reject-noise' | 'reject-cost' | 'reject-critic' | 'reject-invalid' | 'not-run'

export interface Selection {
  verdict: Verdict
  /** mean score difference cand − base */
  dS: number
  /** relative cost difference (cand − base) / base */
  dC: number
  /** the gain that would have counted */
  floor: number
  reason: string
}

const flat = (m: number[][]) => m.flat()
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const variance = (xs: number[]) => {
  if (xs.length < 2) return 0
  const m = mean(xs)
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)
}
const r4 = (x: number) => Math.round(x * 10_000) / 10_000

export function selectCandidate(i: SelectInput, rules: SelectRules = DEFAULT_RULES): Selection {
  const b = flat(i.base)
  const c = flat(i.cand)
  const dS = mean(c) - mean(b)
  const se = Math.sqrt((b.length ? variance(b) / b.length : 0) + (c.length ? variance(c) / c.length : 0))
  const floor = Math.max(rules.minGain, rules.z * se)
  const dC = i.baseCost > 0 ? (i.candCost - i.baseCost) / i.baseCost : i.candCost > 0 ? 1 : 0
  const out = (verdict: Verdict, reason: string): Selection => ({ verdict, dS: r4(dS), dC: r4(dC), floor: r4(floor), reason })
  for (let t = 0; t < Math.min(i.base.length, i.cand.length); t++) {
    const drop = mean(i.base[t]!) - mean(i.cand[t]!)
    if (drop > rules.guard) return out('reject-guard', `task ${t + 1} dropped by ${drop.toFixed(2)} (guard ${rules.guard})`)
  }
  if (dS <= floor) return out('reject-noise', `gain ${dS.toFixed(3)} is within the noise floor ${floor.toFixed(3)}`)
  if (dC > 0 && dS < rules.costPerDoubling * dC) return out('reject-cost', `costs ${(dC * 100).toFixed(0)}% more for a gain of ${dS.toFixed(3)}`)
  return out('accept', `gain ${dS.toFixed(3)} above the floor ${floor.toFixed(3)}${dC > 0 ? ` and worth ${(dC * 100).toFixed(0)}% more cost` : ''}`)
}
