/**
 * BL-070b: a small pool of worker threads that parse RepoMap files off the main thread. Off until a host
 * configures it with the worker entry (`parse-worker.ts`, or the bundled `repo-map-worker.js`), because how that
 * file is found depends on how the host runs (tsx, Electron bundle). Any worker failure falls back to parsing
 * in-process, so a broken worker never breaks the tools.
 */
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { ParseJob, ParseReply, RepoFile } from './parse'
import { toCsr, type Graph, type GraphInput, type GraphJob, type GraphReply, type PackedGraph } from './graph'

export interface RepoMapWorkerConfig {
  /** worker entry (file path or file: URL) */
  url: string | URL
  /** Node flags for the worker, e.g. `['--import', <tsx loader URL>]` when running TypeScript sources */
  execArgv?: string[]
  /** number of threads (default: cores − 1, at most 4) */
  size?: number
  /** parse in workers only when at least this many files need parsing (default 48; smaller jobs are quicker inline) */
  threshold?: number
  /** stop idle threads after this long (default 20 s) */
  idleMs?: number
  /** BL-070c: build the link graph and run PageRank in a worker when the repo has at least this many files (default 2,000) */
  graphThreshold?: number
}

export interface RepoMapWorkerStatus {
  configured: boolean
  running: number
  /** why the pool turned itself off (worker failed to start or crashed) */
  failed?: string
  /** files parsed in workers so far */
  parsedFiles: number
  jobs: number
  /** BL-070c: graphs built / rankings run in a worker so far */
  graphs?: number
  ranks?: number
}

interface Slot {
  worker: Worker
  pending: Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>
}

let cfg: RepoMapWorkerConfig | null = null
let slots: Slot[] = []
let failed: string | undefined
let nextId = 1
let idleTimer: NodeJS.Timeout | undefined
let parsedFiles = 0
let jobs = 0
let graphs = 0
let ranks = 0

/** Turn worker parsing on (with the worker entry) or off (`null`). Running threads are stopped. */
export function configureRepoMapWorkers(c: RepoMapWorkerConfig | null) {
  void stopRepoMapWorkers()
  cfg = c
  failed = undefined
}

export function repoMapWorkerStatus(): RepoMapWorkerStatus {
  return { configured: !!cfg, running: slots.length, ...(failed ? { failed } : {}), parsedFiles, jobs, graphs, ranks }
}

export async function stopRepoMapWorkers() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = undefined
  const old = slots
  slots = []
  for (const s of old) for (const p of s.pending.values()) p.reject(new Error('repo map workers stopped'))
  await Promise.all(old.map((s) => s.worker.terminate().catch(() => 0)))
}

/** can `n` misses go to the workers? */
export function useRepoMapWorkers(n: number) {
  return !!cfg && !failed && n >= (cfg.threshold ?? 48)
}

function poolSize() {
  const want = cfg?.size ?? Math.min(4, Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1))
  return Math.max(1, Math.min(8, want))
}

function fail(reason: string) {
  failed ??= reason
  void stopRepoMapWorkers()
}

function spawn(): Slot {
  const worker = new Worker(cfg!.url, { ...(cfg!.execArgv ? { execArgv: cfg!.execArgv } : {}), stdout: true, stderr: true })
  const slot: Slot = { worker, pending: new Map() }
  worker.on('message', (m: ParseReply | GraphReply | { ready: true }) => {
    if ('ready' in m) return
    const p = slot.pending.get(m.id)
    if (!p) return
    slot.pending.delete(m.id)
    p.resolve(m)
    settle()
  })
  const die = (why: string) => {
    for (const p of slot.pending.values()) p.reject(new Error(why))
    slot.pending.clear()
    if (slots.includes(slot)) fail(why)
  }
  worker.on('error', (e) => die(`worker error: ${e?.message ?? e}`))
  worker.on('exit', (code) => {
    if (slots.includes(slot)) die(`worker exited (${code})`)
  })
  worker.unref()
  return slot
}

/** ref the threads while work is pending (so a CLI does not exit mid-parse); stop them when idle for a while */
function settle() {
  const busy = slots.some((s) => s.pending.size)
  for (const s of slots) (busy ? s.worker.ref() : s.worker.unref())
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = undefined
  if (!busy && slots.length) {
    idleTimer = setTimeout(() => void stopRepoMapWorkers(), cfg?.idleMs ?? 20_000)
    idleTimer.unref()
  }
}

/**
 * Parse `items` of `root` in the worker threads. Resolves one entry per item (`null` = unreadable) or
 * `undefined` when the pool is unavailable or a worker failed — the caller then parses in-process.
 */
