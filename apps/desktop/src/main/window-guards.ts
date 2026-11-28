import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, OpenDialogOptions, OpenDialogReturnValue, SaveDialogOptions, SaveDialogReturnValue, WebContents, WebFrameMain } from 'electron'
import { BG, titleBarOverlay, type ChromeKind } from './chrome'

export const MAX_FILE_SAVE_BYTES = 32 * 1024 * 1024

export const liveWindow = (win: BrowserWindow | undefined): BrowserWindow | undefined => (win && !win.isDestroyed() ? win : undefined)

/**
 * macOS Dock `activate`: persistent hidden overlay BrowserWindows (`quick-ask`, `computer-overlay`
 * banner & cursor halo) remain in `BrowserWindow.getAllWindows()`. Check the main window directly.
 */
export function handleActivate(win: BrowserWindow | undefined, createWindow: () => void, showWindow: () => void): void {
  if (!win || win.isDestroyed()) createWindow()
  else if (!win.isVisible() || win.isMinimized()) showWindow()
}

/**
 * Apply pre-paint opaque background color ONLY to the main window (never to `transparent: true`
 * overlay windows in `BrowserWindow.getAllWindows()`).
 */
export function applyMainTheme(win: BrowserWindow | undefined, dark: boolean, chrome: ChromeKind, platform: string): void {
  const w = liveWindow(win)
  if (!w) return
  w.setBackgroundColor(dark ? BG.dark : BG.light)
  if (chrome === 'windows' && platform === 'win32') w.setTitleBarOverlay(titleBarOverlay(dark))
}

/** Check whether an IPC event originated from a live BrowserWindow's top-level frame (and optional expected window). */
export function isTrustedMainFrame(
  e: { sender?: WebContents; senderFrame?: WebFrameMain | null } | null | undefined,
  fromWebContents: ((wc: WebContents) => BrowserWindow | null) | undefined,
  mainWin?: BrowserWindow,
): boolean {
  if (!e?.sender || !e.senderFrame || e.senderFrame !== e.sender.mainFrame) return false
  if (typeof fromWebContents !== 'function') return false
  const win = fromWebContents(e.sender)
  if (!win || win.isDestroyed()) return false
  const expectedMain = liveWindow(mainWin)
  return !expectedMain || win === expectedMain
}

/** Check whether an `ipcMain.on` event originated from a specific auxiliary window's top-level frame. */
export function isTrustedWindowFrame(
  e: Pick<IpcMainEvent, 'sender' | 'senderFrame'> | null | undefined,
  expectedWin: BrowserWindow | undefined,
): boolean {
  const w = liveWindow(expectedWin)
  return !!w && !!e?.sender && e.sender === w.webContents && !!e.senderFrame && e.senderFrame === e.sender.mainFrame
}

/** Only the main window's top-level frame may invoke privileged IPC handlers (`server:info`, `keys:*`). */
export function assertMainFrameSender(
  e: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  fromWebContents: (wc: WebContents) => BrowserWindow | null,
  mainWin?: BrowserWindow,
): BrowserWindow {
  if (!isTrustedMainFrame(e, fromWebContents, mainWin)) throw new Error('bad sender')
  return fromWebContents(e.sender)!
}

export function openDialogSafe(
  win: BrowserWindow | null | undefined,
  opts: OpenDialogOptions,
  showOpenDialog: {
    (window: BrowserWindow, options: OpenDialogOptions): Promise<OpenDialogReturnValue>
    (options: OpenDialogOptions): Promise<OpenDialogReturnValue>
  },
): Promise<OpenDialogReturnValue> {
  return win && !win.isDestroyed() ? showOpenDialog(win, opts) : showOpenDialog(opts)
}

export function saveDialogSafe(
  win: BrowserWindow | null | undefined,
  opts: SaveDialogOptions,
  showSaveDialog: {
    (window: BrowserWindow, options: SaveDialogOptions): Promise<SaveDialogReturnValue>
    (options: SaveDialogOptions): Promise<SaveDialogReturnValue>
  },
): Promise<SaveDialogReturnValue> {
  return win && !win.isDestroyed() ? showSaveDialog(win, opts) : showSaveDialog(opts)
}
