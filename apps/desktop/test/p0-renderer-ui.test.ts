// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { createElement, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentClient, } from '@ode/client'
import type { ConnectionSummary, RewindPreview, SandboxResponse } from '@ode/server'
import { RENDERER_CHUNKS } from '../electron.vite.config'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ConnectionDetail } from '../src/renderer/src/ui/ConnectionDetail'
import { SandboxPage } from '../src/renderer/src/ui/Sandbox'
import { RewindDialog } from '../src/renderer/src/ui/Rewind'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const desktopRoot = path.resolve(import.meta.dirname, '..')
const rendererSrc = path.join(desktopRoot, 'src/renderer/src')

let host: HTMLDivElement
let root: Root | undefined

beforeEach(() => {
  _resetLocale({ pref: 'en' })
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = undefined
  }
  host?.remove()
  vi.restoreAllMocks()
  delete (window as any).agent
})

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
  }
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (!(el instanceof HTMLSelectElement)) el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('Fix 1: HooksView.tsx casing collision removal', () => {
  it('renames Hooks.tsx to HooksView.tsx and updates all imports + chunk split', () => {
    const uiEntries = fs.readdirSync(path.join(rendererSrc, 'ui'))
    expect(uiEntries).toContain('hooks.ts')
    expect(uiEntries).toContain('HooksView.tsx')
    expect(uiEntries).not.toContain('Hooks.tsx')

    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name)
        return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : []
      })

    for (const f of walk(rendererSrc)) {
      const text = fs.readFileSync(f, 'utf8')
      expect(text, f).not.toMatch(/from ['"](?:\.\/|\.\.\/ui\/|\.\/ui\/)Hooks['"]/)
    }

    const group = (id: string) => [...RENDERER_CHUNKS].sort((p, q) => q.priority - p.priority).find((g) => g.test.test(id))?.name
    expect(group('/r/apps/desktop/src/renderer/src/ui/HooksView.tsx')).toBe('panels')
  })
})


