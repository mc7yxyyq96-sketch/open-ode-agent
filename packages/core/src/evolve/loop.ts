/**
 * One harness-evolution run (RRSI / Harness²-style): for each round, score the current harness (`evolve/main`) on the
 * evaluation set `repeats` times, ask the proposer for up to N small edits (fewer in later rounds), draft each in its
 * own worktree, screen it with the critic, score it the same way, and apply the RRSI selection rule. The best accepted
 * candidate is fast-forwarded onto `evolve/main`; the others are discarded. Every candidate is written to the
 * encrypted history with its hypothesis, ΔS, ΔC and verdict.
 *
 * The result never becomes the harness the agent uses on its own: adopting a generation is a separate, user-only step.
 * Stops at the budget, the round limit, the STOP file or the abort signal.
 */
import fs from 'node:fs'
import path from 'node:path'
import { annealed, shortId, type BudgetMeter } from '../selfimprove/common'
import { criticReasons } from '../selfimprove/critic'
import type { EvalTask } from '../selfimprove/evalset'
import type { TaskResult } from '../optimize/gepa'
import { appendHistory, readHistory, type EditRecord } from './history'
import { commitEdit, discard, draftCandidate, editProblem, ensureHarnessRepo, evolveDir, evolveStateDir, harnessFiles, promote, stopFile, type Draft, type HarnessEdit, type HarnessFile } from './repo'
import { DEFAULT_RULES, selectCandidate, type SelectRules } from './select'

export interface EvolveStatus {
  run: string
  state: 'running' | 'done' | 'stopped' | 'failed'
  round: number
  rounds: number
  phase?: string
  startedAt: string
  finishedAt?: string
  spent: ReturnType<BudgetMeter['view']>
  accepted: string[]
  error?: string
  stop?: 'rounds' | 'budget' | 'stopped' | 'no-proposals'
}

export interface EvolveOptions {
  home: string
  tasks: EvalTask[]
  rounds: number
  candidatesPerRound: number
  repeats: number
  meter: BudgetMeter
  /** score one harness checkout on one task */
  evaluate(harnessDir: string, task: EvalTask): Promise<TaskResult>
  propose(o: { files: HarnessFile[]; history: EditRecord[]; results: Array<{ task: EvalTask; result: TaskResult }>; max: number }): Promise<{ edits: HarnessEdit[]; usd?: number }>
  rules?: SelectRules
  signal?: AbortSignal
  runId?: string
  onStatus?(s: EvolveStatus): void
  now?: () => Date
}

const statusFile = (home: string) => path.join(evolveStateDir(home), 'status.json')

export function readEvolveStatus(home: string): EvolveStatus | undefined {
  try {
    return JSON.parse(fs.readFileSync(statusFile(home), 'utf8'))
  } catch {
    return undefined
  }
}

/** ask a running evolution (this or another process) to stop after the current evaluation */
export function requestStop(home: string): void {
  fs.mkdirSync(evolveStateDir(home), { recursive: true })
  fs.writeFileSync(stopFile(home), `${new Date().toISOString()}\n`)
}

interface Scored {
  matrix: number[][]
  results: Array<{ task: EvalTask; result: TaskResult }>
  cost: number
}

