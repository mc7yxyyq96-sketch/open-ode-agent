import { EventEmitter } from 'node:events'
import type { BrowserWindow, Rectangle } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { createFoldWindow } from '../src/main/fold-window'
import { bindWindowState, type WindowStateFs } from '../src/main/window-state'

const original = { x: -1340, y: 36, width: 1100, height: 680 }
const area = { x: -1440, y: 20, width: 1440, height: 860 }

class FakeWindow extends EventEmitter {
  bounds = { ...original }
  minimum = [910, 570]
  pinned = false
  maximized = false
  hidden = false
  minimized = false
  fullscreen = false
  destroyed = false
  webContents = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false })
  getNormalBounds = () => ({ ...this.bounds })
  getBounds = () => this.maximized ? area : this.bounds
  getMinimumSize = () => this.minimum
  isAlwaysOnTop = () => this.pinned
  isMaximized = () => this.maximized
  isFullScreen = () => this.fullscreen
  isMinimized = () => this.minimized
  isDestroyed = () => this.destroyed
  isVisible = () => !this.hidden
  setMinimumSize(w: number, h: number) { this.minimum = [w, h] }
  setAlwaysOnTop(pinned: boolean) { this.pinned = pinned }
  setBounds(bounds: Rectangle) {
    this.bounds = bounds
    this.emit('resize')
    this.emit('move')
  }
  maximize() {
    this.maximized = true
    this.emit('maximize')
  }
  unmaximize() {
    this.maximized = false
    this.emit('unmaximize')
  }
}

function setup() {
  const win = new FakeWindow()
  const main = win as unknown as BrowserWindow
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame }
  const blocked = vi.fn(() => false)
  const fold = createFoldWindow(main, () => area, blocked)
  const request = (value: unknown) => fold.setCompact(event, value)
  return { win, event, request, fold, blocked }
}

describe('native fold on the existing main window', () => {
  it('uses the current display, allows dragging, and restores exact bounds and minimums', async () => {
    const { win, request, fold } = setup()
    expect(await request(true)).toBe(true)
    expect(win.bounds).toEqual({ x: -438, y: 452, width: 420, height: 410 })
    expect(win.minimum).toEqual([420, 410])
    expect(win.pinned).toBe(true)
    win.setBounds({ ...win.bounds, x: -800 })
    expect(await request(true)).toBe(true)
    expect(win.bounds.x).toBe(-800)
    expect(await request(false)).toBe(false)
    expect(win.bounds).toEqual(original)
    expect(win.minimum).toEqual([910, 570])
    expect(win.pinned).toBe(false)
    expect(fold.normalState()).toBeUndefined()
    expect(win.webContents.send.mock.calls).toEqual([['fold:changed', true], ['fold:changed', false]])
  })

  it('does not accept subframes, other windows, stale windows or malformed requests', async () => {
    const { win, event, request, fold } = setup()
    expect(await fold.setCompact({ ...event, senderFrame: null }, true)).toBe(false)
    expect(await fold.setCompact({ ...event, senderFrame: setup().event.senderFrame }, true)).toBe(false)
    expect(await fold.setCompact(setup().event, true)).toBe(false)
    expect(await request('true')).toBe(false)
    win.destroyed = true
    expect(await request(true)).toBe(false)
    expect(win.bounds).toEqual(original)
    expect(win.webContents.send).not.toHaveBeenCalled()
  })

  it('rejects locked, hidden, minimized or fullscreen entry and exits on lock', async () => {
    const { win, request, blocked, fold } = setup()
    for (const key of ['hidden', 'minimized', 'fullscreen'] as const) {
      win[key] = true
      expect(await request(true)).toBe(false)
      win[key] = false
    }
    expect(await request(true)).toBe(true)
    blocked.mockReturnValue(true)
    fold.restore()
    expect(await request(true)).toBe(false)
    expect(win.bounds).toEqual(original)
    expect(win.pinned).toBe(false)
  })

  it('preserves maximized and pinned state on restore, drag and close', async () => {
    const { win, request, fold } = setup()
    const saved: unknown[] = []
    const fs: WindowStateFs = {
      readFileSync: () => '',
      writeFileSync: (_, data) => saved.push(JSON.parse(data)),
      mkdirSync: vi.fn(),
      renameSync: vi.fn(),
    }
    const initial = { ...original, maximized: true }
    bindWindowState(win, 'test.json', initial, { normalState: fold.normalState, fs })
    win.pinned = true
    expect(await request(true)).toBe(true)
    expect(win.maximized).toBe(false)
    win.setBounds({ ...win.bounds, x: -500 })
    win.emit('close')
    expect(saved).toEqual([initial])
    expect(await request(false)).toBe(false)
    expect(win.bounds).toEqual(original)
    expect(win.maximized).toBe(true)
    expect(win.pinned).toBe(true)
    win.emit('close')
    expect(saved).toEqual([initial, initial])
  })

  it('defers re-maximizing a minimized window when an automatic lock fires', async () => {
    const { win, request, fold } = setup()
    win.maximize()
    await request(true)
    win.minimized = true
    fold.restore()
    expect(win.maximized).toBe(false)
    expect(win.pinned).toBe(false)
    expect(fold.normalState()).toEqual({ ...original, maximized: true })
    win.minimized = false
    win.emit('restore')
    expect(win.bounds).toEqual(original)
    expect(win.maximized).toBe(true)
    expect(fold.normalState()).toBeUndefined()
  })

  it('does not fold again when a lock interrupts async unmaximize', async () => {
    const { win, request, fold, blocked } = setup()
    win.maximize()
    win.unmaximize = vi.fn()
    const pending = request(true)
    blocked.mockReturnValue(true)
    fold.restore()
    win.emit('unmaximize')
    expect(await pending).toBe(false)
    expect(win.bounds).toEqual(original)
    expect(win.pinned).toBe(false)
    expect(win.maximized).toBe(true)
  })

  it('exits on native maximize, reload, crash or fullscreen and keeps normal bounds', async () => {
    const { win, request, fold } = setup()
    await request(true)
    win.maximize()
    expect(win.bounds).toEqual(original)
    expect(win.maximized).toBe(true)
    await request(true)
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(win.pinned).toBe(true)
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(win.bounds).toEqual(original)
    await request(true)
    win.webContents.emit('render-process-gone')
    expect(win.pinned).toBe(false)
    await request(true)
    win.fullscreen = true
    win.emit('enter-full-screen')
    expect(win.pinned).toBe(false)
    expect(fold.normalState()).toEqual({ ...original, maximized: true })
    win.fullscreen = false
    win.emit('leave-full-screen')
    expect(win.bounds).toEqual(original)
    expect(win.maximized).toBe(true)
  })

  it('rolls back a rejected platform operation', async () => {
    const { win, request } = setup()
    win.setAlwaysOnTop = () => { throw new Error('not supported') }
    expect(await request(true)).toBe(false)
    expect(win.bounds).toEqual(original)
    expect(win.minimum).toEqual([910, 570])
    expect(win.webContents.send).not.toHaveBeenCalled()
  })
})
