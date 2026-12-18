// must stay the first import: points userData at "Ode Agent" before anything opens it
import './data-folder-boot'
import { hydrateGuiProcessEnv } from './shell-env'
import { createServerSupervisor, type ServerSupervisor } from './server-supervisor'
import { createFoldWindow } from './fold-window'
import { bindWindowState, loadWindowState, WINDOW_STATE_FILE } from './window-state'
import { serverEnvFor } from './mock-gate'
import { chmod, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { setupQuickAsk } from './quick-ask'
import { setupEditor } from './editor'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, safeStorage, screen, session, shell, utilityProcess } from 'electron'
import { createKeyVault, type KeyVault } from './key-vault'
import { createKeyUnlockController } from './key-unlock'
import { APP_USER_MODEL_ID, PRODUCT_NAME } from '../shared/app-meta'
import { badgeValue, notifyTag, parseNotifyRequest } from '../shared/notify'
import { appMenuTemplate, getNativeLocale, nt, setNativeLocale } from '../shared/native-text'
import { parseArgvPaths } from '../shared/quick-ask'
import { setupDiagnostics, startNativeDumpsEarly } from './diagnostics'
import { setupLicenses } from './licenses'
import { setupDataFolder } from './data-folder-ipc'
import { setupAppLock, type AppLockHost } from './app-lock-ipc'
import { BG, chromeArg, chromeKind, windowChrome } from './chrome'
import { desktopDataKey } from './data-key'
import { isLoopbackRequest } from './egress-guard'
import { applyMainTheme, assertMainFrameSender, handleActivate, liveWindow, MAX_FILE_SAVE_BYTES, openDialogSafe, saveDialogSafe } from './window-guards'

hydrateGuiProcessEnv()

const here = dirname(fileURLToPath(import.meta.url))
// ODE_TITLEBAR=mac|windows|linux previews another platform's chrome (layout only)
const chrome = chromeKind(process.platform, process.env.ODE_TITLEBAR)

let serverSupervisor: ServerSupervisor | undefined
let serverInfo: Promise<{ url: string; token: string }> | undefined
/** what the server reported about local data encryption (shown in Settings → Security) */
let dataKeyNote: string | undefined

/**
 * Run the agent server (Hono on 127.0.0.1, random token) under a crash-recovering supervisor.
 * Local data encryption: the data key is kept in userData, wrapped by the OS keychain (safeStorage), and handed to the
 * server over parentPort — never through the environment, never to the renderer.
 */
function startServer() {
  serverSupervisor = createServerSupervisor({
    spawn: () => {
      const key = desktopDataKey(app.getPath('userData'), safeStorage)
      dataKeyNote = key.note
      const child = utilityProcess.fork(join(here, 'server.js'), [], {
        serviceName: 'ode-server',
        stdio: 'inherit',
        // connection keys come over parentPort too; the renderer never sees them
        env: serverEnvFor({ ...process.env, ODE_AGENT_APP_PID: String(process.pid), ...(key.key ? { ODE_DATA_KEY_VIA_PORT: '1' } : {}) }, app.isPackaged),
      })
      if (key.key) child.once('spawn', () => child.postMessage({ type: 'data-key', key: key.key }))
      return child
    },
    loadKeys: () => keyUnlock.readKeys(),
    onCrash: () => {
      serverInfo = serverSupervisor?.info()
      serverInfo?.catch(() => {})
    },
    onRestarted: (info) => {
      serverInfo = Promise.resolve(info)
      const w = mainWindow()
      if (w && !w.isDestroyed()) w.webContents.reload()
    },
  })
  serverInfo = serverSupervisor.start()
  serverInfo.catch(() => {})
}

