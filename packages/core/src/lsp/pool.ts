/** BL-072: one language server per (workspace, language), started on first use and stopped when idle. */
import path from 'node:path'
import { LspClient } from './client'
import { LSP_SERVERS, resolveServer, specForFile, type LspServerSpec } from './servers'

export type LspHandle = { client: LspClient; spec: LspServerSpec } | { error: string; spec?: LspServerSpec; missing?: boolean }

export interface LspPoolOptions {
  specs?: LspServerSpec[]
  env?: NodeJS.ProcessEnv
  /** stop a server after this long without requests (default 10 min) */
  idleMs?: number
}

/** BL-072c: the pool's live state (ms timestamps) */
export interface LspPoolDetails {
  running: Array<{ id: string; name: string; root: string; pid?: number; startedAt: number; lastUsed: number; openFiles: number; errors: number; warnings: number }>
  starting: Array<{ id: string; name: string; root: string; since: number }>
  /** start failures from the last minute (they are not retried before then, except by start()) */
  failed: Array<{ id: string; root: string; error: string; at: number; /** BL-256: what the server wrote to stderr */ log?: string }>
  idleMs: number
}

export class LspPool {
  private clients = new Map<string, { client: LspClient; spec: LspServerSpec } | { error: string; at: number; log?: string }>()
  private sweeper?: NodeJS.Timeout
  private starting = new Map<string, { spec: LspServerSpec; root: string; at: number; promise: Promise<LspHandle>; cancelled?: boolean }>()
  readonly specs: LspServerSpec[]
  constructor(private o: LspPoolOptions = {}) {
    this.specs = o.specs ?? LSP_SERVERS
  }

  specFor(file: string) {
    return specForFile(file, this.specs)
  }

  /** the running (or newly started) server for this file */
  async forFile(file: string, root: string): Promise<LspHandle> {
    const spec = this.specFor(file)
    if (!spec) return { error: `No language server is known for ${path.extname(file) || path.basename(file)} files.` }
    return this.forSpec(spec, root)
  }

  /** BL-072c: the running (or newly started) server `spec` for `root` */
  async forSpec(spec: LspServerSpec, root: string): Promise<LspHandle> {
    const key = `${path.resolve(root)}\0${spec.id}`
    const have = this.clients.get(key)
    if (have && 'client' in have) {
      if (have.client.alive) return { client: have.client, spec }
      this.clients.delete(key)
    } else if (have && Date.now() - have.at < 60_000) return { error: have.error, spec }
    const inflight = this.starting.get(key)
    if (inflight && !inflight.cancelled) return inflight.promise
    const r = resolveServer(spec, root, this.o.env)
    if ('missing' in r) {
      const error = r.disabled
        ? `Language servers are turned off (ODE_LSP=off or ODE_LSP_${spec.id.toUpperCase()}=off).`
        : `No ${spec.name} found (looked in node_modules/.bin and PATH). Install it with: ${spec.install}.`
      return { error, spec, missing: true }
    }
    const client = new LspClient({ command: r.command, args: r.args, root, name: spec.name, env: this.o.env, initializationOptions: spec.initializationOptions })
    // BL-072c: visible as "starting" on the Language servers page while initialize runs; concurrent callers share one startup
    const entry: { spec: LspServerSpec; root: string; at: number; promise: Promise<LspHandle>; cancelled?: boolean } = {
      spec,
      root: path.resolve(root),
      at: Date.now(),
      promise: undefined as unknown as Promise<LspHandle>,
    }
    entry.promise = (async (): Promise<LspHandle> => {
      try {
        await client.start()
      } catch (e: any) {
        client.kill()
        const error = `${spec.name} failed to start: ${e?.message ?? e}`
        const log = client.stderrLog
        if (!entry.cancelled) this.clients.set(key, { error, at: Date.now(), ...(log ? { log } : {}) })
        return { error, spec }
      } finally {
        if (this.starting.get(key) === entry) this.starting.delete(key)
      }
      if (entry.cancelled) {
        await client.stop().catch(() => client.kill())
        return { error: `${spec.name} was stopped while starting.`, spec }
      }
      this.clients.set(key, { client, spec })
      this.sweep()
      return { client, spec }
    })()
    this.starting.set(key, entry)
    return entry.promise
  }

