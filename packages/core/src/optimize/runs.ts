/**
 * `ode optimize` results: one encrypted record per run in `~/.ode/optimize/runs/<id>.json` (mode 0600). A finished run
 * waits for the user: approve (write the best text, keep the old one), reject, or later roll back an approved one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { openText, sealText } from '../enterprise/at-rest'
import { assertEncryption, SelfImproveError, type CostEstimate } from '../selfimprove/common'
import { meanScore, type GepaResult, type GepaStop } from './gepa'
import { restoreTarget, writeTarget, type AppliedVersion, type ResolvedTarget, type TargetRef } from './targets'

export type OptimizeStatus = 'running' | 'done' | 'failed' | 'stopped' | 'applied' | 'rejected' | 'rolled-back'

export interface OptimizeCandidateView {
  id: string
  parent?: string
  mean: number
  /** per task score, null = not run */
  scores: Array<number | null>
  full: boolean
}

export interface OptimizeRun {
  id: string
  target: TargetRef
  /** where an approved version goes */
  file: string
  evalset: string
  taskIds: string[]
  cwd: string
  model: string
  status: OptimizeStatus
  createdAt: string
  finishedAt?: string
  estimate: CostEstimate
  spent: { calls: number; usd: number; unpriced: boolean }
  seedText: string
  seedMean: number
  bestText?: string
  bestMean?: number
  bestId?: string
  gain?: number
  noiseFloor?: number
  recommended?: boolean
  stop?: GepaStop
  candidates: OptimizeCandidateView[]
  refused: number
  error?: string
  applied?: AppliedVersion
  /** a short progress line while running */
  progress?: string
}

export const optimizeDir = (home: string) => path.join(home, '.ode', 'optimize', 'runs')
const RUN_ID_RE = /^opt_[a-z0-9]{6,20}$/
const fileOf = (home: string, id: string) => {
  if (!RUN_ID_RE.test(id)) throw new SelfImproveError(`No optimize run ${id}.`, 'not-found')
  return path.join(optimizeDir(home), `${id}.json`)
}

export function saveRun(home: string, run: OptimizeRun): void {
  assertEncryption()
  fs.mkdirSync(optimizeDir(home), { recursive: true, mode: 0o700 })
  const file = fileOf(home, run.id)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, sealText(JSON.stringify(run)), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function loadRun(home: string, id: string): OptimizeRun {
  const file = fileOf(home, id)
  if (!fs.existsSync(file)) throw new SelfImproveError(`No optimize run ${id}.`, 'not-found')
  return JSON.parse(openText(fs.readFileSync(file, 'utf8')))
}

/** newest first */
export function listRuns(home: string): OptimizeRun[] {
  const dir = optimizeDir(home)
  if (!fs.existsSync(dir)) return []
  const out: OptimizeRun[] = []
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    try {
      out.push(loadRun(home, f.slice(0, -5)))
    } catch {
      /* unreadable (other key): skipped */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function newRun(o: { id: string; target: ResolvedTarget; evalset: string; taskIds: string[]; cwd: string; model: string; estimate: CostEstimate; now?: Date }): OptimizeRun {
  return {
    id: o.id,
    target: { kind: o.target.kind, name: o.target.name },
    file: o.target.writeTo,
    evalset: o.evalset,
    taskIds: o.taskIds,
    cwd: o.cwd,
    model: o.model,
    status: 'running',
    createdAt: (o.now ?? new Date()).toISOString(),
    estimate: o.estimate,
    spent: { calls: 0, usd: 0, unpriced: false },
    seedText: o.target.text,
    seedMean: 0,
    candidates: [],
    refused: 0,
  }
}

/** fold a GEPA result into the record */
export function finishRun(run: OptimizeRun, r: GepaResult, spent: OptimizeRun['spent'], status: 'done' | 'stopped' = 'done', now = new Date()): OptimizeRun {
  const better = r.best !== r.seed
  return {
    ...run,
    status: r.stop === 'stopped' ? 'stopped' : status,
    finishedAt: now.toISOString(),
    spent,
    seedMean: meanScore(r.seed),
    ...(better ? { bestText: r.best.text, bestMean: meanScore(r.best), bestId: r.best.id } : {}),
    gain: r.gain,
    noiseFloor: r.noiseFloor,
    recommended: r.recommended,
    stop: r.stop,
    candidates: r.candidates.map((c) => ({ id: c.id, ...(c.parent ? { parent: c.parent } : {}), mean: meanScore(c), scores: c.results.map((x) => (x ? x.score : null)), full: c.full })),
    refused: r.refused.length,
    progress: undefined,
  }
}

/**
 * Write the best text. Only the user calls this (the server route, the CLI): the agent has no tool for it.
 * A result below the noise floor needs `force` (the UI says it is not recommended).
 */
export function approveRun(home: string, id: string, o: { force?: boolean; now?: Date } = {}): OptimizeRun {
  const run = loadRun(home, id)
  if (run.status !== 'done' && run.status !== 'stopped') throw new SelfImproveError(`This run is ${run.status}; only a finished run can be approved.`, 'state')
  if (!run.bestText) throw new SelfImproveError('This run found nothing better than the current text.', 'state')
  if (!run.recommended && !o.force) throw new SelfImproveError('The gain is within the noise floor, so this result is not recommended. Approve it anyway to apply it.', 'state')
  const cur = fs.existsSync(run.file) ? fs.readFileSync(run.file, 'utf8') : undefined
  if (cur !== undefined && cur !== run.seedText) throw new SelfImproveError(`${path.basename(run.file)} changed since the run started; run it again on the new text.`, 'state')
  const applied = writeTarget(run.file, run.bestText, o.now)
  const next: OptimizeRun = { ...run, status: 'applied', applied }
  saveRun(home, next)
  return next
}

export function rejectRun(home: string, id: string): OptimizeRun {
  const run = loadRun(home, id)
  if (run.status === 'applied') throw new SelfImproveError('This result is applied; roll it back instead.', 'state')
  if (run.status === 'running') throw new SelfImproveError('This run is still going; stop it first.', 'busy')
  const next: OptimizeRun = { ...run, status: 'rejected' }
  saveRun(home, next)
  return next
}

/** put the old text back (refused when the file was edited after approval) */
export function rollbackRun(home: string, id: string): OptimizeRun {
  const run = loadRun(home, id)
  if (run.status !== 'applied' || !run.applied) throw new SelfImproveError('Only an applied result can be rolled back.', 'state')
  restoreTarget(run.applied)
  const next: OptimizeRun = { ...run, status: 'rolled-back' }
  saveRun(home, next)
  return next
}

/** runs left `running` by a process that ended (app quit mid-run) are marked stopped */
export function settleStaleRuns(home: string, live: Set<string>): void {
  for (const r of listRuns(home)) if (r.status === 'running' && !live.has(r.id)) saveRun(home, { ...r, status: 'stopped', error: 'the app closed while this run was going', progress: undefined })
}
