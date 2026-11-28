import { registerSecret } from '@ode/core/redact'
import type { KeyVault } from './key-vault'

export interface UnlockableWindow {
  isDestroyed(): boolean
  webContents: {
    isDestroyed(): boolean
    send(channel: string, ...args: unknown[]): void
  }
}

export interface KeyUnlockDeps {
  vault(): KeyVault
  syncKeys(keys: Record<string, string>): Promise<boolean>
  syncKey(id: string, key: string | null): Promise<boolean>
  windows(): readonly UnlockableWindow[]
  isQuitting?(): boolean
  awaitSidecars?(): Promise<unknown> | undefined
}

/**
 * Coordinates OS Keychain (`safeStorage`) reads, causal `agent-server` key delivery,
 * and `keys:changed` renderer broadcasts:
 * - Never touches `vault.all()` synchronously during boot before the server's start-up settles.
 * - Never permanently caches `{}` when stored key IDs exist on disk (e.g. cancelled Keychain prompt),
 *   allowing subsequent `unlock()` calls to retry cleanly without restarting the app.
 * - Awaits `agent-server` key acknowledgement BEFORE broadcasting `keys:changed` or resolving IPC calls,
 *   guaranteeing a renderer `GET /api/config` immediately sees `available: true`.
 */
export function createKeyUnlockController(deps: KeyUnlockDeps) {
  let unlocked = false
  let serverSynced = false
  let cachedKeys: Record<string, string> | undefined
  let inflightUnlock: Promise<{ unlocked: boolean; count: number }> | undefined

  const broadcastChanged = () => {
    for (const win of deps.windows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('keys:changed')
      }
    }
  }

  const readKeys = (): Record<string, string> => {
    if (!unlocked) return {}
    if (cachedKeys !== undefined) return { ...cachedKeys }
    const storedIds = deps.vault().ids()
    if (storedIds.length === 0) {
      cachedKeys = {}
      return {}
    }
    const decrypted = deps.vault().all()
    if (Object.keys(decrypted).length > 0) {
      for (const val of Object.values(decrypted)) registerSecret(val)
      cachedKeys = { ...decrypted }
      return { ...cachedKeys }
    }
    // Stored ciphertexts exist on disk, but none decrypted (e.g. user cancelled OS Keychain prompt):
    // do not poison `cachedKeys` with `{}` so a subsequent `unlock()` retry can re-attempt decryption.
    unlocked = false
    cachedKeys = undefined
    return {}
  }

  const unlock = (): Promise<{ unlocked: boolean; count: number }> => {
    if (deps.isQuitting?.()) return Promise.resolve({ unlocked: false, count: 0 })
    if (unlocked && serverSynced && cachedKeys !== undefined) {
      return Promise.resolve({ unlocked: true, count: Object.keys(cachedKeys).length })
    }
    if (inflightUnlock) return inflightUnlock
    inflightUnlock = (async () => {
      try {
        await deps.awaitSidecars?.()
      } catch {}
      if (deps.isQuitting?.()) return { unlocked: false, count: 0 }
      if (unlocked && serverSynced && cachedKeys !== undefined) {
        return { unlocked: true, count: Object.keys(cachedKeys).length }
      }
      const storedIds = deps.vault().ids()
      if (storedIds.length === 0) {
        unlocked = true
        serverSynced = true
        cachedKeys = {}
        return { unlocked: true, count: 0 }
      }
      unlocked = true
      const keys = readKeys()
      const count = Object.keys(keys).length
      if (count === 0) {
        return { unlocked: false, count: 0 }
      }
      const synced = await deps.syncKeys(keys)
      serverSynced = synced
      broadcastChanged()
      return { unlocked: synced, count: synced ? count : 0 }
    })().finally(() => {
      inflightUnlock = undefined
    })
    return inflightUnlock
  }

  const updateCacheForSingleKey = (id: string, trimmed: string) => {
    if (unlocked && cachedKeys !== undefined) {
      cachedKeys = { ...cachedKeys, [id]: trimmed }
    } else if (deps.vault().ids().length === 1) {
      unlocked = true
      serverSynced = true
      cachedKeys = { [id]: trimmed }
    } else {
      cachedKeys = undefined
    }
  }

  return {
    readKeys,
    unlock,
    broadcastChanged,
    markUnlockedForSync() {
      unlocked = true
    },
    async set(id: string, key: string): Promise<boolean> {
      deps.vault().set(id, key)
      const trimmed = key.trim()
      registerSecret(trimmed)
      updateCacheForSingleKey(id, trimmed)
      await deps.syncKey(id, trimmed)
      broadcastChanged()
      return true
    },
    async clear(id: string): Promise<boolean> {
      deps.vault().clear(id)
      if (cachedKeys !== undefined) {
        const next = { ...cachedKeys }
        delete next[id]
        cachedKeys = next
      }
      await deps.syncKey(id, null)
      broadcastChanged()
      return true
    },
  }
}

export type KeyUnlockController = ReturnType<typeof createKeyUnlockController>