// ---- connection keys in the OS keychain (safeStorage); the renderer can set/clear, never read ----
let keyVault: KeyVault | undefined
function vault(): KeyVault {
  // Linux without a keyring daemon (headless, minimal WMs): fall back to a plain-text backend and say so in the UI
  if (!keyVault && process.platform === 'linux' && !safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend() === 'basic_text') safeStorage.setUsePlainTextEncryption(true)
  keyVault ??= createKeyVault(join(app.getPath('userData'), 'connection-keys.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    strength: () => (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()) ? 'weak' : 'keychain'),
    encrypt: (s) => safeStorage.encryptString(s),
    decrypt: (b) => safeStorage.decryptString(b),
  })
  return keyVault
}
const mainWindow = () => liveWindow(appWin)
const keyUnlock = createKeyUnlockController({
  vault,
  awaitSidecars: () => serverInfo,
  syncKeys: (keys) => (serverSupervisor ? serverSupervisor.syncKeys(keys) : Promise.resolve(false)),
  syncKey: (id, key) => (serverSupervisor ? serverSupervisor.syncKey(id, key) : Promise.resolve(false)),
  windows: () => {
    const w = mainWindow()
    return w ? [w] : []
  },
  isQuitting: () => quitting,
})
const checkMainSender = (e: Electron.IpcMainInvokeEvent) => assertMainFrameSender(e, (wc) => BrowserWindow.fromWebContents(wc), appWin)

ipcMain.handle('keys:status', (e) => {
  checkMainSender(e)
  return { ...vault().status(), stored: vault().ids() }
})
ipcMain.handle('keys:unlock', (e) => {
  checkMainSender(e)
  return keyUnlock.unlock()
})
ipcMain.handle('keys:set', (e, id: unknown, key: unknown) => {
  checkMainSender(e)
  if (typeof id !== 'string' || typeof key !== 'string') throw new Error('bad request')
  return keyUnlock.set(id, key)
})
ipcMain.handle('keys:clear', (e, id: unknown) => {
  checkMainSender(e)
  if (typeof id !== 'string') throw new Error('bad request')
  return keyUnlock.clear(id)
})
ipcMain.handle('security:data-key', (e) => (checkMainSender(e), dataKeyNote ?? null))

// only an installed app is single-instance; dev and test runs stay independent
if (app.isPackaged || process.env.ODE_SINGLE_INSTANCE) {
  if (!app.requestSingleInstanceLock()) app.quit()
  else
    app.on('second-instance', (_e, argv) => {
      const paths = parseArgvPaths(argv)
      if (paths.length) {
        if (quickAsk) quickAsk.show({ paths, focus: true })
        else pendingQuickPaths = paths
        return
      }
      if (app.isReady()) showWindow()
    })
}
// Windows groups the taskbar button and attributes toasts by this id (same as the installer's appId)
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID)
// dock / Finder / argv drops may arrive before ready
let pendingQuickPaths: string[] | undefined
app.on('open-file', (e, filePath) => {
  e.preventDefault()
  pendingQuickPaths = [...(pendingQuickPaths ?? []), filePath]
})

