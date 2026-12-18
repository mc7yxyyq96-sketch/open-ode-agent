/**
 * GEPA-style reflective optimization of one text (a skill or a sub-agent role), rebuilt in TypeScript after the method
 * of GEPA (MIT): keep a pool of candidates scored per task, pick a parent from the Pareto front (best on at least one
 * task), let a model reflect on the parent's results on a small batch of tasks and rewrite the text, keep the child
 * only when it beats the parent on that batch, then score it on the remaining tasks. Stops at the call cap or budget.
 *
 * Pure: evaluation and reflection are passed in, so the loop is unit-tested with fakes. The result is a recommendation
 * only; nothing is written here.
 */
import type { EvalTask } from '../selfimprove/evalset'
import type { BudgetMeter } from '../selfimprove/common'

export interface TaskResult {
  /** 0..1 (1 = the check passed) */
  score: number
  /** An unchecked headless task carries no credit, even if its chat stopped normally. */
  verification?: 'passed' | 'failed' | 'unverified'
  /** short text for the reflection: how the chat ended, the check's output tail */
  feedback: string
  usd?: number
  tokens?: number
}

export interface Candidate {
  id: string
  parent?: string
  text: string
  /** per task (same order as the tasks); undefined = not run */
  results: Array<TaskResult | undefined>
  /** scored on every task */
  full: boolean
}

export const meanScore = (c: Pick<Candidate, 'results'>): number => {
  const xs = c.results.filter((r): r is TaskResult => !!r)
  return xs.length ? xs.reduce((a, r) => a + r.score, 0) / xs.length : 0
}

export interface GepaProgress {
  phase: 'seed' | 'reflect' | 'minibatch' | 'full'
  calls: number
  maxCalls: number
  candidates: number
  best: number
}

export interface GepaOptions {
  seed: string
  tasks: EvalTask[]
  evaluate(text: string, task: EvalTask): Promise<TaskResult>
  reflect(o: { text: string; examples: Array<{ task: EvalTask; result: TaskResult }> }): Promise<{ text: string; usd?: number }>
  /** a candidate text is refused (no evaluation) when this returns a reason */
  check?(text: string): string | undefined
  /** counts evaluation calls (maxCalls = maxMetricCalls) and spend */
  meter: BudgetMeter
  minibatch?: number
  /** the smallest gain that counts as real (default 0.05; never below one task's worth, 1/n) */
  noiseFloor?: number
  /** give up after this many reflections in a row that produced nothing better (default 4) */
  patience?: number
  shouldStop?(): boolean
  rng?: () => number
  onProgress?(p: GepaProgress): void
}

export type GepaStop = 'calls' | 'budget' | 'stopped' | 'converged'

export interface GepaResult {
  seed: Candidate
  best: Candidate
  candidates: Candidate[]
  gain: number
  noiseFloor: number
  /** a better candidate exists and its gain is above the noise floor */
  recommended: boolean
  stop: GepaStop
  /** candidates refused before evaluation (invalid text, unchanged…) */
  refused: Array<{ reason: string }>
}

/** candidates that are best (ties included) on at least one task, weighted by how many tasks */
export function paretoFront(pool: Candidate[], n: number): Array<{ c: Candidate; wins: number }> {
  const full = pool.filter((c) => c.full)
  const wins = new Map<Candidate, number>()
  for (let i = 0; i < n; i++) {
    const top = Math.max(...full.map((c) => c.results[i]?.score ?? 0))
    for (const c of full) if ((c.results[i]?.score ?? 0) === top) wins.set(c, (wins.get(c) ?? 0) + 1)
  }
  // a candidate that is never strictly better than another one on any task is dominated: drop it
  const dominated = (a: Candidate) => full.some((b) => b !== a && b.results.every((r, i) => (r?.score ?? 0) >= (a.results[i]?.score ?? 0)) && b.results.some((r, i) => (r?.score ?? 0) > (a.results[i]?.score ?? 0)))
  return [...wins.entries()].filter(([c]) => !dominated(c)).map(([c, w]) => ({ c, wins: w }))
}

function pick<T>(xs: Array<{ c: T; wins: number }>, rng: () => number): T {
  const total = xs.reduce((a, x) => a + x.wins, 0)
  let r = rng() * total
  for (const x of xs) if ((r -= x.wins) < 0) return x.c
  return xs[xs.length - 1]!.c
}

