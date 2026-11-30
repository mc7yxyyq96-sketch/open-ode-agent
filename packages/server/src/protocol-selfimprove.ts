// `ode optimize` (P2) and harness evolution (P3): settings, evaluation sets, estimates, runs and results.
import type { Adoption, CostEstimate, EditRecord, EvalTask, EvolveSettings, EvolveStatus, OptimizeRun, OptimizeSettings, TargetRef } from '@ode/core'
export type { Adoption, CostEstimate, EditRecord, EvalTask, EvolveSettings, EvolveStatus, OptimizeRun, OptimizeSettings, TargetRef }

export interface EvalSetSummary {
  name: string
  tasks: number
  updatedAt: string
  error?: string
}

export interface SelfImproveResponse {
  optimize: OptimizeSettings & { running?: string }
  evolve: EvolveSettings & { running: boolean }
  evalsets: EvalSetSummary[]
  /** local data encryption is on (required to store sets and results) */
  encrypted: boolean
}

export interface SelfImprovePutBody {
  optimize?: { enabled?: boolean; maxUsd?: number; maxMetricCalls?: number }
  evolve?: { enabled?: boolean; maxUsd?: number; maxRounds?: number }
}

export interface EvalSetResponse {
  name: string
  tasks: EvalTask[]
  updatedAt: string
}

export interface OptimizeBody {
  /** skill:<name> or role:<name> */
  target: string
  evalset: string
  /** project folder (a git repository) */
  cwd: string
  provider?: string
  model?: string
  maxMetricCalls?: number
  maxUsd?: number
  /** the user saw the estimate and said yes (required to start) */
  confirm?: boolean
}

export interface EstimateResponse {
  estimate: CostEstimate
  tasks: number
  model: string
  /** optimize: what is changed if the result is approved */
  target?: TargetRef & { file: string }
  /** the price of this model is not known: only the call caps limit the run */
  priceUnknown: boolean
}

/** a run without the full texts (list view) */
export type OptimizeRunSummary = Omit<OptimizeRun, 'seedText' | 'bestText' | 'applied'> & { applied?: { at: string; file: string } }

export interface OptimizeRunsResponse {
  runs: OptimizeRunSummary[]
}

export interface EvolveBody {
  evalset: string
  cwd: string
  provider?: string
  model?: string
  rounds?: number
  candidatesPerRound?: number
  repeats?: number
  maxUsd?: number
  confirm?: boolean
}

export interface EvolveResponse {
  status?: EvolveStatus
  history: EditRecord[]
  generations: Array<{ commit: string; at: string; subject: string }>
  installed?: { commit?: string; version?: string; enabled: boolean }
  adoptions: Adoption[]
  /** folder of the local evolution repository */
  repo: string
  exists: boolean
}

export interface EvolveDiffResponse {
  commit: string
  diff: string
}
