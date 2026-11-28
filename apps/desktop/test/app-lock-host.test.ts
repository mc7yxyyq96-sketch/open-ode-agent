// AL-a 应用锁: the lock host in a DOM — #root and body portals go inert while locked (also ones added later),
// come back on unlock, and the shortcut locks. The bridge is a fake; no Electron.
// @vitest-environment jsdom
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppLockState } from '../src/shared/app-lock'
import { AppLockHost, LOCK_ROOT_ID } from '../src/renderer/src/ui/AppLock'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base: AppLockState = { enabled: true, locked: false, idleMinutes: 10, lockOnSleep: true, waitUntil: 0, fails: 0 }

function setup(initial: AppLockState) {
  document.body.innerHTML = '<div id="root"><button id="inside">chat</button></div>'
  let push: (s: AppLockState) => void = () => {}
  const bridge = {
    state: vi.fn(async () => initial),
    onState: vi.fn((cb: (s: AppLockState) => void) => ((push = cb), () => {})),
    do: vi.fn(async (r: { op: string }) => ({ ok: true as const, state: { ...initial, locked: r.op === 'lock' } })),
  }
  ;(window as unknown as { agent: unknown }).agent = { platform: 'linux', appLock: bridge }
  const host = document.createElement('div')
  host.id = LOCK_ROOT_ID
  document.body.appendChild(host)
  const r = createRoot(host)
  return { bridge, host, r, push: (s: AppLockState) => act(() => push(s)) }
}
const flush = () => act(async () => {})

describe('AL-a lock host', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    delete (window as unknown as { agent?: unknown }).agent
  })
  it('locked: root and later portals inert + marked; unlocked: all back', async () => {
    const { r, push, host } = setup({ ...base, locked: true })
    await act(async () => r.render(createElement(AppLockHost)))
    await flush()
    const root = document.getElementById('root')!
    expect(document.documentElement.hasAttribute('data-app-locked')).toBe(true)
    expect(root.inert).toBe(true)
    expect(host.inert).toBeFalsy()
    expect(host.querySelector('[data-testid="app-lock-screen"]')).not.toBeNull()
    const portal = document.createElement('div')
    await act(async () => void document.body.appendChild(portal))
    await flush()
    expect(portal.inert).toBe(true)
    push({ ...base, locked: false })
    await flush()
    expect(document.documentElement.hasAttribute('data-app-locked')).toBe(false)
    expect(root.inert).toBe(false)
    expect(portal.inert).toBe(false)
    expect(host.querySelector('[data-testid="app-lock-screen"]')).toBeNull()
    r.unmount()
  })
  it('Ctrl+Alt+L locks when a password is set; nothing happens without one', async () => {
    const on = setup(base)
    await act(async () => on.r.render(createElement(AppLockHost)))
    await flush()
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', ctrlKey: true, altKey: true })))
    await flush()
    expect(on.bridge.do).toHaveBeenCalledWith({ op: 'lock' })
    expect(document.getElementById('root')!.inert).toBe(true)
    on.r.unmount()
    const off = setup({ ...base, enabled: false })
    await act(async () => off.r.render(createElement(AppLockHost)))
    await flush()
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', ctrlKey: true, altKey: true })))
    expect(off.bridge.do).not.toHaveBeenCalled()
    off.r.unmount()
  })
})