/** a tiny seeded generator, so a run with the same results picks the same parents */
export function seededRng(seed = 1): () => number {
  let s = seed >>> 0 || 1
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

export async function runGepa(o: GepaOptions): Promise<GepaResult> {
  const n = o.tasks.length
  if (!n) throw new Error('no tasks')
  const mb = Math.max(1, Math.min(o.minibatch ?? 3, n))
  const rng = o.rng ?? seededRng(n * 7919)
  const noiseFloor = Math.max(o.noiseFloor ?? 0.05, 1 / n)
  const patience = o.patience ?? 4
  const refused: GepaResult['refused'] = []
  let ids = 0
  const pool: Candidate[] = []
  const progress = (phase: GepaProgress['phase']) =>
    o.onProgress?.({ phase, calls: o.meter.calls, maxCalls: o.meter.maxCalls, candidates: pool.length, best: Math.max(0, ...pool.filter((c) => c.full).map(meanScore)) })

  const run = async (c: Candidate, i: number) => {
    const r = await o.evaluate(c.text, o.tasks[i]!)
    o.meter.charge({ usd: r.usd })
    c.results[i] = { ...r, score: Math.max(0, Math.min(1, r.score)) }
  }
  const stopReason = (need: number): GepaStop | undefined => (o.shouldStop?.() ? 'stopped' : o.meter.usd >= o.meter.maxUsd ? 'budget' : !o.meter.canSpend(need) ? 'calls' : undefined)

  const seed: Candidate = { id: `c${ids++}`, text: o.seed, results: new Array(n).fill(undefined), full: false }
  pool.push(seed)
  if (o.meter.maxCalls < n) throw new Error(`the call cap (${o.meter.maxCalls}) is below the number of tasks (${n})`)
  progress('seed')
  for (let i = 0; i < n; i++) {
    const s = stopReason(1)
    if (s) return finish(s)
    await run(seed, i)
  }
  seed.full = true

  let cursor = 0
  let idle = 0
  for (;;) {
    const s = stopReason(mb)
    if (s) return finish(s)
    if (idle >= patience) return finish('converged')
    const parent = pick(paretoFront(pool, n), rng)
    const batch = Array.from({ length: mb }, (_, k) => (cursor + k) % n)
    cursor = (cursor + mb) % n
    progress('reflect')
    const out = await o.reflect({ text: parent.text, examples: batch.map((i) => ({ task: o.tasks[i]!, result: parent.results[i]! })) })
    if (out.usd !== undefined) o.meter.usd += out.usd
    const text = out.text.trim() ? `${out.text.replace(/\s+$/, '')}\n` : ''
    const bad = !text ? 'empty' : pool.some((c) => c.text.trim() === text.trim()) ? 'unchanged' : o.check?.(text)
    if (bad) {
      refused.push({ reason: bad })
      idle++
      continue
    }
    const child: Candidate = { id: `c${ids++}`, parent: parent.id, text, results: new Array(n).fill(undefined), full: false }
    progress('minibatch')
    for (const i of batch) await run(child, i)
    const sum = (c: Candidate) => batch.reduce((a, i) => a + (c.results[i]?.score ?? 0), 0)
    if (sum(child) <= sum(parent)) {
      idle++
      continue
    }
    const rest = [...Array(n).keys()].filter((i) => !batch.includes(i))
    const s2 = stopReason(rest.length)
    if (s2) return finish(s2)
    progress('full')
    for (const i of rest) await run(child, i)
    child.full = true
    pool.push(child)
    idle = meanScore(child) > Math.max(...pool.filter((c) => c !== child && c.full).map(meanScore)) ? 0 : idle + 1
  }

  function finish(stop: GepaStop): GepaResult {
    const full = pool.filter((c) => c.full)
    const best = full.length ? full.reduce((a, b) => (meanScore(b) > meanScore(a) ? b : a)) : seed
    const gain = best === seed ? 0 : meanScore(best) - meanScore(seed)
    return { seed, best, candidates: pool, gain, noiseFloor, recommended: best !== seed && gain > noiseFloor, stop, refused }
  }
}
