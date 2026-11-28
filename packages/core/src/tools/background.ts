import { spawn, type ChildProcess } from 'node:child_process'
import { commandSpawnOptions, killCommandTree, shellCommand } from '../sandbox/shell'

export type JobStatus = 'running' | 'exited' | 'killed' | 'failed'

/** A snapshot of one background shell job (safe to send to clients). */
export interface JobInfo {
  id: string
  command: string
  description?: string
  cwd: string
  pid?: number
  status: JobStatus
  /** exit code once the process ended (null when it was ended by a signal) */
  exitCode?: number | null
  signal?: string | null
  startedAt: string
  endedAt?: string
  /** BL-091: the job runs in the OS sandbox in this mode */
  sandbox?: 'read-only' | 'workspace-write'
  /** SA-01: a foreground Bash command that ran past the auto-background limit and was handed over (not restarted) */
  adopted?: boolean
  /** total output characters produced so far (stdout + stderr, ANSI stripped) */
  outputChars: number
  /** characters dropped from the front of the ring buffer */
  droppedChars: number
  /** last few lines of output, for live previews */
  tail: string
}

export interface JobRead {
  job: JobInfo
  /** output since the previous read (or since `since`) */
  output: string
  /** characters the reader missed because the ring buffer had already dropped them */
  missed: number
  /** absolute offset to pass as `since` next time */
  next: number
}

export type JobChange = { kind: 'start' | 'output' | 'exit'; job: JobInfo }

export interface BackgroundJobsOptions {
  /** ring buffer size per job in characters (default 1 MB) */
  maxBufferChars?: number
  /** running jobs allowed at once (default 8) */
  maxRunning?: number
  /** characters in `JobInfo.tail` (default 4000) */
  tailChars?: number
  /** milliseconds between SIGTERM and SIGKILL in `kill()` (default 1500) */
  killGraceMs?: number
}

interface Job {
  info: Omit<JobInfo, 'outputChars' | 'droppedChars' | 'tail'>
  child?: ChildProcess
  buf: string
  /** absolute offset of buf[0] */
  base: number
  /** the model's read cursor (BashOutput) */
  cursor: number
  done: Promise<void>
  pending: string
  /** SA-02: the model was told this job ended (on a tool result or in an automatic follow-up turn) */
  noticed?: boolean
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g

const live = new Set<BackgroundJobs>()
let exitHook = false

/**
 * Long-running shell commands started by `Bash` with `run_in_background` (dev servers, watchers, builds).
 * Output is kept in a per-job ring buffer; the agent reads new output with `BashOutput` and stops a job with
 * `KillBash`. Every running job is killed when the owner calls `killAll()` or the process exits.
 */
export class BackgroundJobs {
  private jobs = new Map<string, Job>()
  private listeners = new Set<(c: JobChange) => void>()
  private n = 0
  private opts: Required<BackgroundJobsOptions>

  constructor(o: BackgroundJobsOptions = {}) {
    this.opts = {
      maxBufferChars: o.maxBufferChars ?? 1_000_000,
      maxRunning: o.maxRunning ?? 8,
      tailChars: o.tailChars ?? 4000,
      killGraceMs: o.killGraceMs ?? 1500,
    }
    live.add(this)
    if (!exitHook) {
      exitHook = true
      // last resort: never leave dev servers behind when the agent process goes away
      process.once('exit', () => {
        for (const m of live) m.killAllSync()
      })
    }
  }

