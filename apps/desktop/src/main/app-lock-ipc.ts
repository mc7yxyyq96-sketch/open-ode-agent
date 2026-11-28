// AL-a 应用锁: wires the AppLock state machine to IPC, the system idle clock and the computer's lock / sleep
// events. Scoped strictly to the main window (never clobbering auxiliary overlay windows); while locked the
// window title is held at the product name, DevTools / reload are blocked, and notifications carry no chat text.
import { join } from 'node:path'
import { BrowserWindow, ipcMain, powerMonitor, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { idlePollMs, idleShouldLock, lockedNotification, parseAppLockRequest, type AppLockState } from '../shared/app-lock'
import { AppLock } from './app-lock'
import { liveWindow } from './window-guards'

export type AppLockHost = {
  isLocked(): boolean
  lock(): boolean
  /** what a notification may say right now */
  notification(n: { title: string; body: string }): { title: string; body: string }
  /** keep this window's title neutral and block DevTools/reload while locked */
  guardWindow(win: BrowserWindow): void
  dispose(): void
}

export function shouldBlockLockedKey(input: { type?: string; key?: string; control?: boolean; meta?: boolean; alt?: boolean; shift?: boolean }): boolean {
  if (input.type && input.type !== 'keyDown') return false
  const key = (input.key ?? '').toLowerCase()
  if (key === 'f12' || key === 'f5') return true
  const cmdOrCtrl = Boolean(input.control || input.meta)
  if (!cmdOrCtrl) return false
  if (key === 'r') return true
  if ((input.shift || input.alt) && (key === 'i' || key === 'j' || key === 'c')) return true
  return false
}

export function setupAppLock(o: {
  userData: string
  product: string
  locale: () => 'en' | 'zh-CN'
  getWin?: () => BrowserWindow | undefined
  onLock?: () => void
  onUnlock?: () => void
}): AppLockHost {
  const lock = new AppLock({ file: join(o.userData, 'app-lock.json') })
  let guardedWin: BrowserWindow | undefined
  const targetWin = () => liveWindow(o.getWin ? o.getWin() : guardedWin)
  const own = (e: Pick<IpcMainInvokeEvent | IpcMainEvent, 'sender' | 'senderFrame'>) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const main = targetWin()
    if (!win || win.isDestroyed() || (main && win !== main) || e.senderFrame !== e.sender.mainFrame) throw new Error('bad sender')
  }
  ipcMain.on('applock:sync-state', (e) => {
    try {
      own(e)
      e.returnValue = lock.state()
    } catch {
      e.returnValue = null
    }
  })
  ipcMain.handle('applock:state', (e) => (own(e), lock.state()))
  ipcMain.handle('applock:do', (e, v: unknown) => {
    own(e)
    const req = parseAppLockRequest(v)
    if (!req) throw new Error('bad request')
    return lock.handle(req)
  })

  const titles = new WeakMap<BrowserWindow, string>()
  const broadcast = (s: AppLockState) => {
    const w = targetWin()
    if (!w) return
    if (s.locked) {
      if (!titles.has(w)) titles.set(w, w.getTitle())
      w.setTitle(o.product)
      if (!w.webContents.isDestroyed() && w.webContents.isDevToolsOpened()) w.webContents.closeDevTools()
    } else if (titles.has(w)) {
      w.setTitle(w.webContents.getTitle() || titles.get(w)!)
      titles.delete(w)
    }
    if (!w.webContents.isDestroyed()) w.webContents.send('applock:state', s)
  }

  let timer: ReturnType<typeof setInterval> | undefined
  const schedule = (s: AppLockState) => {
    if (timer) clearInterval(timer)
    timer = undefined
    const every = s.enabled && !s.locked ? idlePollMs(s.idleMinutes) : 0
    if (!every) return
    timer = setInterval(() => {
      if (idleShouldLock(lock.state(), powerMonitor.getSystemIdleTime())) lock.lock()
    }, every)
    timer.unref?.()
  }
  let wasLocked = lock.locked
  lock.onChange((s) => {
    broadcast(s)
    schedule(s)
    if (s.locked && !wasLocked) o.onLock?.()
    else if (!s.locked && wasLocked) o.onUnlock?.()
    wasLocked = s.locked
  })
  schedule(lock.state())

  const onSystem = () => {
    if (lock.state().lockOnSleep) lock.lock()
  }
  powerMonitor.on('lock-screen', onSystem)
  powerMonitor.on('suspend', onSystem)

  return {
    isLocked: () => lock.locked,
    lock: () => lock.lock(),
    notification: (n) => (lock.locked ? lockedNotification(o.locale(), o.product) : n),
    guardWindow: (win) => {
      guardedWin = win
      if (lock.locked) {
        if (!titles.has(win)) titles.set(win, win.getTitle())
        win.setTitle(o.product)
        if (!win.webContents.isDestroyed() && win.webContents.isDevToolsOpened()) win.webContents.closeDevTools()
      }
      win.on('page-title-updated', (e) => {
        if (lock.locked) e.preventDefault()
      })
      win.webContents.on('devtools-opened', () => {
        if (lock.locked && !win.webContents.isDestroyed()) win.webContents.closeDevTools()
      })
      win.webContents.on('before-input-event', (e, input) => {
        if (lock.locked && shouldBlockLockedKey(input)) e.preventDefault()
      })
    },
    dispose: () => {
      if (timer) clearInterval(timer)
      powerMonitor.off('lock-screen', onSystem)
      powerMonitor.off('suspend', onSystem)
      ipcMain.removeHandler('applock:state')
      ipcMain.removeHandler('applock:do')
      ipcMain.removeAllListeners('applock:sync-state')
    },
  }
}