export async function runEvolve(o: EvolveOptions): Promise<EvolveStatus> {
  const now = o.now ?? (() => new Date())
  await ensureHarnessRepo(o.home)
  fs.rmSync(stopFile(o.home), { force: true })
  const status: EvolveStatus = { run: o.runId ?? shortId('evo'), state: 'running', round: 0, rounds: o.rounds, startedAt: now().toISOString(), spent: o.meter.view(), accepted: [] }
  const save = (patch: Partial<EvolveStatus> = {}) => {
    Object.assign(status, patch, { spent: o.meter.view() })
    fs.mkdirSync(evolveStateDir(o.home), { recursive: true })
    fs.writeFileSync(statusFile(o.home), `${JSON.stringify(status)}\n`, { mode: 0o600 })
    o.onStatus?.({ ...status })
  }
  const stopped = () => !!o.signal?.aborted || fs.existsSync(stopFile(o.home))
  const tooPoor = (runs: number) => !o.meter.canSpend(runs)
  class Halt extends Error {
    constructor(readonly why: NonNullable<EvolveStatus['stop']>) {
      super(why)
    }
  }
  const score = async (dir: string, phase: string): Promise<Scored> => {
    const runs = o.tasks.length * o.repeats
    if (stopped()) throw new Halt('stopped')
    if (tooPoor(runs)) throw new Halt('budget')
    save({ phase })
    const matrix: number[][] = o.tasks.map(() => [])
    const results: Scored['results'] = []
    let cost = 0
    for (let k = 0; k < o.repeats; k++)
      for (let i = 0; i < o.tasks.length; i++) {
        if (stopped()) throw new Halt('stopped')
        const r = await o.evaluate(dir, o.tasks[i]!)
        o.meter.charge({ usd: r.usd })
        matrix[i]!.push(Math.max(0, Math.min(1, r.score)))
        cost += r.usd ?? r.tokens ?? 0
        if (k === 0) results.push({ task: o.tasks[i]!, result: r })
      }
    return { matrix, results, cost: cost / runs }
  }

  save()
  try {
    let base: Scored | undefined
    for (let round = 0; round < o.rounds; round++) {
      save({ round: round + 1 })
      base ??= await score(evolveDir(o.home), 'baseline')
      const max = annealed(o.candidatesPerRound, round, o.rounds)
      if (stopped()) throw new Halt('stopped')
      save({ phase: 'propose' })
      const files = harnessFiles(evolveDir(o.home))
      const proposal = await o.propose({ files, history: readHistory(o.home), results: base.results, max })
      if (proposal.usd !== undefined) o.meter.usd += proposal.usd
      if (!proposal.edits.length) throw new Halt('no-proposals')
      let winner: { d: Draft; dS: number; rec: EditRecord } | undefined
      const losers: Draft[] = []
      for (const e of proposal.edits.slice(0, max)) {
        const id = shortId('cand').replace('cand_', '')
        const cur = files.find((f) => f.path === e.path)?.text
        const rec: EditRecord = { run: status.run, round: round + 1, candidate: id, at: now().toISOString(), component: e.path, hypothesis: e.hypothesis, dS: 0, dC: 0, verdict: 'not-run', reason: '' }
        const invalid = editProblem(e, cur)
        if (invalid) {
          appendHistory(o.home, { ...rec, verdict: 'reject-invalid', reason: invalid })
          continue
        }
        const critic = criticReasons(e.text, o.tasks, cur ?? '')
        if (critic.length) {
          appendHistory(o.home, { ...rec, verdict: 'reject-critic', reason: critic.join('; ') })
          continue
        }
        const d = await draftCandidate(o.home, id)
        try {
          rec.commit = await commitEdit(d, e)
          const cand = await score(d.dir, `candidate ${id}`)
          const sel = selectCandidate({ base: base.matrix, cand: cand.matrix, baseCost: base.cost, candCost: cand.cost }, o.rules ?? DEFAULT_RULES)
          const done: EditRecord = { ...rec, dS: sel.dS, dC: sel.dC, floor: sel.floor, verdict: sel.verdict, reason: sel.reason }
          appendHistory(o.home, done)
          if (sel.verdict === 'accept' && (!winner || sel.dS > winner.dS)) {
            if (winner) losers.push(winner.d)
            winner = { d, dS: sel.dS, rec: done }
          } else losers.push(d)
        } catch (err) {
          losers.push(d)
          if (err instanceof Halt) throw err
          appendHistory(o.home, { ...rec, verdict: 'reject-invalid', reason: String((err as Error).message).slice(0, 300) })
        }
      }
      for (const d of losers) await discard(o.home, d)
      if (winner) {
        const head = await promote(o.home, winner.d)
        await discard(o.home, winner.d)
        status.accepted.push(head)
        base = undefined
      }
    }
    save({ state: 'done', stop: 'rounds', phase: undefined, finishedAt: now().toISOString() })
  } catch (err) {
    if (err instanceof Halt) save({ state: err.why === 'stopped' ? 'stopped' : 'done', stop: err.why, phase: undefined, finishedAt: now().toISOString() })
    else save({ state: 'failed', error: String((err as Error)?.message ?? err).slice(0, 300), phase: undefined, finishedAt: now().toISOString() })
  } finally {
    // drafts left by an interrupted round
    const wt = path.join(evolveStateDir(o.home), 'worktrees')
    if (fs.existsSync(wt)) for (const id of fs.readdirSync(wt)) await discard(o.home, { id, branch: `cand/${id}`, dir: path.join(wt, id), base: '' })
    fs.rmSync(stopFile(o.home), { force: true })
  }
  return { ...status }
}