let appWin: BrowserWindow | undefined
let foldWindow: ReturnType<typeof createFoldWindow> | undefined
ipcMain.handle('fold:compact', (event, value: unknown) => foldWindow?.setCompact(event, value) ?? false)
let appLock: AppLockHost | undefined // 应用锁
let quitting = false
function createWindow() {
  const stateFile = join(app.getPath('userData'), WINDOW_STATE_FILE)
  let displays: ReturnType<typeof screen.getAllDisplays> = []
  try {
    displays = screen.getAllDisplays()
  } catch {}
  const winState = loadWindowState(stateFile, displays)
  const win = new BrowserWindow({
    width: winState.width,
    height: winState.height,
    ...(winState.x !== undefined && winState.y !== undefined ? { x: winState.x, y: winState.y } : {}),
    minWidth: 900,
    minHeight: 560,
    title: PRODUCT_NAME,
    ...(!app.isPackaged && process.platform !== 'darwin' ? { icon: join(here, '../../build/icons/256x256.png') } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? BG.dark : BG.light,
    show: false,
    ...windowChrome(chrome, nativeTheme.shouldUseDarkColors),
    webPreferences: {
      additionalArguments: [chromeArg(chrome)],
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  const fold = createFoldWindow(win, (bounds) => screen.getDisplayMatching(bounds).workArea, () => quitting || !!appLock?.isLocked())
  bindWindowState(win, stateFile, winState, { normalState: fold.normalState })
  win.once('ready-to-show', () => win.show())
  appLock?.guardWindow(win)
  win.on('closed', () => {
    if (appWin === win) {
      appWin = undefined
      foldWindow = undefined
    }
  })
  // links open in the system browser only after a click, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })
  // no frames from anywhere
  win.webContents.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(here, '../renderer/index.html'))
  appWin = win
  foldWindow = fold
  return win
}

let quickAsk: ReturnType<typeof setupQuickAsk> | undefined

ipcMain.handle('server:info', (e) => {
  checkMainSender(e)
  return serverSupervisor?.info() ?? serverInfo
})
ipcMain.handle('dialog:pickDirectory', async (e) => {
  const win = checkMainSender(e)
  const r = await openDialogSafe(win, { properties: ['openDirectory', 'createDirectory'], title: nt('Choose a working directory') }, dialog.showOpenDialog)
  return r.canceled ? null : (r.filePaths[0] ?? null)
})
/** Session exports: the user picks the file in a save dialog; only that path is written. */
ipcMain.handle('file:save', async (e, o: unknown) => {
  const win = checkMainSender(e)
  const { name, content, kind, private: own } = (o ?? {}) as { name?: unknown; content?: unknown; kind?: unknown; private?: unknown }
  if (typeof name !== 'string' || typeof content !== 'string' || (kind !== 'markdown' && kind !== 'json')) throw new Error('bad save request')
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_SAVE_BYTES) throw new Error('file too large')
  const safe = basename(name).replace(/[<>:"|?*\x00-\x1f]/g, '-') || 'session'
  const filters = kind === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'Markdown', extensions: ['md'] }]
  const r = await saveDialogSafe(win, { title: nt('Export session'), defaultPath: join(app.getPath('downloads'), safe), filters }, dialog.showSaveDialog)
  if (r.canceled || !r.filePath) return null
  // lesson exports are private (0600) like the CLI's; others keep the default mode
  if (own === true) {
    await writeFile(r.filePath, content, { encoding: 'utf8', mode: 0o600 })
    await chmod(r.filePath, 0o600).catch(() => {})
  } else await writeFile(r.filePath, content, 'utf8')
  return r.filePath
})
// ---- notifications: the renderer decides whether; main shows it and hands the click back ----
const shown = new Set<Notification>() // keep a reference or the click handler can be collected
const byTag = new Map<string, Notification>() // request id → its notification
ipcMain.handle('notify:show', (e, req: unknown) => {
  checkMainSender(e)
  const r = parseNotifyRequest(req)
  if (!r || !Notification.isSupported()) return false
  const say = appLock?.notification(r) ?? r // while locked, no chat text in the notification
  const n = new Notification({ title: say.title, body: say.body, silent: r.silent })
  shown.add(n)
  if (r.tag) (byTag.get(r.tag)?.close(), byTag.set(r.tag, n))
  const forget = () => (shown.delete(n), r.tag && byTag.get(r.tag) === n && byTag.delete(r.tag))
  n.on('click', () => {
    forget()
    const senderWin = !e.sender.isDestroyed() ? BrowserWindow.fromWebContents(e.sender) : null
    const win = liveWindow(senderWin ?? undefined) ?? mainWindow() ?? (app.isReady() ? showWindow() : undefined)
    if (!win) return
    if (win.isMinimized()) win.restore()
    if (win === appWin) foldWindow?.restore()
    win.show()
    win.focus()
    if (r.sessionId && !appLock?.isLocked()) win.webContents.send('notify:click', r.sessionId)
  })
  n.on('close', forget)
  n.show()
  return true
})
// withdraw the notification of a request that was answered in another window
ipcMain.handle('notify:close', (e, tag: unknown) => {
  checkMainSender(e)
  const t = notifyTag(tag)
  const n = t ? byTag.get(t) : undefined
  if (!n || !t) return false
  byTag.delete(t)
  shown.delete(n)
  n.close()
  return true
})
ipcMain.handle('notify:badge', (e, count: unknown) => {
  const win = checkMainSender(e)
  const n = badgeValue(count)
  app.setBadgeCount(n) // macOS dock, Unity launchers; no-op elsewhere
  if (process.platform === 'win32') win.flashFrame(n > 0 && !win.isFocused())
})

ipcMain.handle('app:homeDir', (e) => (checkMainSender(e), app.getPath('home')))
// the app menu and native dialogs follow the UI language the renderer picked
const applyMenu = () =>
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(appMenuTemplate(getNativeLocale(), process.platform, PRODUCT_NAME, { locked: !!appLock?.isLocked() }) as Electron.MenuItemConstructorOptions[]),
  )
ipcMain.handle('app:locale', (e, tag: unknown) => {
  checkMainSender(e)
  const before = getNativeLocale()
  if (setNativeLocale(tag) !== before) applyMenu()
})
ipcMain.handle('theme:set', (e, pref: unknown) => {
  checkMainSender(e)
  if (pref !== 'system' && pref !== 'light' && pref !== 'dark') return
  nativeTheme.themeSource = pref
  applyTheme()
})

/** Keep the pre-paint background and the Windows caption buttons in step with the theme (main window only). */
function applyTheme() {
  applyMainTheme(mainWindow(), nativeTheme.shouldUseDarkColors, chrome, process.platform)
}
nativeTheme.on('updated', applyTheme)

const git = (cwd: string, args: string[]) =>
  new Promise<string | null>((res) => execFile('git', args, { cwd, timeout: 3000 }, (err, out) => res(err ? null : out.trim())))

/** Branch and number of changed files for the header chip (null outside a git repo). */
ipcMain.handle('git:info', async (e, cwd: unknown) => {
  checkMainSender(e)
  if (typeof cwd !== 'string' || !cwd) return null
  const branch = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === null) return null
  const status = await git(cwd, ['status', '--porcelain'])
  return { branch, dirty: status ? status.split('\n').filter(Boolean).length : 0 }
})

