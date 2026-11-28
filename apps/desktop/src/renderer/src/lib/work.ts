// The work the highlight worker does, plus a small promise client for it. Pure enough to test
// in Node with a fake worker (see test/perf.test.ts).
import type { DiffLine } from '@ode/client'
import { shikiTokens, type Tok } from './shiki'
import { pairedRanges, type Range } from './worddiff'

export type WorkRequest = { id: number } & ({ kind: 'tokens'; code: string; lang: string } | { kind: 'pairs'; lines: DiffLine[] })
export type WorkResponse = { id: number; ok: true; tokens?: Tok[][]; pairs?: [number, Range[]][] } | { id: number; ok: false; error: string }

export async function handleWork(r: WorkRequest): Promise<WorkResponse> {
  try {
    if (r.kind === 'tokens') return { id: r.id, ok: true, tokens: await shikiTokens(r.code, r.lang) }
    return { id: r.id, ok: true, pairs: [...pairedRanges(r.lines)] }
  } catch (e) {
    return { id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export interface WorkerLike {
  postMessage(m: WorkRequest): void
  onmessage: ((e: { data: WorkResponse }) => void) | null
  onerror: ((e: unknown) => void) | null
}

type Pending = { resolve: (r: WorkResponse) => void; reject: (e: Error) => void }
type Job = { kind: 'tokens'; code: string; lang: string } | { kind: 'pairs'; lines: DiffLine[] }

/**
 * Promise wrapper around a worker. Replies are matched by id (they may arrive out of order).
 * If the worker fails to start or crashes, every pending and later job runs on `fallback`
 * (in-thread) instead, so highlighting degrades to slower, never to missing.
 */
export function createWorkClient(spawn: (() => WorkerLike) | undefined, fallback: (r: WorkRequest) => Promise<WorkResponse> = handleWork) {
  let w: WorkerLike | undefined
  let dead = !spawn
  let seq = 0
  const pending = new Map<number, Pending & { req: WorkRequest }>()
  const fail = () => {
    dead = true
    w = undefined
    const jobs = [...pending.values()]
    pending.clear()
    for (const p of jobs) fallback(p.req).then(p.resolve, p.reject)
  }
  const worker = () => {
    if (w || dead) return w
    try {
      w = spawn!()
      w.onmessage = (e) => {
        const p = pending.get(e.data.id)
        if (!p) return
        pending.delete(e.data.id)
        p.resolve(e.data)
      }
      w.onerror = fail
    } catch {
      dead = true
    }
    return w
  }
  return {
    get usingWorker() {
      return !dead
    },
    pending: () => pending.size,
    run(job: Job): Promise<WorkResponse> {
      const req = { id: ++seq, ...job } as WorkRequest
      const ww = worker()
      if (!ww) return fallback(req)
      return new Promise((resolve, reject) => {
        pending.set(req.id, { resolve, reject, req })
        ww.postMessage(req)
      })
    },
  }
}
