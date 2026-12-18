import type { BrowserWindow, IpcMainInvokeEvent, Rectangle } from 'electron'
import { isTrustedWindowFrame } from './window-guards'

const WIDTH = 420
const HEIGHT = 410
const INSET = 18

type NormalWindow = {
  bounds: Rectangle
  minimum: number[]
  pinned: boolean
  maximized: boolean
}

// Some window managers send unmaximize asynchronously. Avoid resizing the
// maximized window (or waiting forever if the compositor refuses the request).
function unmaximize(win: BrowserWindow): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      win.removeListener('unmaximize', done)
      resolve()
    }
    const timer = setTimeout(done, 800)
    win.once('unmaximize', done)
    try {
      win.unmaximize()
      if (!win.isMaximized()) done()
    } catch (err) {
      reject(err)
      done()
    }
  })
}

/** Reuse the trusted main window. Its chrome, session and renderer stay intact. */
export function createFoldWindow(win: BrowserWindow, workArea: (bounds: Rectangle) => Rectangle, blocked: () => boolean) {
  let normal: NormalWindow | undefined
  let compact = false
  const notify = (value: boolean) => {
    if (value === compact) return
    compact = value
    // Reload/crash can remove the target frame before the notification arrives.
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('fold:changed', value)
    } catch {}
  }

  // Hold the snapshot through *all* native resize/move callbacks, including
  // async fullscreen transitions, so window-state never records a small window.
  const restore = (maximize = false) => {
    if (!normal || win.isDestroyed()) return
    const previous = normal
    notify(false)
    try {
      if (win.isAlwaysOnTop() !== previous.pinned) win.setAlwaysOnTop(previous.pinned)
    } catch {} // A compositor refusing to pin/unpin must not prevent resizing.
    try {
      win.setMinimumSize(previous.minimum[0], previous.minimum[1])
      // Do not surface a minimized window during an automatic lock.
      if (win.isFullScreen() || win.isMinimized()) return
      if (win.isMaximized()) win.unmaximize()
      win.setBounds(previous.bounds)
      if (maximize || previous.maximized) win.maximize()
      normal = undefined
    } catch {
      // Keep the original bounds for persistence and a later retry.
    }
  }

  const setCompact = async (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, value: unknown) => {
    if (!isTrustedWindowFrame(event, win) || typeof value !== 'boolean') return false
    if (!value || blocked()) {
      restore()
      return false
    }
    if (normal || win.isFullScreen() || win.isMinimized() || !win.isVisible()) return compact
    try {
      const area = workArea(win.getBounds())
      if (area.width < WIDTH || area.height < HEIGHT) return false
      const previous = {
        bounds: win.getNormalBounds(),
        minimum: win.getMinimumSize(),
        pinned: win.isAlwaysOnTop(),
        maximized: win.isMaximized(),
      }
      normal = previous
      if (previous.maximized) await unmaximize(win)
      if (normal !== previous || win.isDestroyed()) return compact
      if (blocked() || win.isMaximized() || win.isFullScreen() || win.isMinimized() || !win.isVisible()) {
        restore()
        return false
      }
      win.setMinimumSize(WIDTH, HEIGHT)
      win.setBounds({
        x: area.x + Math.max(0, area.width - WIDTH - INSET),
        y: area.y + Math.max(0, area.height - HEIGHT - INSET),
        width: WIDTH,
        height: HEIGHT,
      })
      if (!previous.pinned) win.setAlwaysOnTop(true)
      notify(true)
    } catch {
      restore()
    }
    return compact
  }

  win.on('maximize', () => {
    if (compact) restore(true)
  })
  win.on('restore', () => {
    if (!compact) restore()
  })
  win.on('enter-full-screen', () => restore())
  win.on('leave-full-screen', () => restore())
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) restore()
  })
  win.webContents.on('render-process-gone', () => restore())
  return {
    setCompact,
    restore,
    normalState: () => normal && { ...normal.bounds, ...(normal.maximized ? { maximized: true } : {}) },
  }
}
