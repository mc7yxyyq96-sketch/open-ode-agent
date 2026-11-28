// t180u: the API key is checked while typed (debounced), saved when good, and never logged
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { KEY_CHECK_DEBOUNCE_MS, keyCheckLine, keyCheckOf, useKeyAutoCheck, type KeyCheck } from '../src/renderer/src/lib/key-autocheck'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.useRealTimers())

describe('key check states', () => {
  it('maps probe answers to ok / invalid / network', () => {
    expect(keyCheckOf({ ok: true, models: ['a', 'b'], image: ['i'], video: [] })).toEqual({ phase: 'ok', chat: 2 })
    expect(keyCheckOf({ ok: false, kind: 'auth', models: [], image: [], video: [] })).toEqual({ phase: 'invalid' })
    expect(keyCheckOf({ ok: false, kind: 'timeout', models: [], image: [], video: [] })).toEqual({ phase: 'network' })
    expect(keyCheckLine({ phase: 'ok', chat: 3 })).toMatchObject({ text: 'Key accepted · {n} models', vars: { n: 3 }, tone: 'ok' })
    expect(keyCheckLine({ phase: 'network' })?.tone).toBe('warn')
    expect(keyCheckLine({ phase: 'idle' })).toBeNull()
  })
})

describe('useKeyAutoCheck', () => {
  function mount(probe: (k: string) => Promise<any>, onGood = vi.fn()) {
    let state: KeyCheck = { phase: 'idle' }
    const host = document.createElement('div')
    const root = createRoot(host)
    const C = ({ k }: { k: string }) => ((state = useKeyAutoCheck(k, probe, onGood, { enabled: true, valid: (x) => x.length >= 8 })), null)
    const render = (k: string) => act(() => root.render(createElement(C, { k })))
    return { render, get: () => state, onGood }
  }
  it('waits ~800 ms after the last keystroke, probes once, then saves a good key', async () => {
    vi.useFakeTimers()
    const probe = vi.fn(async () => ({ ok: true, models: ['m1'], image: [], video: [] }))
    const m = mount(probe)
    m.render('sk-abcd')
    m.render('sk-abcdefgh')
    await act(async () => void vi.advanceTimersByTime(KEY_CHECK_DEBOUNCE_MS - 100))
    expect(probe).not.toHaveBeenCalled()
    m.render('sk-abcdefghij')
    await act(async () => void (await vi.advanceTimersByTimeAsync(KEY_CHECK_DEBOUNCE_MS + 10)))
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledWith('sk-abcdefghij')
    expect(m.get()).toEqual({ phase: 'ok', chat: 1 })
    expect(m.onGood).toHaveBeenCalledWith('sk-abcdefghij')
  })
  it('a rejected key is not saved; a network error keeps quiet about the list', async () => {
    vi.useFakeTimers()
    const bad = mount(async () => ({ ok: false, kind: 'auth', models: [], image: [], video: [] }))
    bad.render('sk-wrongwrong')
    await act(async () => void (await vi.advanceTimersByTimeAsync(KEY_CHECK_DEBOUNCE_MS + 10)))
    expect(bad.get().phase).toBe('invalid')
    expect(bad.onGood).not.toHaveBeenCalled()
    const net = mount(async () => Promise.reject(new Error('fetch failed')))
    net.render('sk-goodgoodgood')
    await act(async () => void (await vi.advanceTimersByTimeAsync(KEY_CHECK_DEBOUNCE_MS + 10)))
    expect(net.get().phase).toBe('network')
    expect(net.onGood).not.toHaveBeenCalled()
  })
  it('drops the answer of a check overtaken by typing, and skips too-short keys', async () => {
    vi.useFakeTimers()
    let release!: (v: any) => void
    const probe = vi.fn(() => new Promise((r) => (release = r)))
    const m = mount(probe as any)
    m.render('sk-first-key')
    await act(async () => void (await vi.advanceTimersByTimeAsync(KEY_CHECK_DEBOUNCE_MS + 10)))
    expect(m.get().phase).toBe('checking')
    m.render('short')
    await act(async () => void release({ ok: true, models: ['x'], image: [], video: [] }))
    expect(m.get().phase).toBe('idle')
    expect(m.onGood).not.toHaveBeenCalled()
  })
  it('never logs the key', async () => {
    vi.useFakeTimers()
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k))
    const m = mount(async () => Promise.reject(new Error('boom')))
    m.render('sk-secret-123456')
    await act(async () => void (await vi.advanceTimersByTimeAsync(KEY_CHECK_DEBOUNCE_MS + 10)))
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain('sk-secret-123456')
  })
})