describe('Fix 3: ConnectionDetail prop sync & dirty endpoint flush', () => {
  const baseConn = (overrides: Partial<ConnectionSummary> = {}): ConnectionSummary => ({
    id: 'conn-1',
    name: 'My Relay',
    preset: 'custom',
    protocol: 'openai-chat',
    baseURL: 'https://relay.example.com',
    enabled: true,
    builtin: false,
    selfHosted: false,
    deployReason: 'cloud-host',
    key: 'stored',
    models: [{ id: 'gpt-4o', enabled: true }],
    ...overrides,
  })

  it('syncs name, baseURL, and protocol when conn props change externally without leaving stale dirty state', async () => {
    const client = {
      localModels: vi.fn().mockResolvedValue({ saved: {}, effective: { fastVision: false, fastCompaction: false, leanTools: false, contextWindow: 32768 }, maxPixels: 0, defaultMaxPixels: 0, contextChoices: [32768] }),
      connectionServerInfo: vi.fn().mockResolvedValue({ kind: 'unknown', refused: [], ignored: false }),
    } as unknown as AgentClient

    await act(async () =>
      root!.render(
        createElement(ConnectionDetail, {
          client,
          conn: baseConn(),
          onChanged: async () => {},
          onRemoved: () => {},
          onError: () => {},
        }),
      ),
    )
    await flush()

    const inputs = () => host.querySelectorAll<HTMLInputElement>('.conn-form input.field')
    const protoSelect = () => host.querySelector<HTMLSelectElement>('.conn-form select.field')!
    expect(inputs()[0]!.value).toBe('My Relay')
    expect(inputs()[1]!.value).toBe('https://relay.example.com')
    expect(protoSelect().value).toBe('openai-chat')

    await act(async () =>
      root!.render(
        createElement(ConnectionDetail, {
          client,
          conn: baseConn({ name: 'My Relay v2', baseURL: 'https://relay.example.com/v1', protocol: 'anthropic' }),
          onChanged: async () => {},
          onRemoved: () => {},
          onError: () => {},
        }),
      ),
    )
    await flush()

    expect(inputs()[0]!.value).toBe('My Relay v2')
    expect(inputs()[1]!.value).toBe('https://relay.example.com/v1')
    expect(protoSelect().value).toBe('anthropic')
    expect(host.querySelector('.conn-save')).toBeNull()
  })

  it('persists dirty endpoint edits first before Health check, Test, Refresh, or Save key', async () => {
    for (const action of ['check', 'test', 'refresh', 'saveKey'] as const) {
      const order: string[] = []
      let current = baseConn()
      ;(window as any).agent = {
        keys: {
          set: vi.fn(async () => {
            order.push('keys.set')
          }),
          clear: vi.fn(),
        },
      }
      const client = {
        updateConnection: vi.fn(async (_id: string, patch: Partial<ConnectionSummary>) => {
          order.push(`update:${patch.baseURL}:${patch.name}:${patch.protocol}`)
          current = { ...current, ...patch }
          return { connection: current }
        }),
        checkConnection: vi.fn(async () => {
          order.push(`check:${current.baseURL}`)
          return { ok: true, relay: { kind: 'unknown' }, findings: [] }
        }),
        testConnection: vi.fn(async () => {
          order.push(`test:${current.baseURL}`)
          return { ok: true, latencyMs: 12, models: ['gpt-4o'] }
        }),
        refreshConnectionModels: vi.fn(async () => {
          order.push(`refresh:${current.baseURL}`)
          return { ok: true, latencyMs: 15, models: ['gpt-4o'], added: [] }
        }),
        probeConnectionKey: vi.fn(async () => ({ ok: false })),
      } as unknown as AgentClient

      const renderConn = () => {
        root!.render(
          createElement(ConnectionDetail, {
            client,
            conn: current,
            vault: { available: true, strength: 'keychain' },
            onChanged: async () => {
              renderConn()
            },
            onRemoved: () => {},
            onError: () => {},
          }),
        )
      }
      await act(async () => {
        renderConn()
      })
      await flush(2)

      const formInputs = host.querySelectorAll<HTMLInputElement>('.conn-form input.field')
      const select = host.querySelector<HTMLSelectElement>('.conn-form select.field')!
      await act(async () => {
        setInputValue(formInputs[0]!, 'Updated Relay')
        setInputValue(formInputs[1]!, 'https://new.example.com/v1')
        setInputValue(select, 'anthropic')
      })

      if (action === 'check') {
        await act(async () => host.querySelector<HTMLButtonElement>('.conn-check-btn')!.click())
        await flush(4)
        expect(order).toEqual(['update:https://new.example.com/v1:Updated Relay:anthropic', 'check:https://new.example.com/v1'])
      } else if (action === 'test') {
        await act(async () => host.querySelector<HTMLButtonElement>('.conn-test-btn')!.click())
        await flush(4)
        expect(order).toEqual(['update:https://new.example.com/v1:Updated Relay:anthropic', 'test:https://new.example.com/v1'])
      } else if (action === 'refresh') {
        await act(async () => host.querySelector<HTMLButtonElement>('.conn-refresh')!.click())
        await flush(4)
        expect(order).toEqual(['update:https://new.example.com/v1:Updated Relay:anthropic', 'refresh:https://new.example.com/v1'])
      } else {
        const keyInput = host.querySelector<HTMLInputElement>('.conn-key-input')!
        await act(async () => setInputValue(keyInput, 'sk-ant-valid-test-key-1234567890'))
        await act(async () => host.querySelector<HTMLButtonElement>('.conn-key-save')!.click())
        await act(async () => {
          await new Promise((r) => setTimeout(r, 160))
        })
        await flush(4)
        expect(order[0]).toBe('update:https://new.example.com/v1:Updated Relay:anthropic')
        expect(order[1]).toBe('keys.set')
        expect(order[2]).toBe('refresh:https://new.example.com/v1')
      }
    }
  })
})



