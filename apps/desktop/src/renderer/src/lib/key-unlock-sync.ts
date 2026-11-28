import type { AgentClient } from '@ode/client'
import type { ConfigResponse } from '@ode/server'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { newChatPick, type SavedPick } from './effort-memory'
import { providerUsable } from './model-picker'
import { loadSecretHints } from './notify'

export interface KeysBridgeLike {
  unlock?: () => Promise<{ unlocked: boolean; count: number }>
  onChanged?: (cb: () => void) => () => void
}

/**
 * Reconcile the composer's model pick after OS Keychain unlock refreshes `/api/config`:
 * - When a chat session is open (`hasDetail === true`), keep its `pick` untouched — updating `config.providers`
 *   with `available: true` clears `不可用` on the session's model without clobbering its model or thinking effort.
 * - On the home screen (`!hasDetail`), if `pick` was empty, `mock`, or still unusable from pre-unlock boot,
 *   select the saved or default connected model.
 */
export function reconcilePickAfterKeyUnlock(o: {
  pick: SavedPick | undefined
  hasDetail: boolean
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
  cfg: ConfigResponse
}): SavedPick | undefined {
  if (o.hasDetail) return undefined
  const curProv = o.pick ? o.cfg.providers.find((p) => p.id === o.pick!.provider) : undefined
  if (o.pick && o.pick.provider !== 'mock' && curProv && providerUsable(curProv) && curProv.models.includes(o.pick.model)) {
    return undefined
  }
  return newChatPick(o.storage, o.cfg.providers, o.cfg.defaultProvider)
}

export interface KeyUnlockControllerDeps {
  getClient: () => AgentClient | undefined
  getKeys: () => KeysBridgeLike | undefined
  getHasDetail: () => boolean
  getPick: () => SavedPick | undefined
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  onConfig: (cfg: ConfigResponse) => void
  onPick: (pick: SavedPick) => void
  onSecretHints?: (c: AgentClient) => void | Promise<void>
}

export interface KeyUnlockController {
  refreshConfig: (explicitClient?: AgentClient) => Promise<void>
  ensureUnlocked: (explicitClient?: AgentClient) => Promise<void>
  subscribe: () => () => void
}

export function createKeyUnlockController(deps: KeyUnlockControllerDeps): KeyUnlockController {
  let inflightRefresh: Promise<void> | null = null
  let dirty = false
  let pendingBeforeClient = false
  let inflightUnlock: Promise<void> | null = null

  const refreshConfig = (explicitClient?: AgentClient): Promise<void> => {
    const startClient = explicitClient ?? deps.getClient()
    if (!startClient) {
      pendingBeforeClient = true
      return Promise.resolve()
    }
    pendingBeforeClient = false
    if (inflightRefresh) {
      dirty = true
      return inflightRefresh
    }
    const run = (async () => {
      try {
        do {
          dirty = false
          const c = explicitClient ?? deps.getClient() ?? startClient
          void Promise.resolve()
            .then(() => (deps.onSecretHints ? deps.onSecretHints(c) : typeof c.secretHints === 'function' ? loadSecretHints(c) : undefined))
            .catch(() => {})
          const cfg = await c.config().catch(() => undefined)
          if (!cfg) continue
          deps.onConfig(cfg)
          const nextPick = reconcilePickAfterKeyUnlock({
            pick: deps.getPick(),
            hasDetail: deps.getHasDetail(),
            storage: deps.storage,
            cfg,
          })
          if (nextPick) deps.onPick(nextPick)
        } while (dirty)
      } finally {
        inflightRefresh = null
      }
    })()
    inflightRefresh = run
    return run
  }

  const ensureUnlocked = (explicitClient?: AgentClient): Promise<void> => {
    const flushedEarly = pendingBeforeClient && (explicitClient ?? deps.getClient()) ? refreshConfig(explicitClient) : Promise.resolve()
    if (inflightUnlock) return inflightUnlock
    const run = (async () => {
      try {
        await flushedEarly
        const keys = deps.getKeys()
        if (!keys?.unlock) return
        const res = await keys.unlock().catch(() => undefined)
        if (res?.unlocked && res.count > 0) await refreshConfig(explicitClient)
      } finally {
        inflightUnlock = null
      }
    })()
    inflightUnlock = run
    return run
  }

  const subscribe = (): (() => void) => {
    const off = deps.getKeys()?.onChanged?.(() => {
      void refreshConfig()
    })
    return () => off?.()
  }

  return { refreshConfig, ensureUnlocked, subscribe }
}

export function useKeyUnlockConfigSync(o: {
  client: AgentClient | undefined
  hasDetail: boolean
  pick: SavedPick | undefined
  setConfig: (cfg: ConfigResponse) => void
  setPick: (pick: SavedPick) => void
}): { refreshKeysConfig: (c?: AgentClient) => void; ensureModelsUnlocked: (c?: AgentClient) => void } {
  const live = useRef(o)
  live.current = o

  const ctl = useMemo(
    () =>
      createKeyUnlockController({
        getClient: () => live.current.client,
        getKeys: () => (typeof window !== 'undefined' ? window.agent?.keys : undefined),
        getHasDetail: () => live.current.hasDetail,
        getPick: () => live.current.pick,
        storage: typeof localStorage !== 'undefined' ? localStorage : undefined,
        onConfig: (cfg) => live.current.setConfig(cfg),
        onPick: (p) => live.current.setPick(p),
      }),
    [],
  )

  useEffect(() => ctl.subscribe(), [ctl])
  useEffect(() => {
    if (o.client) void ctl.ensureUnlocked(o.client)
  }, [ctl, o.client])

  const refreshKeysConfig = useCallback((c?: AgentClient) => void ctl.refreshConfig(c), [ctl])
  const ensureModelsUnlocked = useCallback((c?: AgentClient) => void ctl.ensureUnlocked(c), [ctl])
  return { refreshKeysConfig, ensureModelsUnlocked }
}
