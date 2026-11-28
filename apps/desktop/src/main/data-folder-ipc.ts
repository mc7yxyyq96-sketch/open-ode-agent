// BL-203h: About → Data folder. Read-only state plus "open the folder" for the current and the old folder.
// The renderer only picks which of the two; it never passes a path.
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { existsSync } from 'node:fs'
import { tilde, type DataFolderState } from '../shared/data-folder'
import { dataFolder } from './data-folder-boot'

export function dataFolderState(home: string): DataFolderState {
  const r = dataFolder
  const dir = app.getPath('userData')
  const old = r.from && r.from !== dir && existsSync(r.from) ? r.from : undefined
  return {
    status: r.status,
    folder: tilde(dir, home),
    ...(old ? { oldFolder: tilde(old, home) } : {}),
    ...(r.movedAt ? { movedAt: r.movedAt } : {}),
    ...(r.files !== undefined ? { files: r.files } : {}),
    ...(r.bytes !== undefined ? { bytes: r.bytes } : {}),
    ...(r.error ? { error: r.error } : {}),
  }
}

export function setupDataFolder() {
  const home = app.getPath('home')
  const own = (e: Electron.IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || e.senderFrame !== e.sender.mainFrame) throw new Error('bad sender')
  }
  ipcMain.handle('datafolder:state', (e): DataFolderState => (own(e), dataFolderState(home)))
  ipcMain.handle('datafolder:open', async (e, which: unknown) => {
    own(e)
    if (which !== 'current' && which !== 'old') throw new Error('bad request')
    const dir = which === 'current' ? app.getPath('userData') : dataFolder.from
    return !!dir && existsSync(dir) && (await shell.openPath(dir)) === ''
  })
}