describe('Fix 4c: Sandbox.tsx network switch checked/title consistency', () => {
  const makeSandbox = (overrides: Partial<SandboxResponse>): SandboxResponse => ({
    policy: { mode: 'workspace-write', network: false, writableRoots: ['/w'] },
    source: 'settings',
    default: { mode: 'workspace-write' },
    user: { mode: 'workspace-write', network: true },
    support: { available: true, backend: 'bubblewrap', path: '/usr/bin/bwrap' },
    settingsFile: '/home/u/.ode/settings.json',
    ...overrides,
  })

  it('aligns network switch checked and title with policy.network instead of mismatched user.network', async () => {
    const clientTightened = {
      sandbox: vi.fn().mockResolvedValue(makeSandbox({
        policy: { mode: 'workspace-write', network: false, writableRoots: ['/w'] },
        user: { mode: 'workspace-write', network: true },
      })),
    } as unknown as AgentClient

    await act(async () => root!.render(createElement(SandboxPage, { client: clientTightened, cwd: '/w', onClose: () => {} })))
    await flush()

    const sw1 = host.querySelector<HTMLInputElement>('.sbx-net input[role="switch"]')!
    const label1 = host.querySelector<HTMLLabelElement>('.sbx-net label.xa-switch')!
    expect(host.querySelector('.sbx-net-text')!.textContent).toContain('Commands are offline.')
    expect(sw1.checked).toBe(false)
    expect(label1.title).toBe('Turn network on')

    const clientPolicyNetOn = {
      sandbox: vi.fn().mockResolvedValue(makeSandbox({
        policy: { mode: 'workspace-write', network: true, writableRoots: ['/w'] },
        user: {},
      })),
    } as unknown as AgentClient

    await act(async () => root!.render(createElement(SandboxPage, { client: clientPolicyNetOn, cwd: '/w', onClose: () => {} })))
    await flush()

    const sw2 = host.querySelector<HTMLInputElement>('.sbx-net input[role="switch"]')!
    const label2 = host.querySelector<HTMLLabelElement>('.sbx-net label.xa-switch')!
    expect(host.querySelector('.sbx-net-text')!.textContent).toContain('Commands can reach the internet')
    expect(sw2.checked).toBe(true)
    expect(label2.title).toBe('Turn network off')
  })
})

describe('Fix 4d: Rewind.tsx keydown listener deps & shortcut guards', () => {
  const preview: RewindPreview = {
    prompt: 'refactor parser',
    files: [{ path: '/p/src/a.ts', action: 'restore', changedOutside: true }],
    messagesRemoved: 2,
    irreversible: [],
  }

  it('guards 1/2/3 shortcuts against modifier keys and editable targets, and uses a dependency array', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const client = {
      rewindPreview: vi.fn().mockResolvedValue(preview),
      rewind: vi.fn(),
    } as unknown as AgentClient

    const stableClose = () => {}
    const stableDone = () => {}

    await act(async () =>
      root!.render(createElement(RewindDialog, { client, sessionId: 's1', index: 1, cwd: '/p', onClose: stableClose, onDone: stableDone })),
    )
    await flush()

    const checkedMode = () => host.querySelector('.rw-modes button[aria-checked="true"]')?.getAttribute('data-mode')
    expect(checkedMode()).toBe('both')

    // Modifier keys must NOT switch modes
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', metaKey: true, bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', ctrlKey: true, bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', altKey: true, bubbles: true }))
    })
    expect(checkedMode()).toBe('both')

    // Editable targets (<input>, <textarea>, contentEditable) must NOT switch modes
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    editable.setAttribute('contenteditable', 'true')
    host.append(input, textarea, editable)

    for (const target of [input, textarea, editable]) {
      await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))
      })
      expect(checkedMode()).toBe('both')
    }

    // Unmodified '2' and '3' outside editable targets switch modes
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))
    })
    expect(checkedMode()).toBe('conversation')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }))
    })
    expect(checkedMode()).toBe('code')

    // Toggling overwrite checkbox only changes deps when state changes, and re-rendering with identical props must NOT re-add keydown listener
    const beforeCount = addSpy.mock.calls.filter((c) => c[0] === 'keydown').length
    await act(async () =>
      root!.render(createElement(RewindDialog, { client, sessionId: 's1', index: 1, cwd: '/p', onClose: stableClose, onDone: stableDone })),
    )
    const afterCount = addSpy.mock.calls.filter((c) => c[0] === 'keydown').length
    expect(afterCount).toBe(beforeCount)
  })
})
