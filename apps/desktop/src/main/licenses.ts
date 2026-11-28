// BL-203e: About → Open-source licenses. Installed builds read resources/third-party-licenses.json (electron-builder
// extraResources); dev runs read apps/desktop/build/third-party/ when `pnpm --filter @ode/desktop notices` made it.
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseNotices, type LicensesState } from '../shared/licenses'

// dev: app.getAppPath() is apps/desktop (pnpm start) or apps/desktop/out/main (electron out/main/index.js)
const dir = () => {
  if (app.isPackaged) return process.resourcesPath
  const base = app.getAppPath()
  const cands = [join(base, 'build', 'third-party'), join(base, '..', '..', 'build', 'third-party')]
  return cands.find((d) => existsSync(join(d, 'third-party-licenses.json'))) ?? cands[0]!
}

export function setupLicenses() {
  const home = app.getPath('home')
  const own = (e: Electron.IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || e.senderFrame !== e.sender.mainFrame) throw new Error('bad sender')
  }
  ipcMain.handle('licenses:state', (e): LicensesState => {
    own(e)
    const d = dir()
    const json = join(d, 'third-party-licenses.json')
    const txt = join(d, 'THIRD_PARTY_NOTICES.txt')
    if (!existsSync(json)) return { available: false, reason: app.isPackaged ? 'missing' : 'dev' }
    const data = parseNotices(readFileSync(json, 'utf8'))
    if (!data) return { available: false, reason: app.isPackaged ? 'missing' : 'dev' }
    const file = txt.startsWith(home) ? '~' + txt.slice(home.length) : txt
    return { available: true, file, ...data }
  })
  ipcMain.handle('licenses:open', async (e) => {
    own(e)
    const txt = join(dir(), 'THIRD_PARTY_NOTICES.txt')
    return existsSync(txt) && (await shell.openPath(txt)) === ''
  })
}
