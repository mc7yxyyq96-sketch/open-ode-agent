// AL-a 应用锁: the lock's state machine and password store (main process only). The renderer never sees the
// hash or salt; it gets AppLockState and sends AppLockRequest (shared/app-lock.ts). Kept free of Electron so it
// can be tested directly; app-lock-ipc.ts wires it to IPC, idle time and the system's lock / sleep events.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import {
  backoffMs,
  DEFAULT_IDLE,
  normIdle,
  passwordProblem,
  type AppLockError,
  type AppLockRequest,
  type AppLockResult,
  type AppLockState,
} from '../shared/app-lock'

export type ScryptCost = { N: number; r: number; p: number }
/** ~60–120 ms on a laptop; maxmem 64 MiB */
export const DEFAULT_COST: ScryptCost = { N: 2 ** 15, r: 8, p: 1 }
const KEYLEN = 32

type Stored = { v: 1; salt: string; hash: string; cost: ScryptCost; idleMinutes: number; lockOnSleep: boolean; fails: number; waitUntil: number }

export type AppLockFs = { read(p: string): string | undefined; write(p: string, data: string): void }
export const nodeLockFs: AppLockFs = {
  read: (p) => {
    try {
      return readFileSync(p, 'utf8')
    } catch {
      return undefined
    }
  },
  write: (p, data) => {
    // same-folder temp file + rename: a crash mid-write can't leave half a file (which would read as "no lock")
    const tmp = `${p}.${process.pid}.tmp`
    writeFileSync(tmp, data, { mode: 0o600 })
    try {
      chmodSync(tmp, 0o600)
    } catch {}
    renameSync(tmp, p)
  },
}

export type AppLockDeps = { file: string; fs?: AppLockFs; now?: () => number; cost?: ScryptCost }

function derive(password: string, salt: Buffer, cost: ScryptCost): Promise<Buffer> {
  return new Promise((res, rej) =>
    scryptCb(password.normalize('NFC'), salt, KEYLEN, { ...cost, maxmem: 128 * cost.N * cost.r * 2 }, (e, k) => (e ? rej(e) : res(k))),
  )
}

function parseStored(text: string | undefined): Stored | undefined | 'broken' {
  if (text === undefined || text.trim() === 'null') return undefined // no file, or the password was removed
  try {
    const o = JSON.parse(text) as Partial<Stored>
    const ok =
      o.v === 1 &&
      typeof o.salt === 'string' &&
      typeof o.hash === 'string' &&
      Buffer.from(o.hash, 'base64').length === KEYLEN &&
      o.cost &&
      Number.isInteger(o.cost.N) &&
      o.cost.N >= 2 &&
      o.cost.N <= 2 ** 20 &&
      (o.cost.N & (o.cost.N - 1)) === 0 &&
      Number.isInteger(o.cost.r) &&
      o.cost.r >= 1 &&
      o.cost.r <= 32 &&
      Number.isInteger(o.cost.p) &&
      o.cost.p >= 1 &&
      o.cost.p <= 16
    if (!ok) return 'broken'
    return {
      v: 1,
      salt: o.salt!,
      hash: o.hash!,
      cost: o.cost!,
      idleMinutes: normIdle(o.idleMinutes),
      lockOnSleep: o.lockOnSleep !== false,
      fails: Number.isInteger(o.fails) && o.fails! >= 0 ? o.fails! : 0,
      waitUntil: typeof o.waitUntil === 'number' && o.waitUntil > 0 ? o.waitUntil : 0,
    }
  } catch {
    return 'broken'
  }
}

export class AppLock {
  #file: string
  #fs: AppLockFs
  #now: () => number
  #cost: ScryptCost
  #stored: Stored | undefined
  /** a damaged lock file keeps the app locked with no way in except removing the file (never opens silently) */
  #broken = false
  #locked: boolean
  #listeners = new Set<(s: AppLockState) => void>()
  #busy: Promise<unknown> = Promise.resolve()