  /** subscribe to job starts, output and exits; returns an unsubscribe function */
  onChange(fn: (c: JobChange) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(kind: JobChange['kind'], j: Job) {
    const job = this.snapshot(j)
    for (const l of this.listeners) {
      try {
        l({ kind, job })
      } catch {
        /* a listener must not break the job */
      }
    }
  }

  get runningCount() {
    return [...this.jobs.values()].filter((j) => j.info.status === 'running').length
  }

  /** Start `command` with bash in `cwd`. Throws when too many jobs are running. */
  start(command: string, cwd: string, o: { description?: string; env?: NodeJS.ProcessEnv; /** BL-091: run this argv instead of `bash -c command` (sandbox wrapper) */ argv?: { file: string; args: string[] }; sandbox?: JobInfo['sandbox'] } = {}): JobInfo {
    this.roomCheck()
    const argv = o.argv ?? shellCommand(command)
    const child = spawn(argv.file, argv.args, { cwd, env: o.env ?? process.env, ...commandSpawnOptions(), stdio: ['ignore', 'pipe', 'pipe'] })
    return this.track(child, command, cwd, o)
  }

  /** SA-01: is there room for one more running job? (`adopt` and `start` throw when not) */
  get hasRoom(): boolean {
    return this.runningCount < this.opts.maxRunning
  }

  /**
   * SA-01: take over a child that is already running (a foreground Bash command past the auto-background limit). The
   * process is not restarted: its output so far becomes the start of the buffer (already shown to the model, so the
   * model's read cursor starts after it) and later output, exit and kill work like any job. The caller must have
   * removed its own stdout / stderr / close listeners first. Throws when too many jobs are running.
   */
  adopt(child: ChildProcess, command: string, cwd: string, o: { description?: string; sandbox?: JobInfo['sandbox']; output?: string; startedAt?: string } = {}): JobInfo {
    this.roomCheck()
    return this.track(child, command, cwd, { ...o, adopted: true })
  }

  private roomCheck() {
    if (!this.hasRoom) throw new Error(`${this.opts.maxRunning} background jobs are already running; stop one with KillBash first`)
  }

  private track(child: ChildProcess, command: string, cwd: string, o: { description?: string; sandbox?: JobInfo['sandbox']; output?: string; startedAt?: string; adopted?: boolean }): JobInfo {
    const id = `bg-${++this.n}`
    let resolveDone!: () => void
    const j: Job = {
      info: { id, command, description: o.description, cwd, status: 'running', startedAt: o.startedAt ?? new Date().toISOString(), ...(o.sandbox ? { sandbox: o.sandbox } : {}), ...(o.adopted ? { adopted: true } : {}) },
      buf: '',
      base: 0,
      cursor: 0,
      pending: '',
      done: new Promise<void>((r) => (resolveDone = r)),
    }
    this.jobs.set(id, j)
    j.child = child
    j.info.pid = child.pid
    if (o.output) {
      this.push(j, o.output)
      j.cursor = j.base + j.buf.length
    }
    const onData = (d: Buffer) => this.append(j, d.toString())
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    let ended = false
    const end = (status: JobStatus, code: number | null, signal: string | null) => {
      if (ended) return
      ended = true
      this.flush(j)
      if (j.info.status === 'running') j.info.status = status
      j.info.exitCode = code
      j.info.signal = signal
      j.info.endedAt = new Date().toISOString()
      j.child = undefined
      this.emit('exit', j)
      resolveDone()
    }
    child.on('error', (e) => {
      this.append(j, `Failed to start: ${e.message}\n`)
      end('failed', null, null)
    })
    child.on('close', (code, signal) => end(j.info.status === 'killed' ? 'killed' : 'exited', code, signal))
    // an adopted child may already have ended between the hand-over decision and now
    if (o.adopted && (child.exitCode !== null || child.signalCode !== null)) queueMicrotask(() => end('exited', child.exitCode, child.signalCode))
    this.emit('start', j)
    return this.snapshot(j)
  }

  /** SA-02: the model has been told that this job ended */
  markNoticed(id: string) {
    const j = this.jobs.get(id)
    if (j) j.noticed = true
  }

  /** SA-02: was the model told that this job ended? */
  isNoticed(id: string): boolean {
    return !!this.jobs.get(id)?.noticed
  }

  /** SA-02: jobs that ended on their own (not stopped with KillBash) and that the model has not been told about yet */
  pendingEnded(): JobInfo[] {
    return [...this.jobs.values()].filter((j) => !j.noticed && (j.info.status === 'exited' || j.info.status === 'failed')).map((j) => this.snapshot(j))
  }

  private append(j: Job, text: string) {
    // strip ANSI on whole chunks; keep a trailing partial escape for the next chunk
    j.pending += text
    const cut = j.pending.lastIndexOf('\x1b')
    let ready = j.pending
    if (cut >= 0 && j.pending.length - cut < 16 && !/[A-Za-z\x07]/.test(j.pending.slice(cut + 1))) {
      ready = j.pending.slice(0, cut)
      j.pending = j.pending.slice(cut)
    } else j.pending = ''
    this.push(j, ready)
  }

  private flush(j: Job) {
    if (j.pending) this.push(j, j.pending)
    j.pending = ''
  }

  private push(j: Job, raw: string) {
    const text = raw.replace(ANSI, '').replace(/\r\n/g, '\n')
    if (!text) return
    j.buf += text
    const over = j.buf.length - this.opts.maxBufferChars
    if (over > 0) {
      j.buf = j.buf.slice(over)
      j.base += over
    }
    this.emit('output', j)
  }

  private snapshot(j: Job): JobInfo {
    const total = j.base + j.buf.length
    let tail = j.buf.slice(-this.opts.tailChars)
    if (tail.length < j.buf.length) tail = tail.slice(tail.indexOf('\n') + 1)
    return { ...j.info, outputChars: total, droppedChars: j.base, tail }
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map((j) => this.snapshot(j))
  }

  get(id: string): JobInfo | undefined {
    const j = this.jobs.get(id)
    return j && this.snapshot(j)
  }

  /**
   * Output since the last `read` (the model's cursor), or since the absolute offset `since` (clients; the
   * model's cursor is not moved then). With `filter`, only matching lines are returned (the rest is consumed).
   */
  read(id: string, o: { since?: number; filter?: RegExp } = {}): JobRead {
    const j = this.jobs.get(id)
    if (!j) throw new Error(`No background job ${id}`)
    const from = o.since ?? j.cursor
    const missed = Math.max(0, j.base - from)
    let output = j.buf.slice(Math.max(0, from - j.base))
    const next = j.base + j.buf.length
    if (o.since === undefined) j.cursor = next
    if (o.filter) {
      const re = new RegExp(o.filter.source, o.filter.flags.replace('g', ''))
      output = output
        .split('\n')
        .filter((l) => re.test(l))
        .join('\n')
    }
    return { job: this.snapshot(j), output, missed, next }
  }

  /** Wait until the job ends (or `ms` passes). Resolves with the latest snapshot. */
  async wait(id: string, ms?: number): Promise<JobInfo | undefined> {
    const j = this.jobs.get(id)
    if (!j) return undefined
    await (ms === undefined ? j.done : Promise.race([j.done, new Promise((r) => setTimeout(r, ms))]))
    return this.snapshot(j)
  }

  /** Stop a job: SIGTERM to its process group, SIGKILL after a grace period. Resolves once it ended. */
  async kill(id: string): Promise<JobInfo> {
    const j = this.jobs.get(id)
    if (!j) throw new Error(`No background job ${id}`)
    if (j.info.status !== 'running' || !j.child) return this.snapshot(j)
    j.info.status = 'killed'
    signalGroup(j.child, 'SIGTERM')
    const t = setTimeout(() => j.child && signalGroup(j.child, 'SIGKILL'), this.opts.killGraceMs)
    await j.done
    clearTimeout(t)
    return this.snapshot(j)
  }

  /** Stop every running job (session closed, app quitting). */
  async killAll(): Promise<void> {
    await Promise.all([...this.jobs.values()].filter((j) => j.info.status === 'running').map((j) => this.kill(j.info.id)))
  }

  /** synchronous SIGKILL for process exit */
  killAllSync() {
    for (const j of this.jobs.values()) if (j.child && j.info.status === 'running') signalGroup(j.child, 'SIGKILL')
  }

  /** stop everything and detach from the process-exit hook */
  async dispose() {
    await this.killAll()
    live.delete(this)
    this.listeners.clear()
  }
}

function signalGroup(child: ChildProcess, sig: NodeJS.Signals) {
  // BL-209: Windows has no process groups or signals; stop the whole tree with taskkill /T /F
  if (process.platform === 'win32') return killCommandTree(child)
  try {
    process.kill(-child.pid!, sig)
  } catch {
    try {
      child.kill(sig)
    } catch {
      /* already gone */
    }
  }
}

/** "running 2m 5s" / "exited 0 after 3s" style label */
export function describeJob(j: JobInfo, now = Date.now()): string {
  const end = j.endedAt ? Date.parse(j.endedAt) : now
  const secs = Math.max(0, Math.round((end - Date.parse(j.startedAt)) / 1000))
  const dur = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`
  if (j.status === 'running') return `running for ${dur}`
  if (j.status === 'killed') return `killed after ${dur}`
  if (j.status === 'failed') return 'failed to start'
  return j.exitCode === null || j.exitCode === undefined ? `ended by ${j.signal ?? 'signal'} after ${dur}` : `exited ${j.exitCode} after ${dur}`
}

/** the hidden note that tells the model a background job ended (on a tool result, or at the start of a turn) */
export function jobEndedNote(j: JobInfo): string {
  return `[background job ${j.id} ${describeJob(j)}: ${j.command} (BashOutput shows its output)]`
}