  /** BL-072c: start `id` for `root` now (the Language servers page's Start button); a recent failure is retried */
  async start(id: string, root: string): Promise<LspHandle> {
    const spec = this.specs.find((s) => s.id === id)
    if (!spec) return { error: `No language server called ${id}.` }
    const key = `${path.resolve(root)}\0${spec.id}`
    const have = this.clients.get(key)
    if (have && 'error' in have) this.clients.delete(key)
    return this.forSpec(spec, root)
  }

  /** BL-072c: stop the servers matching `filter` (all when empty); returns how many were stopped. Failures are forgotten too. */
  async stop(filter: { id?: string; root?: string } = {}): Promise<number> {
    const root = filter.root ? path.resolve(filter.root) : undefined
    for (const [k, s] of this.starting) {
      const [r, id] = k.split('\0') as [string, string]
      if ((root && r !== root) || (filter.id && id !== filter.id)) continue
      s.cancelled = true
      this.starting.delete(k)
    }
    const hits: LspClient[] = []
    for (const [k, v] of this.clients) {
      const [r, id] = k.split('\0') as [string, string]
      if ((root && r !== root) || (filter.id && id !== filter.id)) continue
      this.clients.delete(k)
      if ('client' in v && v.client.alive) hits.push(v.client)
    }
    await Promise.all(hits.map((c) => c.stop()))
    return hits.length
  }

  /** BL-072c: stop then start `id` for `root` (fresh project state, e.g. after installing packages) */
  async restart(id: string, root: string): Promise<LspHandle> {
    await this.stop({ id, root })
    return this.start(id, root)
  }

  /** BL-072c: what runs, what is starting and what failed lately (for the Language servers page) */
  details(now = Date.now()): LspPoolDetails {
    const running: LspPoolDetails['running'] = []
    const failed: LspPoolDetails['failed'] = []
    for (const [k, v] of this.clients) {
      const [root, id] = k.split('\0') as [string, string]
      if ('client' in v) {
        if (!v.client.alive) continue
        running.push({ id, name: v.client.name, root, pid: v.client.pid, startedAt: v.client.startedAt, lastUsed: v.client.lastUsed, openFiles: v.client.openFiles, ...v.client.diagnosticCounts() })
      } else if (now - v.at < 60_000) failed.push({ id, root, error: v.error, at: v.at, ...(v.log ? { log: v.log } : {}) })
    }
    const starting = [...this.starting.values()].map((x) => ({ id: x.spec.id, name: x.spec.name, root: x.root, since: x.at }))
    return { running, starting, failed, idleMs: this.idleMs }
  }

  get idleMs() {
    return this.o.idleMs ?? 10 * 60_000
  }

  private sweep() {
    if (this.sweeper) return
    const idle = this.idleMs
    this.sweeper = setInterval(() => {
      for (const [k, v] of this.clients) if ('client' in v && Date.now() - v.client.lastUsed > idle) { this.clients.delete(k); void v.client.stop() }
      if (![...this.clients.values()].some((v) => 'client' in v)) { clearInterval(this.sweeper); this.sweeper = undefined }
    }, Math.min(idle, 60_000))
    this.sweeper.unref?.()
  }

  running() {
    return [...this.clients.values()].flatMap((v) => ('client' in v && v.client.alive ? [{ name: v.client.name, root: v.client.root }] : []))
  }

  async dispose() {
    if (this.sweeper) clearInterval(this.sweeper)
    this.sweeper = undefined
    for (const s of this.starting.values()) s.cancelled = true
    this.starting.clear()
    const all = [...this.clients.values()]
    this.clients.clear()
    await Promise.all(all.map((v) => ('client' in v ? v.client.stop() : undefined)))
  }

  killAll() {
    for (const v of this.clients.values()) if ('client' in v) v.client.kill()
    this.clients.clear()
  }
}

let shared: LspPool | undefined
/** the process-wide pool the tools use unless a context brings its own */
export function sharedLspPool(): LspPool {
  if (!shared) {
    shared = new LspPool()
    const pool = shared
    process.once('exit', () => pool.killAll())
  }
  return shared
}
