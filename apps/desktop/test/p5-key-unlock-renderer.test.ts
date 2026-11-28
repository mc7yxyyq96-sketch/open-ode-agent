// P5 (#121 / #122): renderer OS Keychain unlock sync — clears `不可用` and populates `选择模型` on keys:changed & picker open
// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { ConfigResponse, ProviderInfo } from '@ode/server'
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import type { SavedPick } from '../src/renderer/src/lib/effort-memory'
import {
  createKeyUnlockController,
  reconcilePickAfterKeyUnlock,
  useKeyUnlockConfigSync,
} from '../src/renderer/src/lib/key-unlock-sync'
import { levelsFor } from '../src/renderer/src/lib/thinking'
import { Composer } from '../src/renderer/src/ui/Composer'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

function mountRoot(): { host: HTMLDivElement; root: Root } {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, root }
}

function makeProviders(unlocked: boolean): ProviderInfo[] {
  return [
    {
      id: 'conn:c_5ab5c0',
      label: 'Open Ode Agent 订阅',
      available: unlocked,
      keySource: unlocked ? 'stored' : 'missing',
      models: ['qwen3.8-flash-next'],
      defaultModel: 'qwen3.8-flash-next',
      thinking: ['off', 'low', 'medium', 'high', 'xhigh'],
      modelThinking: { 'qwen3.8-flash-next': ['off', 'low', 'medium', 'high', 'xhigh'] },
      modelInfo: { 'qwen3.8-flash-next': { name: 'Qwen3.8 Flash', thinkingDefault: 'low' } },
    } as unknown as ProviderInfo,
    {
      id: 'conn:c_1111111111',
      label: 'Anthropic',
      available: unlocked,
      keySource: unlocked ? 'stored' : 'missing',
      models: ['claude-sonnet-4-6'],
      defaultModel: 'claude-sonnet-4-6',
    } as unknown as ProviderInfo,
    {
      id: 'conn:c_2222222222',
      label: 'OpenAI',
      available: unlocked,
      keySource: unlocked ? 'stored' : 'missing',
      models: ['gpt-5.4'],
      defaultModel: 'gpt-5.4',
    } as unknown as ProviderInfo,
  ]
}

function makeConfig(unlocked: boolean): ConfigResponse {
  return {
    version: '0.3.7-rc.1',
    home: '/Users/alice',
    modes: ['default', 'plan'],
    defaultProvider: 'conn:c_5ab5c0',
    providers: makeProviders(unlocked),
  } as unknown as ConfigResponse
}

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount()
  })
  delete (window as unknown as { agent?: unknown }).agent
  vi.restoreAllMocks()
  localStorage.clear()
  setLangPref('en')
  document.body.innerHTML = ''
})