export async function parseInWorkers(root: string, items: ParseJob['items'], signal?: AbortSignal, parser?: ParseJob['parser']): Promise<Array<RepoFile | null> | undefined> {
  if (!cfg || failed || !items.length) return undefined
  try {
    while (slots.length < poolSize()) slots.push(spawn())
  } catch (e: any) {
    fail(`worker did not start: ${e?.message ?? e}`)
    return undefined
  }
  if (idleTimer) clearTimeout(idleTimer)
  // several chunks per thread so a slow file does not hold one thread while the others idle
  const chunk = Math.max(16, Math.ceil(items.length / (slots.length * 4)))
  const parts: Array<Promise<ParseReply>> = []
  for (let b = 0, k = 0; b < items.length; b += chunk, k++) {
    const slot = slots[k % slots.length]!
    const id = nextId++
    const job: ParseJob = { id, root, items: items.slice(b, b + chunk), ...(parser === 'tree-sitter' ? { parser } : {}) }
    parts.push(new Promise<ParseReply>((resolve, reject) => {
      slot.pending.set(id, { resolve, reject })
      slot.worker.postMessage(job)
    }))
    jobs++
  }
  settle()
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('aborted'))
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const replies = await Promise.race([Promise.all(parts), aborted])
    const out = replies.flatMap((r) => r.files)
    parsedFiles += out.length
    return out
  } catch (e: any) {
    if (e?.message === 'aborted') throw e
    return undefined
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
  }
}

/** BL-070c: is a repo of `n` files big enough to link and rank in a worker? */
export function useGraphWorker(n: number) {
  return !!cfg && !failed && n >= (cfg.graphThreshold ?? 2000)
}

/** run one graph job on the first thread (it keeps the last graph, so a later ranking finds it there) */
async function graphJob<T extends GraphReply>(job: GraphJob, signal?: AbortSignal): Promise<T | undefined> {
  if (!cfg || failed) return undefined
  try {
    if (!slots.length) slots.push(spawn())
  } catch (e: any) {
    fail(`worker did not start: ${e?.message ?? e}`)
    return undefined
  }
  if (idleTimer) clearTimeout(idleTimer)
  const slot = slots[0]!
  const reply = new Promise<GraphReply>((resolve, reject) => {
    slot.pending.set(job.id, { resolve, reject })
    slot.worker.postMessage(job)
  })
  settle()
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('aborted'))
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const r = await Promise.race([reply, aborted])
    return r.type === job.type ? (r as T) : undefined
  } catch (e: any) {
    if (e?.message === 'aborted') {
      // the thread finishes the job on its own; its reply is simply dropped
      slot.pending.delete(job.id)
      settle()
      throw e
    }
    return undefined
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
  }
}

/** BL-070c: build the link graph in a worker, packed (`undefined` = unavailable or failed: build it in-process) */
export async function graphInWorker(input: GraphInput, signal?: AbortSignal): Promise<PackedGraph | undefined> {
  const r = await graphJob<Extract<GraphReply, { type: 'graph' }>>({ id: nextId++, type: 'graph', input }, signal)
  if (r) graphs++
  return r?.graph
}

/** BL-070c: PageRank in a worker; sends only the personalisation vector when the thread still holds this graph */
export async function rankInWorker(g: Pick<Graph, 'key' | 'out'>, n: number, personal: Float64Array | undefined, signal?: AbortSignal): Promise<Float64Array | undefined> {
  let r = await graphJob<Extract<GraphReply, { type: 'rank' }>>({ id: nextId++, type: 'rank', key: g.key, n, ...(personal ? { personal } : {}) }, signal)
  // the thread was restarted (idle stop) or built another graph since: send the edges once, flat
  if (r?.missing) r = await graphJob<Extract<GraphReply, { type: 'rank' }>>({ id: nextId++, type: 'rank', key: g.key, n, edges: toCsr(g.out), ...(personal ? { personal } : {}) }, signal)
  if (r?.ranks) ranks++
  return r?.ranks
}

/**
 * Worker config for hosts running the TypeScript sources (CLI via tsx, `node --import tsx` server, tests):
 * `parse-worker.ts` next to this file, started with a TS loader (`tsLoader` = URL of tsx's loader, default: the
 * current process flags). `null` when the source file is not there (bundled builds ship their own worker file).
 */
export function sourceRepoMapWorker(tsLoader?: string): RepoMapWorkerConfig | null {
  const url = new URL('./parse-worker.ts', import.meta.url)
  if (url.protocol !== 'file:' || !fs.existsSync(fileURLToPath(url))) return null
  return { url, execArgv: tsLoader ? ['--import', tsLoader] : [...process.execArgv] }
}

/** `ODE_REPO_MAP_WORKER=0` turns worker parsing off; `ODE_REPO_MAP_CACHE=0` the disk cache */
export const repoMapEnvOff = (name: 'ODE_REPO_MAP_WORKER' | 'ODE_REPO_MAP_CACHE' | 'ODE_CODE_INDEX_WATCH', env: NodeJS.ProcessEnv = process.env) => /^(0|false|off|no)$/i.test(env[name] ?? '')
