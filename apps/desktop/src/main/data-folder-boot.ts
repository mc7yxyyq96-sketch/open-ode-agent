// BL-203h: imported first by src/main/index.ts so userData points at "Ode Agent" before any module, the single-instance
// lock or Chromium opens it. The app name stays "@ode/desktop" on purpose: on Linux/mac the keychain entry behind
// saved connection keys (safeStorage) is named after it, so changing it would make stored keys unreadable.
import { app } from 'electron'
import { logsDirFor } from '../shared/data-folder'
import { moveDataFolder, type MoveResult } from './data-folder'
import { appVersion } from './version'

function boot(): MoveResult {
  // test/screenshot runs that pass their own folder keep it
  if (app.commandLine.hasSwitch('user-data-dir')) return { dir: app.getPath('userData'), status: 'override' }
  let r: MoveResult
  try {
    r = moveDataFolder({ appData: app.getPath('appData'), packaged: app.isPackaged, version: appVersion() })
  } catch (e) {
    return { dir: app.getPath('userData'), status: 'failed', error: String((e as Error)?.message ?? e).slice(0, 160) }
  }
  app.setPath('userData', r.dir)
  try {
    app.setAppLogsPath(logsDirFor(process.platform, app.getPath('home'), r.dir))
  } catch {}
  if (r.status === 'migrated') console.log(`[data-folder] copied ${r.files} files from ${r.from} to ${r.dir}`)
  if (r.status === 'failed') console.warn(`[data-folder] copy failed (${r.error}); still using ${r.dir}`)
  return r
}

export const dataFolder: MoveResult = boot()