  constructor(d: AppLockDeps) {
    this.#file = d.file
    this.#fs = d.fs ?? nodeLockFs
    this.#now = d.now ?? Date.now
    this.#cost = d.cost ?? DEFAULT_COST
    const s = parseStored(this.#fs.read(this.#file))
    if (s === 'broken') this.#broken = true
    else this.#stored = s
    // locked at every launch when a password is set: otherwise quitting and reopening would be a way around it
    this.#locked = this.#broken || !!this.#stored
  }

  get locked() {
    return this.#locked
  }

  state(): AppLockState {
    const s = this.#stored
    return {
      enabled: !!s || this.#broken,
      locked: this.#locked,
      idleMinutes: s?.idleMinutes ?? DEFAULT_IDLE,
      lockOnSleep: s?.lockOnSleep ?? true,
      waitUntil: s && s.waitUntil > this.#now() ? s.waitUntil : 0,
      fails: s?.fails ?? 0,
    }
  }

  onChange(f: (s: AppLockState) => void): () => void {
    this.#listeners.add(f)
    return () => this.#listeners.delete(f)
  }

  /** lock now (no-op without a password); returns whether it is locked */
  lock(): boolean {
    if (!this.#stored && !this.#broken) return false
    if (!this.#locked) {
      this.#locked = true
      this.#emit()
    }
    return true
  }

  /** one request at a time, so two quick unlock tries can't both skip the back-off */
  handle(req: AppLockRequest): Promise<AppLockResult> {
    const run = this.#busy.then(() => this.#handle(req))
    this.#busy = run.catch(() => {})
    return run
  }

  async #handle(req: AppLockRequest): Promise<AppLockResult> {
    const fail = (error: AppLockError): AppLockResult => ({ ok: false, error, state: this.state() })
    const ok = (): AppLockResult => (this.#emit(), { ok: true, state: this.state() })
    if (req.op === 'lock') return this.lock() ? ok() : fail('not-set')
    if (this.#broken) return fail('bad')
    if (req.op === 'unlock') {
      if (!this.#stored) return fail('not-set')
      const v = await this.#verify(req.password)
      if (v !== true) return fail(v)
      this.#locked = false
      return ok()
    }
    // everything else changes the lock itself, so only while it's open
    if (this.#locked) return fail('wait')
    if (req.op === 'set') {
      if (this.#stored) return fail('already-set')
      const p = passwordProblem(req.password, req.confirm)
      if (p) return fail(p)
      this.#stored = { ...(await this.#hash(req.password)), idleMinutes: normIdle(req.idleMinutes), lockOnSleep: req.lockOnSleep ?? true, fails: 0, waitUntil: 0 }
      this.#save()
      return ok()
    }
    if (!this.#stored) return fail('not-set')
    if (req.op === 'settings') {
      if (req.idleMinutes !== undefined) this.#stored.idleMinutes = normIdle(req.idleMinutes, this.#stored.idleMinutes)
      if (req.lockOnSleep !== undefined) this.#stored.lockOnSleep = req.lockOnSleep
      this.#save()
      return ok()
    }
    const v = await this.#verify(req.current)
    if (v !== true) return fail(v)
    if (req.op === 'remove') {
      this.#stored = undefined
      this.#save()
      return ok()
    }
    const p = passwordProblem(req.password, req.confirm)
    if (p) return fail(p)
    this.#stored = { ...this.#stored, ...(await this.#hash(req.password)) }
    this.#save()
    return ok()
  }

  async #hash(password: string) {
    const salt = randomBytes(16)
    const hash = await derive(password, salt, this.#cost)
    return { v: 1 as const, salt: salt.toString('base64'), hash: hash.toString('base64'), cost: this.#cost }
  }

  async #verify(password: string): Promise<true | 'wrong' | 'wait' | 'bad'> {
    const s = this.#stored!
    if (s.waitUntil > this.#now()) return 'wait'
    const want = Buffer.from(s.hash, 'base64')
    let got: Buffer
    try {
      got = await derive(password, Buffer.from(s.salt, 'base64'), s.cost)
    } catch {
      this.#broken = true
      return 'bad'
    }
    if (got.length === want.length && timingSafeEqual(got, want)) {
      if (s.fails || s.waitUntil) ((s.fails = 0), (s.waitUntil = 0), this.#save())
      return true
    }
    s.fails += 1
    const wait = backoffMs(s.fails)
    s.waitUntil = wait ? this.#now() + wait : 0
    this.#save()
    return 'wrong'
  }

  #save() {
    // removing the password writes `null` (reads as none); an empty or cut file reads as damaged → stays locked
    this.#fs.write(this.#file, this.#stored ? JSON.stringify(this.#stored) : 'null')
  }

  #emit() {
    const s = this.state()
    for (const f of this.#listeners) f(s)
  }
}
