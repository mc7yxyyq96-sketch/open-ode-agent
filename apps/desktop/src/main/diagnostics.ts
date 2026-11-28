// BL-203b: local-only crash reports + feedback. Wires the DiagnosticsStore into Electron: errors in the main process,
// a window or the agent server are recorded only while the user's switch is on (off until they turn it on), and
// the renderer can read, clear, export (save dialog) or open the folder. No upload path exists.
import { app, BrowserWindow, crashReporter, dialog, ipcMain, shell } from 'electron'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PRODUCT_NAME } from '../shared/app-meta'
import { crashReportMarkdown, dumpFileName, nativeMode, onboardingAuto, type DiagState } from '../shared/diagnostics'
import { nt } from '../shared/native-text'
import { DiagnosticsStore } from './diagnostics-store'
import { appVersion } from './version'

// BL-203i: Electron's crash reporter writes a minidump for hard crashes (main, windows, GPU). Uploads are off and
// there is no submit URL. It only starts when the user's switch is on: at launch (covers everything) or when the
// switch is turned on later (covers the parts started from then on). It can't be stopped mid-session, so dumps that
// arrive after the switch is turned off are deleted (DiagnosticsStore.pruneNative) instead of kept.
let nativeStarted: 'startup' | 'later' | null = null
const diagDir = () => join(app.getPath('userData'), 'diagnostics')
function startNativeDumps(when: 'startup' | 'later') {
  if (nativeStarted) return
  try {
    const dir = join(diagDir(), 'native')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    app.setPath('crashDumps', dir)
    crashReporter.start({ submitURL: '', uploadToServer: false, globalExtra: { _productName: PRODUCT_NAME, _companyName: PRODUCT_NAME, _version: appVersion() } })
    nativeStarted = when
  } catch {
    /* no crash reporter on this platform/build: the text reports still work */
  }
}

/** Call before app.whenReady(): starts native crash dumps right away when the user already turned crash reports on. */
export function startNativeDumpsEarly() {
  try {
    const store = new DiagnosticsStore(diagDir(), { version: appVersion(), platform: `${process.platform}-${process.arch}` })
    if (store.enabled) startNativeDumps('startup')
  } catch {
    /* unreadable settings: stays off */
  }
}

export function setupDiagnostics(o: { quitting(): boolean }) {
  const home = app.getPath('home')
  const store = new DiagnosticsStore(diagDir(), { version: appVersion(), platform: `${process.platform}-${process.arch}`, home })
  const prune = () => {
    try {
      store.pruneNative()
    } catch {
      /* best effort */
    }
  }
  prune()
  const folder = store.dir.startsWith(home) ? '~' + store.dir.slice(home.length) : store.dir
  const auto = onboardingAuto(app.isPackaged, process.env.ODE_AGENT_ONBOARDING)
  const state = (): DiagState => ({ crashReports: store.enabled, ...(store.decidedAt ? { decidedAt: store.decidedAt } : {}), crashes: store.crashes(), feedback: store.feedbackCount(), recentFeedback: store.recentFeedback(), folder, onboardingAuto: auto, dumps: store.nativeDumps(), native: nativeMode(store.enabled, nativeStarted) })
  const push = () => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('diag:state', state())
  }
  const record = (r: Parameters<DiagnosticsStore['record']>[0]) => {
    try {
      if (store.record(r)) push()
    } catch {
      /* a full disk must not turn one crash into two */
    }
  }

  // main process: observe only (the monitor event doesn't change how Electron handles the error)
  process.on('uncaughtExceptionMonitor', (err, origin) => record({ source: 'main', kind: origin === 'unhandledRejection' ? 'unhandled rejection' : 'uncaught exception', message: err?.message ?? String(err), stack: err?.stack }))
  app.on('render-process-gone', (_e, _wc, d) => {
    if (d.reason !== 'clean-exit') setTimeout(() => (prune(), push()), 1500) // Crashpad finishes the dump a moment later
    if (d.reason !== 'clean-exit' && !o.quitting()) record({ source: 'renderer', kind: d.reason, message: `The window stopped (${d.reason}, exit code ${d.exitCode})` })
  })
  app.on('child-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || o.quitting()) return
    setTimeout(() => (prune(), push()), 1500)
    const source = d.type === 'GPU' ? 'gpu' : d.serviceName === 'agent-server' || d.name === 'agent-server' ? 'server' : 'other'
    record({ source, kind: d.reason, message: `${d.serviceName || d.name || d.type} stopped (${d.reason}, exit code ${d.exitCode})` })
  })

  const own = (e: Electron.IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || e.senderFrame !== e.sender.mainFrame) throw new Error('bad sender')
    return win
  }
  ipcMain.handle('diag:state', (e) => (own(e), state()))
  ipcMain.handle('diag:report', (e, r: unknown) => {
    own(e)
    const v = (r ?? {}) as { kind?: unknown; message?: unknown; stack?: unknown }
    record({ source: 'renderer', kind: v.kind, message: v.message, stack: v.stack })
    return true
  })
  ipcMain.handle('diag:set', (e, on: unknown) => {
    own(e)
    if (typeof on !== 'boolean') throw new Error('bad request')
    store.setEnabled(on)
    if (on) startNativeDumps('later')
    push()
    return state()
  })
  ipcMain.handle('diag:feedback', (e, f: unknown) => {
    own(e)
    const v = (f ?? {}) as { kind?: unknown; text?: unknown; includeCrashes?: unknown }
    const saved = store.saveFeedback({ kind: v.kind, text: v.text, includeCrashes: v.includeCrashes })
    push()
    return saved
  })
  ipcMain.handle('diag:clear', (e, what: unknown) => {
    own(e)
    store.clear(what === 'all' ? 'all' : 'crashes')
    push()
    return state()
  })
  ipcMain.handle('diag:open', async (e) => {
    own(e)
    mkdirSync(store.dir, { recursive: true, mode: 0o700 })
    return (await shell.openPath(store.dir)) === ''
  })
  ipcMain.handle('diag:export', async (e) => {
    const win = own(e)
    const r = await dialog.showSaveDialog(win, { title: nt('Save crash reports'), defaultPath: join(app.getPath('downloads'), 'ode-agent-crash-reports.md'), filters: [{ name: 'Markdown', extensions: ['md'] }] })
    if (r.canceled || !r.filePath) return null
    writeFileSync(r.filePath, crashReportMarkdown(store.crashes(), { version: appVersion(), platform: `${process.platform}-${process.arch}` }), 'utf8')
    return r.filePath
  })
  ipcMain.handle('diag:dump-save', async (e, id: unknown) => {
    const win = own(e)
    const file = store.dumpPath(id)
    const d = store.nativeDumps().find((x) => x.id === id)
    if (!file || !d) throw new Error('unknown dump')
    const r = await dialog.showSaveDialog(win, { title: nt('Save crash dump'), defaultPath: join(app.getPath('downloads'), dumpFileName(d)), filters: [{ name: 'Minidump', extensions: ['dmp'] }] })
    if (r.canceled || !r.filePath) return null
    copyFileSync(file, r.filePath)
    return r.filePath
  })
  ipcMain.handle('diag:dump-delete', (e, id: unknown) => {
    own(e)
    store.deleteDumps(id === 'all' ? 'all' : id)
    push()
    return state()
  })
  return { store }
}
