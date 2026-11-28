import fs from 'node:fs'
import path from 'node:path'
import type { BackgroundHelpers, HelperSnapshot } from './helpers'

/**
 * BL-136: background helpers survive a restart as a record. Each chat's helper list is saved to
 * `~/.ode/helpers/<session id>.json` (written whole, through a temp file) so that after Ode Agent is closed or
 * ends unexpectedly the chat still shows its helpers, their reports, and why the unfinished ones stopped; reports the
 * model never got still reach it. Helpers do not run again after a restart.
 */

export const DEFAULT_HELPER_SAVE_DELAY_MS = 800

export function helperStoreDir(home: string): string {
  return path.join(home, '.ode', 'helpers')
}

/** the file for one chat (undefined for an id that is not a plain session id) */
export function helperStorePath(home: string, sessionId: string): string | undefined {
  if (!/^[\w-]{1,128}$/.test(sessionId)) return undefined
  return path.join(helperStoreDir(home), `${sessionId}.json`)
}

export function loadHelperSnapshot(home: string, sessionId: string): HelperSnapshot | undefined {
  const file = helperStorePath(home, sessionId)
  if (!file) return undefined
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as HelperSnapshot
    if (!raw || raw.version !== 1 || !Array.isArray(raw.helpers)) return undefined
    return raw
  } catch {
    return undefined
  }
}

/** write a chat's helpers (an empty list removes the file) */
export function saveHelperSnapshot(home: string, sessionId: string, snap: HelperSnapshot): void {
  const file = helperStorePath(home, sessionId)
  if (!file) return
  if (!snap.helpers.length) return removeHelperSnapshot(home, sessionId)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(snap) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function removeHelperSnapshot(home: string, sessionId: string): void {
  const file = helperStorePath(home, sessionId)
  if (!file) return
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* already gone */
  }
}

export interface HelperPersistence {
  /** save now if anything changed since the last save */
  flush(): void
  /** stop saving (pending changes are dropped; call flush() first to keep them) */
  dispose(): void
}

/**
 * Save `helpers` for `sessionId()` whenever they change: starts, ends and reports given to the model right away,
 * tool-by-tool updates at most every `delayMs`. `sessionId` is read at save time (the CLI can switch chats).
 */
export function persistHelpers(helpers: BackgroundHelpers, o: { home: string; sessionId: () => string | undefined; delayMs?: number; onError?: (e: unknown) => void }): HelperPersistence {
  const delay = Math.max(0, o.delayMs ?? DEFAULT_HELPER_SAVE_DELAY_MS)
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = false
  let disposed = false
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (!pending || disposed) return
    pending = false
    const id = o.sessionId()
    if (!id) return
    try {
      saveHelperSnapshot(o.home, id, helpers.snapshot())
    } catch (e) {
      o.onError?.(e)
    }
  }
  const offSave = helpers.onSave(() => {
    if (disposed) return
    pending = true
    if (!timer) {
      timer = setTimeout(save, delay)
      ;(timer as { unref?: () => void }).unref?.()
    }
  })
  // starts and ends are written at once (a crash right after should not lose them)
  const offChange = helpers.onChange((c) => {
    if (c.kind !== 'update') save()
  })
  return {
    flush: save,
    dispose() {
      disposed = true
      if (timer) clearTimeout(timer)
      timer = undefined
      offSave()
      offChange()
    },
  }
}
