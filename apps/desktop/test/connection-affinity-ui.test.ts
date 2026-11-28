// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentClient } from '@ode/client'
import type { ConnectionSummary, RelayCheckResponse } from '@ode/server'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ConnectionDetail } from '../src/renderer/src/ui/ConnectionDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

async function flush(ticks = 4) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
  }
}

const makeConn = (overrides: Record<string, unknown> = {}): ConnectionSummary =>
  ({
    id: 'conn-aff-1',
    name: 'Relay Pool',
    preset: 'custom',
    protocol: 'openai-chat',
    baseURL: 'https://relay.example.com/v1',
    enabled: true,
    usable: true,
    selfHosted: false,
    deployReason: 'cloud-host',
    key: 'stored',
    createdAt: '2026-11-19T00:00:00Z',
    updatedAt: '2026-11-19T00:00:00Z',
    models: [{ id: 'gpt-4o-mini', enabled: true }],
    ...overrides,
  }) as ConnectionSummary

describe('BL-291 ConnectionDetail session affinity toggle & Relay Doctor UI', () => {
  it('defaults to ON, explains sub-agent cache reuse + 400 fallback, and persists toggle changes', async () => {
    const patches: unknown[] = []
    const notices: Array<string | undefined> = []
    const client = {
      updateConnection: vi.fn(async (_id: string, patch: unknown) => {
        patches.push(patch)
        return { connection: makeConn() }
      }),
    } as unknown as AgentClient

    await act(async () => {
      root!.render(
        createElement(ConnectionDetail, {
          client,
          conn: makeConn(),
          onChanged: async (msg) => {
            notices.push(msg)
          },
          onRemoved: () => {},
          onError: () => {},
        }),
      )
    })
    await flush()

    const sw = host.querySelector<HTMLButtonElement>('.conn-affinity-switch')!
    expect(sw).toBeTruthy()
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(host.textContent).toContain('Session affinity (sticky cache)')
    expect(host.textContent).toContain('sub-agents on the same upstream cache pool')
    expect(host.textContent).toContain('automatically strips unsupported body fields on 400')

    // Turn OFF
    await act(async () => {
      sw.click()
    })
    await flush()

    expect(patches).toEqual([{ sessionAffinity: false }])
    expect(notices).toEqual(['Session affinity turned off'])
    expect(sw.getAttribute('aria-checked')).toBe('false')

    // Turn back ON
    await act(async () => {
      sw.click()
    })
    await flush()

    expect(patches).toEqual([{ sessionAffinity: false }, { sessionAffinity: true }])
    expect(notices).toEqual(['Session affinity turned off', 'Session affinity turned on'])
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('keeps the switch visually in sync if updateConnection fails', async () => {
    const errors: string[] = []
    const client = {
      updateConnection: vi.fn(async () => {
        throw new Error('disk full')
      }),
    } as unknown as AgentClient

    await act(async () => {
      root!.render(
        createElement(ConnectionDetail, {
          client,
          conn: makeConn({ sessionAffinity: true }),
          onChanged: async () => {},
          onRemoved: () => {},
          onError: (msg) => errors.push(msg),
        }),
      )
    })
    await flush()

    const sw = host.querySelector<HTMLButtonElement>('.conn-affinity-switch')!
    expect(sw.getAttribute('aria-checked')).toBe('true')

    await act(async () => {
      sw.click()
    })
    await flush()

    expect(errors).toEqual(['disk full'])
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('renders localized Chinese copy and translates Relay Doctor session-affinity findings', async () => {
    _resetLocale({ langs: ['zh-CN'] })

    const checkRes: RelayCheckResponse = {
      ok: true,
      host: 'relay.example.com',
      relay: { kind: 'new-api', name: 'Demo Relay', version: 'v1.0' },
      working: { baseURL: 'https://relay.example.com/v1', protocol: 'openai-chat', models: ['gpt-4o-mini'], latencyMs: 42, authed: true },
      attempts: [],
      findings: [
        { code: 'models-ok', level: 'ok', params: { n: 1, ms: 42 }, text: '1 models listed in 42 ms.' },
        {
          code: 'session-affinity',
          level: 'info',
          params: { fields: 'conversationAffinity' },
          text: 'Session affinity active (sticky headers + automatic fallback stripped conversationAffinity after 400).',
        },
        { code: 'all-good', level: 'ok', text: 'Everything checks out.' },
      ],
      affinity: {
        enabled: true,
        mode: 'headers+openai-relay',
        headers: ['x-session-affinity', 'x-conversation-id'],
        bodyFields: ['prompt_cache_key'],
        refusedFields: ['conversationAffinity'],
        subagentShare: true,
        autoFallback: true,
      },
      checkedAt: '2026-11-19T00:00:00Z',
    }

    const client = {
      checkConnection: vi.fn(async () => checkRes),
      updateConnection: vi.fn(async () => ({ connection: makeConn() })),
    } as unknown as AgentClient

    await act(async () => {
      root!.render(
        createElement(ConnectionDetail, {
          client,
          conn: makeConn({ sessionAffinity: true }),
          onChanged: async () => {},
          onRemoved: () => {},
          onError: () => {},
        }),
      )
    })
    await flush()

    expect(host.textContent).toContain('会话亲和（提高缓存命中）')
    expect(host.textContent).toContain('子智能体路由到同一上游缓存池')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('.conn-check-btn')!.click()
    })
    await flush()

    const affLine = host.querySelector('[data-code="session-affinity"]')
    expect(affLine).toBeTruthy()
    expect(affLine!.textContent).toContain('会话亲和已生效（粘性请求头 + 遇到 400 后已自动剥离 conversationAffinity）。')
  })
})
