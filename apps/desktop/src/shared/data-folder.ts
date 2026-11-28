// BL-203h: the app's data folder is "Ode Agent" (was "@ode/desktop", Electron's default from the package name).
// Shared by the main process (the move) and the About card (what it says). No node/electron imports.

export const DATA_FOLDER_NAME = 'Ode Agent'
/** Older folder names under the OS app-data dir, newest first ('Electron' = dev runs of out/main, only with our files). */
export const LEGACY_DATA_FOLDERS = [['@agent', 'desktop'], ['Electron']] as const
/** Left in the old folder after a successful copy, so the move happens once and the user knows what it is. */
export const MOVED_MARKER = 'MOVED-TO-ODE-AGENT.txt'
/** Written in the new folder: where the data came from and when. */
export const MOVE_RECORD = 'data-folder.json'

export type DataFolderStatus =
  /** nothing older found: a new install */
  | 'fresh'
  /** copied from an older folder during this start */
  | 'migrated'
  /** copied on an earlier start (MOVE_RECORD present) */
  | 'moved-before'
  /** both folders have data and neither was moved by us: the new one is used, the old one left alone */
  | 'kept-new'
  /** the copy failed, so the old folder is still in use (nothing deleted) */
  | 'failed'
  /** --user-data-dir or a test override: not managed */
  | 'override'

export type DataFolderState = {
  status: DataFolderStatus
  /** the folder in use, home shown as ~ */
  folder: string
  /** the older folder (kept as it was), home shown as ~ */
  oldFolder?: string
  /** ISO time of the copy */
  movedAt?: string
  /** files copied */
  files?: number
  bytes?: number
  /** why the copy failed (short, no paths outside the two folders) */
  error?: string
}

/** Top-level entries never copied: Chromium's lock files and caches it rebuilds by itself. */
export const SKIP_ENTRIES = new Set([
  'SingletonLock',
  'SingletonSocket',
  'SingletonCookie',
  'DevToolsActivePort',
  'Cache',
  'Code Cache',
  'GPUCache',
  'GPUPersistentCache',
  'DawnCache',
  'DawnGraphiteCache',
  'GraphiteDawnCache',
  'DawnWebGPUCache',
  'ShaderCache',
  'GrShaderCache',
  'Crashpad',
  'logs',
  MOVED_MARKER,
])

/** Unified logs folder matching `DATA_FOLDER_NAME` (macOS: `~/Library/Logs/Ode Agent`; others: `<userData>/logs`). */
export function logsDirFor(platform: string, home: string, userData: string): string {
  const trimSlash = (p: string) => p.replace(/[\\/]+$/, '')
  if (platform === 'darwin' && home) return `${trimSlash(home)}/Library/Logs/${DATA_FOLDER_NAME}`
  const sep = userData.includes('\\') ? '\\' : '/'
  return `${trimSlash(userData)}${sep}logs`
}

/** Files only Ode Agent writes in its data folder; a generic 'Electron' folder is only taken when it has one. */
export const OWN_FILES = ['connection-keys.json', 'update.json', 'editor.json', 'browser-history.json', 'browser-downloads.json', 'diagnostics', 'held-downloads']

export const tilde = (p: string, home: string) => (home && (p === home || p.startsWith(home + '/') || p.startsWith(home + '\\')) ? '~' + p.slice(home.length) : p)

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
