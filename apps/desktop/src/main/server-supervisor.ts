export interface ServerReadyInfo {
  url: string
  token: string
}

export interface SupervisedChild {
  readonly pid?: number
  postMessage(message: unknown): void
  kill(): boolean | void
  on(event: 'message', listener: (message: any) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
}

export interface SupervisorTimers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface ServerSupervisorDeps {
  spawn(): SupervisedChild
  loadKeys(): Record<string, string>
  platform?: NodeJS.Platform
  onMessage?(message: any, post: (reply: unknown) => void): boolean | void
  onRestarted?(info: ServerReadyInfo, restartCount: number): void
  onCrash?(code: number, attempt: number): void
  sendSignal?(pid: number, signal: NodeJS.Signals): boolean
  startupTimeoutMs?: number
  stopTimeoutMs?: number
  healthyResetMs?: number
  maxAutoRestarts?: number
  keyAckTimeoutMs?: number
  backoffMs?: (attempt: number) => number
  timers?: SupervisorTimers
}

const DEFAULT_TIMERS: SupervisorTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

const defaultBackoff = (attempt: number) => Math.min(5_000, 250 * 2 ** Math.min(Math.max(0, attempt - 1), 4))

const defaultSendSignal = (pid: number, signal: NodeJS.Signals): boolean => {
  try {
    process.kill(pid, signal)
    return true
  } catch {
    return false
  }
}

/**
 * Supervises the `agent-server` utilityProcess:
 * - Kills timed-out startups (15s default) so hung boots never leak orphan processes.
 * - Auto-restarts on unexpected exit/OOM with bounded exponential backoff, re-hydrating keychain keys.
 * - Updates `info()` dynamically so callers self-heal instead of hitting permanent `ECONNREFUSED`.
 * - Gracefully stops on `before-quit` (`SIGTERM` + `{ type: 'stop' }` + bounded wait before `kill()`).
 */
export function createServerSupervisor(deps: ServerSupervisorDeps) {
  const platform = deps.platform ?? process.platform
  const timers = deps.timers ?? DEFAULT_TIMERS
  const startupTimeoutMs = deps.startupTimeoutMs ?? 15_000
  const stopTimeoutMs = deps.stopTimeoutMs ?? 3_000
  const healthyResetMs = deps.healthyResetMs ?? 10_000
  const maxAutoRestarts = deps.maxAutoRestarts ?? 8
  const keyAckTimeoutMs = deps.keyAckTimeoutMs ?? 150
  const backoffOf = deps.backoffMs ?? defaultBackoff
  const sendSignal = deps.sendSignal ?? defaultSendSignal

  let active: SupervisedChild | undefined
  let readyInfo: ServerReadyInfo | undefined
  let inflight: Promise<ServerReadyInfo> | undefined
  let resolveInflight: ((info: ServerReadyInfo) => void) | undefined
  let rejectInflight: ((err: Error) => void) | undefined
  let exitWaiters: Array<() => void> = []
  let nextKeySeq = 1
  const pendingKeyAcks = new Map<number, (ok: boolean) => void>()
  let restartTimer: unknown
  let healthyTimer: unknown
  let stopping = false
  let stoppingPromise: Promise<void> | undefined
  let consecutiveFailures = 0
  let totalReadyCount = 0

  const flushPendingKeyAcks = (ok: boolean) => {
    for (const resolveAck of pendingKeyAcks.values()) resolveAck(ok)
    pendingKeyAcks.clear()
  }

  const clearTimers = () => {
    if (restartTimer !== undefined) (timers.clearTimeout(restartTimer), (restartTimer = undefined))
    if (healthyTimer !== undefined) (timers.clearTimeout(healthyTimer), (healthyTimer = undefined))
  }

  const ensureInflight = (): Promise<ServerReadyInfo> => {
    if (!inflight) {
      inflight = new Promise<ServerReadyInfo>((res, rej) => {
        resolveInflight = res
        rejectInflight = rej
      })
      inflight.catch(() => {})
    }
    return inflight
  }

  const scheduleRestart = () => {
    if (stopping || restartTimer !== undefined) return
    if (consecutiveFailures > maxAutoRestarts) {
      const err = new Error(`agent server crashed ${consecutiveFailures} times consecutively`)
      const rej = rejectInflight
      inflight = undefined
      resolveInflight = undefined
      rejectInflight = undefined
      rej?.(err)
      return
    }
    ensureInflight()
    const delay = backoffOf(consecutiveFailures)
    restartTimer = timers.setTimeout(() => {
      restartTimer = undefined
      if (!stopping && !active) bootOne()
    }, delay)
  }

  const handleExit = (child: SupervisedChild, code: number, startupTimer: unknown) => {
    timers.clearTimeout(startupTimer)
    if (active !== child) return
    active = undefined
    readyInfo = undefined
    flushPendingKeyAcks(false)
    if (healthyTimer !== undefined) (timers.clearTimeout(healthyTimer), (healthyTimer = undefined))
    const waiters = exitWaiters
    exitWaiters = []
    for (const w of waiters) w()
    if (stopping) {
      const rej = rejectInflight
      inflight = undefined
      resolveInflight = undefined
      rejectInflight = undefined
      rej?.(new Error(`agent server stopped (${code})`))
      return
    }
    consecutiveFailures++
    scheduleRestart()
    deps.onCrash?.(code, consecutiveFailures)
  }

  const bootOne = () => {
    ensureInflight()
    const child = deps.spawn()
    active = child
    let timedOut = false
    const startupTimer = timers.setTimeout(() => {
      if (active !== child || readyInfo) return
      timedOut = true
      active = undefined
      flushPendingKeyAcks(false)
      try {
        child.kill()
      } catch {}
      consecutiveFailures++
      if (consecutiveFailures > maxAutoRestarts) {
        const rej = rejectInflight
        inflight = undefined
        resolveInflight = undefined
        rejectInflight = undefined
        rej?.(new Error(`agent server did not start in ${Math.round(startupTimeoutMs / 1000)}s`))
        deps.onCrash?.(-1, consecutiveFailures)
        return
      }
      scheduleRestart()
      deps.onCrash?.(-1, consecutiveFailures)
    }, startupTimeoutMs)

    child.on('message', (m: any) => {
      if (timedOut || active !== child) return
      if (m?.type === 'connection-keys-ack' && typeof m.seq === 'number') {
        const resolveAck = pendingKeyAcks.get(m.seq)
        if (resolveAck) {
          pendingKeyAcks.delete(m.seq)
          resolveAck(true)
        }
        return
      }
      if (deps.onMessage?.(m, (r) => active?.postMessage(r))) return
      if (m?.type === 'ready' && typeof m.url === 'string' && typeof m.token === 'string') {
        timers.clearTimeout(startupTimer)
        const info: ServerReadyInfo = { url: m.url, token: m.token }
        readyInfo = info
        totalReadyCount++
        child.postMessage({ type: 'connection-keys', keys: deps.loadKeys() })
        if (healthyTimer !== undefined) timers.clearTimeout(healthyTimer)
        healthyTimer = timers.setTimeout(() => {
          healthyTimer = undefined
          if (active === child) consecutiveFailures = 0
        }, healthyResetMs)
        const res = resolveInflight
        inflight = undefined
        resolveInflight = undefined
        rejectInflight = undefined
        res?.(info)
        if (totalReadyCount > 1) deps.onRestarted?.(info, totalReadyCount - 1)
      }
    })

    child.on('exit', (code: number) => {
      if (timedOut) return
      handleExit(child, code, startupTimer)
    })
  }

  const sendKeyUpdateWithAck = async (payload: Record<string, unknown>, ackTimeoutMs = keyAckTimeoutMs): Promise<boolean> => {
    if (stopping) return false
    if (!readyInfo && (active || restartTimer !== undefined)) {
      const ok = await ensureInflight().then(
        () => true,
        () => false,
      )
      if (!ok) return false
    }
    const child = active
    if (!child || stopping) return false
    const seq = nextKeySeq++
    return new Promise<boolean>((resolve) => {
      let settled = false
      const done = (ok: boolean) => {
        if (settled) return
        settled = true
        timers.clearTimeout(fallbackTimer)
        pendingKeyAcks.delete(seq)
        resolve(ok)
      }
      const fallbackTimer = timers.setTimeout(() => done(active === child && !stopping), ackTimeoutMs)
      pendingKeyAcks.set(seq, done)
      try {
        child.postMessage({ ...payload, seq })
      } catch {
        done(false)
      }
    })
  }

  return {
    start(): Promise<ServerReadyInfo> {
      if (stopping) return Promise.reject(new Error('agent server is stopping'))
      if (readyInfo) return Promise.resolve(readyInfo)
      if (!active && restartTimer === undefined) {
        consecutiveFailures = 0
        bootOne()
      }
      return ensureInflight()
    },
    info(): Promise<ServerReadyInfo> {
      if (readyInfo) return Promise.resolve(readyInfo)
      if (stopping) return Promise.reject(new Error('agent server is stopping'))
      if (!active && restartTimer === undefined) {
        consecutiveFailures = 0
        bootOne()
      }
      return ensureInflight()
    },
    postMessage(message: unknown): boolean {
      if (!active) return false
      active.postMessage(message)
      return true
    },
    syncKeys(keys: Record<string, string>, ackTimeoutMs?: number): Promise<boolean> {
      return sendKeyUpdateWithAck({ type: 'connection-keys', keys }, ackTimeoutMs)
    },
    syncKey(id: string, key: string | null, ackTimeoutMs?: number): Promise<boolean> {
      return sendKeyUpdateWithAck({ type: 'connection-key', id, key }, ackTimeoutMs)
    },
    isRunning: () => !!active && !!readyInfo,
    stop(): Promise<void> {
      if (stoppingPromise) return stoppingPromise
      stopping = true
      clearTimers()
      flushPendingKeyAcks(false)
      const child = active
      if (!child) {
        const rej = rejectInflight
        inflight = undefined
        resolveInflight = undefined
        rejectInflight = undefined
        rej?.(new Error('agent server stopped'))
        stoppingPromise = Promise.resolve()
        return stoppingPromise
      }
      stoppingPromise = new Promise<void>((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          timers.clearTimeout(killTimer)
          resolve()
        }
        exitWaiters = [...exitWaiters, finish]
        const killTimer = timers.setTimeout(() => {
          try {
            child.kill()
          } catch {}
          finish()
        }, stopTimeoutMs)
        let posted = false
        try {
          child.postMessage({ type: 'stop' })
          posted = true
        } catch {}
        if (platform !== 'win32') {
          if (typeof child.pid === 'number' && child.pid > 0) {
            if (!sendSignal(child.pid, 'SIGTERM')) {
              try {
                child.kill()
              } catch {}
            }
          } else {
            try {
              child.kill()
            } catch {}
          }
        } else if (!posted) {
          try {
            child.kill()
          } catch {}
        }
      })
      return stoppingPromise
    },
  }
}

export type ServerSupervisor = ReturnType<typeof createServerSupervisor>