function showWindow() {
  const win = appWin && !appWin.isDestroyed() ? appWin : createWindow()
  if (win.isMinimized()) win.restore()
  foldWindow?.restore()
  win.show()
  win.focus()
  return win
}

// native crash dumps stay on this computer, only when the user turned crash reports on
startNativeDumpsEarly()

app.whenReady().then(() => {
  // the window only ever talks to the local agent server: every other request from it is refused here
  // (the agent's own network traffic is guarded in the server process by the outbound allowlist)
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isLoopbackRequest(details.url, process.env.ELECTRON_RENDERER_URL) })
  })
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  setupDiagnostics({ quitting: () => quitting })
  // About → Open-source licenses (the notices shipped in resources/)
  setupLicenses()
  setupDataFolder()
  appLock = setupAppLock({
    userData: app.getPath('userData'),
    product: PRODUCT_NAME,
    locale: getNativeLocale,
    getWin: mainWindow,
    onLock: () => {
      foldWindow?.restore()
      quickAsk?.hide()
      for (const old of [...shown]) old.close()
      applyMenu()
    },
    onUnlock: () => applyMenu(),
  })
  setNativeLocale(app.getLocale())
  applyMenu()
  startServer()
  const bootWin = createWindow()
  // decrypt the connection keys once the server and the first page are up
  const winLoaded = new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    bootWin.webContents.once('did-finish-load', finish)
    bootWin.once('closed', finish)
    setTimeout(finish, 1_000).unref?.()
  })
  void Promise.all([serverInfo?.catch(() => {}), winLoaded]).then(() => {
    void keyUnlock.unlock()
  })
  // global quick-launcher + floating mini window
  quickAsk = setupQuickAsk({
    serverInfo: async () => serverSupervisor?.info() ?? serverInfo,
    showMain: () => showWindow(),
    tellMain: (channel, payload) => {
      const w = showWindow()
      w.webContents.send(channel, payload)
    },
    locale: () => getNativeLocale(),
    locked: () => !!appLock?.isLocked(),
  })
  if (pendingQuickPaths?.length) {
    quickAsk.show({ paths: pendingQuickPaths, focus: true })
    pendingQuickPaths = undefined
  }
  // only a packaged / opted-in launch treats argv paths as drops (dev/playwright argv is the main script)
  if (app.isPackaged || process.env.ODE_OPEN_ARGV_FILES === '1') {
    const launchPaths = parseArgvPaths(process.argv)
    if (launchPaths.length) quickAsk.show({ paths: launchPaths, focus: true })
  }
  app.removeAllListeners('open-file')
  app.on('open-file', (e, filePath) => {
    e.preventDefault()
    quickAsk?.show({ paths: [filePath], focus: true })
  })
  // open a peeked file in the user's editor
  setupEditor(mainWindow)
  app.on('activate', () => handleActivate(appWin, createWindow, showWindow))
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('will-quit', () => (quickAsk?.dispose(), appLock?.dispose()))
let serverStopped = false
app.on('before-quit', (e) => {
  quitting = true
  if (!serverStopped && serverSupervisor) {
    e.preventDefault()
    void Promise.allSettled([serverSupervisor.stop()]).finally(() => {
      serverStopped = true
      app.quit()
    })
  }
})