describe('P5 Keychain unlock -> renderer config & ModelPicker sync (#121 / #122)', () => {
  it('clears `不可用` on Qwen3.8 Flash and populates `选择模型` immediately when keys.onChanged fires', async () => {
    setLangPref('zh-CN')
    let vaultUnlocked = false
    const listeners = new Set<() => void>()

    ;(window as unknown as { agent: unknown }).agent = {
      platform: 'darwin',
      keys: {
        status: async () => ({ available: true, strength: 'keychain' as const, stored: ['c_5ab5c0', 'c_1111111111', 'c_2222222222'] }),
        set: async () => true,
        clear: async () => true,
        unlock: vi.fn(async () => ({ unlocked: vaultUnlocked, count: vaultUnlocked ? 3 : 0 })),
        onChanged: (cb: () => void) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
      },
    }

    const fakeClient = {
      config: vi.fn(async () => makeConfig(vaultUnlocked)),
      connections: vi.fn(async () => ({ connections: [] })),
      secretHints: vi.fn(async () => ({ hints: [] })),
    } as unknown as AgentClient

    function Harness() {
      const [cfg, setCfg] = useState<ConfigResponse>(() => makeConfig(false))
      const [pick, setPick] = useState<SavedPick>({
        provider: 'conn:c_5ab5c0',
        model: 'qwen3.8-flash-next',
        thinking: 'xhigh',
      })
      const { ensureModelsUnlocked } = useKeyUnlockConfigSync({
        client: fakeClient,
        hasDetail: true,
        space: 'coding',
        pick,
        setConfig: setCfg,
        setPick,
      })
      const modelValue = `${pick.provider}|${pick.model}`
      const thinkLevels = levelsFor(cfg.providers as never, pick.provider, pick.model)
      return createElement(Composer, {
        draft: '',
        setDraft: () => {},
        onSend: () => {},
        onStop: () => {},
        busy: false,
        disabled: false,
        modes: ['default', 'plan'],
        setMode: () => {},
        model: modelValue,
        providers: cfg.providers,
        setModel: (v) => {
          const [p, m] = v.split('|')
          setPick({ provider: p!, model: m!, thinking: pick.thinking })
        },
        onEnsureModels: () => ensureModelsUnlocked(),
        thinking: pick.thinking,
        thinkingLevels: thinkLevels,
        setThinking: (t) => setPick({ ...pick, thinking: t }),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUSD: 0, turns: 0 },
        onOpenFolder: () => {},
        onSkills: () => {},
      })
    }

    const { host, root } = mountRoot()
    await act(async () => {
      root.render(createElement(Harness))
    })

    // 1. Pre-unlock state matches user screenshot: `Qwen3.8 Flash 不可用 超高`
    const chip = host.querySelector<HTMLButtonElement>('[data-testid="model-chip"]')!
    expect(chip.textContent).toContain('Qwen3.8 Flash')
    expect(chip.textContent).toContain('不可用')
    expect(chip.textContent).toContain('超高')
    expect(host.querySelector('[data-testid="model-unavailable"]')).not.toBeNull()

    // Open `选择模型` -> shows empty state before Keychain approval
    await act(async () => {
      chip.click()
    })
    const pop = host.querySelector('[data-testid="model-picker"]')!
    expect(pop.textContent).toContain('还没有可用的模型')

    // 2. User approves macOS Keychain prompt -> main broadcasts `keys:changed` after server ack
    vaultUnlocked = true
    await act(async () => {
      for (const fn of listeners) fn()
    })

    // 3. `不可用` vanishes, effort `超高` stays intact, and `选择模型` lists all connected models live
    expect(host.querySelector('[data-testid="model-unavailable"]')).toBeNull()
    expect(chip.textContent).toContain('Qwen3.8 Flash')
    expect(chip.textContent).not.toContain('不可用')
    expect(chip.textContent).toContain('超高')
    expect(pop.textContent).not.toContain('还没有可用的模型')
    expect(pop.textContent).toContain('Qwen3.8 Flash')
    expect(pop.textContent).toContain('claude-sonnet-4-6')
    expect(pop.textContent).toContain('gpt-5.4')
  })

  it('recovers from a previously cancelled Keychain prompt when opening ModelPicker (`onOpenChange` -> `keys.unlock`)', async () => {
    setLangPref('zh-CN')
    let unlockAttempt = 0
    let vaultUnlocked = false
    const unlockSpy = vi.fn(async () => {
      unlockAttempt++
      // Boot attempt #1 was cancelled by user; click attempt #2 succeeds!
      if (unlockAttempt >= 2) vaultUnlocked = true
      return { unlocked: vaultUnlocked, count: vaultUnlocked ? 3 : 0 }
    })

    ;(window as unknown as { agent: unknown }).agent = {
      platform: 'darwin',
      keys: {
        status: async () => ({ available: true, strength: 'keychain' as const, stored: ['c_5ab5c0'] }),
        set: async () => true,
        clear: async () => true,
        unlock: unlockSpy,
        onChanged: () => () => {},
      },
    }

    const fakeClient = {
      config: vi.fn(async () => makeConfig(vaultUnlocked)),
      connections: vi.fn(async () => ({ connections: [] })),
      secretHints: vi.fn(async () => ({ hints: [] })),
    } as unknown as AgentClient

    function Harness() {
      const [cfg, setCfg] = useState<ConfigResponse>(() => makeConfig(false))
      const [pick, setPick] = useState<SavedPick>({
        provider: 'conn:c_5ab5c0',
        model: 'qwen3.8-flash-next',
        thinking: 'xhigh',
      })
      const { ensureModelsUnlocked } = useKeyUnlockConfigSync({
        client: fakeClient,
        hasDetail: true,
        space: 'coding',
        pick,
        setConfig: setCfg,
        setPick,
      })
      return createElement(Composer, {
        draft: '',
        setDraft: () => {},
        onSend: () => {},
        onStop: () => {},
        busy: false,
        disabled: false,
        modes: ['default'],
        setMode: () => {},
        model: `${pick.provider}|${pick.model}`,
        providers: cfg.providers,
        setModel: () => {},
        onEnsureModels: () => ensureModelsUnlocked(),
        thinking: pick.thinking,
        thinkingLevels: levelsFor(cfg.providers as never, pick.provider, pick.model),
        setThinking: () => {},
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUSD: 0, turns: 0 },
        onOpenFolder: () => {},
        onSkills: () => {},
      })
    }

    const { host, root } = mountRoot()
    await act(async () => {
      root.render(createElement(Harness))
    })

    expect(unlockSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="model-unavailable"]')).not.toBeNull()

    // Clicking model pill while unavailable triggers `onEnsureModels` -> `keys.unlock()` #2 -> refreshes config!
    const chip = host.querySelector<HTMLButtonElement>('[data-testid="model-chip"]')!
    await act(async () => {
      chip.click()
    })

    expect(unlockSpy).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-testid="model-unavailable"]')).toBeNull()
    expect(host.querySelector('[data-testid="model-picker"]')?.textContent).toContain('Qwen3.8 Flash')
  })

  it('handles early keys.onChanged before client attaches and reconciles Home pick without clobbering open sessions', async () => {
    let client: AgentClient | undefined
    let listener: (() => void) | undefined
    const configs: ConfigResponse[] = []
    const picks: SavedPick[] = []

    const ctl = createKeyUnlockController({
      getClient: () => client,
      getKeys: () => ({
        unlock: async () => ({ unlocked: false, count: 0 }),
        onChanged: (cb) => {
          listener = cb
          return () => {
            listener = undefined
          }
        },
      }),
      getHasDetail: () => false,
      getSpace: () => 'coding',
      getPick: () => ({ provider: 'mock', model: 'scripted' }),
      storage: localStorage,
      onConfig: (c) => configs.push(c),
      onPick: (p) => picks.push(p),
      onSecretHints: () => {},
      onSyncMausBot: () => {},
    })

    const off = ctl.subscribe()
    // Fire keys:changed BEFORE `client` exists (boot race window)
    listener?.()
    expect(configs).toHaveLength(0)

    // Now attach client and call ensureUnlocked(client) -> flushes pending refresh!
    client = {
      config: vi.fn(async () => makeConfig(true)),
    } as unknown as AgentClient
    await ctl.ensureUnlocked(client)

    expect(configs).toHaveLength(1)
    expect(picks).toEqual([{ provider: 'conn:c_5ab5c0', model: 'qwen3.8-flash-next' }])

    // Open session (`hasDetail: true`) never overwrites session's pick
    expect(
      reconcilePickAfterKeyUnlock({
        pick: { provider: 'conn:c_5ab5c0', model: 'qwen3.8-flash-next', thinking: 'xhigh' },
        hasDetail: true,
        space: 'coding',
        storage: localStorage,
        cfg: makeConfig(true),
      }),
    ).toBeUndefined()

    off()
  })
})
