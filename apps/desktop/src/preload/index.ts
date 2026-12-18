import { contextBridge, ipcRenderer } from 'electron'
import { parseChromeArg } from '../main/chrome'
import type { NotifyRequest } from '../shared/notify'
import type { EditorChoice, EditorState, OpenResult } from '../shared/editor'
import type { DiagState, FeedbackEntry, FeedbackKind } from '../shared/diagnostics'
import type { LicensesState } from '../shared/licenses'
import type { DataFolderState } from '../shared/data-folder'
import type { AppLockRequest, AppLockResult, AppLockState } from '../shared/app-lock'

const initialAppLock = (() => {
  try {
    return (ipcRenderer.sendSync('applock:sync-state') as AppLockState | null) ?? undefined
  } catch {
    return undefined
  }
})()

const markInitialLock = () => {
  if (initialAppLock?.locked) document.documentElement?.setAttribute('data-app-locked', '')
}
markInitialLock()
if (initialAppLock?.locked && !document.documentElement) {
  window.addEventListener('DOMContentLoaded', markInitialLock, { once: true })
}

const on = <T>(channel: string, cb: (v: T) => void): (() => void) => {
  const h = (_e: unknown, v: T) => cb(v)
  ipcRenderer.on(channel, h)
  return () => void ipcRenderer.removeListener(channel, h)
}

const api = {
  serverInfo: (): Promise<{ url: string; token: string }> => ipcRenderer.invoke('server:info'),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickDirectory'),
  setTheme: (pref: 'system' | 'light' | 'dark'): Promise<void> => ipcRenderer.invoke('theme:set', pref),
  /** the UI language, for the app menu and native dialogs */
  setLocale: (locale: string): Promise<void> => ipcRenderer.invoke('app:locale', locale),
  /** save dialog + write (exports); resolves to the saved path, or null when cancelled */
  saveFile: (o: { name: string; content: string; kind: 'markdown' | 'json'; private?: boolean }): Promise<string | null> => ipcRenderer.invoke('file:save', o),
  fold: {
    setCompact: (compact: boolean): Promise<boolean> => ipcRenderer.invoke('fold:compact', compact),
    onChange: (cb: (compact: boolean) => void) => on<boolean>('fold:changed', cb),
  },
  /** floating quick-ask mini window + global hotkey */
  quickAsk: {
    demo: (o: { show?: boolean; paths?: string[] } | null): Promise<{ ok: true; registered?: boolean }> => ipcRenderer.invoke('quick-ask:demo', o),
    hotkey: (): Promise<{ accelerator: string; registered: boolean; label: string }> => ipcRenderer.invoke('quick-ask:hotkey'),
    onOpenSession: (cb: (id: string) => void) => on<string>('quick-ask:open-session', cb),
    onShortcuts: (cb: () => void) => on<unknown>('quick-ask:shortcuts', () => cb()),
  },
  /** open a peeked file in the chosen external editor (choice kept by the main process) */
  editor: {
    state: (): Promise<EditorState> => ipcRenderer.invoke('editor:state'),
    set: (c: EditorChoice): Promise<EditorState> => ipcRenderer.invoke('editor:set', c),
    open: (cwd: string, file: string, line?: number, col?: number, mode?: 'reveal'): Promise<OpenResult> => ipcRenderer.invoke('editor:open', cwd, file, line, col, mode),
  },
  /** the third-party notices shipped with the app (read-only) */
  licenses: {
    state: (): Promise<LicensesState> => ipcRenderer.invoke('licenses:state'),
    open: (): Promise<boolean> => ipcRenderer.invoke('licenses:open'),
  },
  /** where the app keeps its data ("Open Ode Agent", copied once from the old "@ode/desktop" folder) */
  dataFolder: {
    state: (): Promise<DataFolderState> => ipcRenderer.invoke('datafolder:state'),
    open: (which: 'current' | 'old'): Promise<boolean> => ipcRenderer.invoke('datafolder:open', which),
  },
  /** 应用锁: the password stays in main; the renderer only asks and is told the state */
  appLock: {
    initialState: (): AppLockState | undefined => initialAppLock,
    state: (): Promise<AppLockState> => ipcRenderer.invoke('applock:state'),
    do: (r: AppLockRequest): Promise<AppLockResult> => ipcRenderer.invoke('applock:do', r),
    onState: (cb: (s: AppLockState) => void) => on<AppLockState>('applock:state', cb),
  },
  /** crash reports + feedback kept on this computer (nothing is uploaded; sharing is the user's own copy/save) */
  diagnostics: {
    state: (): Promise<DiagState> => ipcRenderer.invoke('diag:state'),
    onState: (cb: (s: DiagState) => void) => on<DiagState>('diag:state', cb),
    set: (on: boolean): Promise<DiagState> => ipcRenderer.invoke('diag:set', on),
    report: (r: { kind: string; message: string; stack?: string }): Promise<boolean> => ipcRenderer.invoke('diag:report', r),
    feedback: (f: { kind: FeedbackKind; text: string; includeCrashes: boolean }): Promise<FeedbackEntry | null> => ipcRenderer.invoke('diag:feedback', f),
    clear: (what: 'crashes' | 'all'): Promise<DiagState> => ipcRenderer.invoke('diag:clear', what),
    open: (): Promise<boolean> => ipcRenderer.invoke('diag:open'),
    exportFile: (): Promise<string | null> => ipcRenderer.invoke('diag:export'),
    saveDump: (id: string): Promise<string | null> => ipcRenderer.invoke('diag:dump-save', id),
    deleteDumps: (id: string | 'all'): Promise<DiagState> => ipcRenderer.invoke('diag:dump-delete', id),
  },
  /** runtime versions for Settings → About */
  versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  /** local data encryption: 'keychain' | 'no-keychain' | 'unavailable: …' (never the key) */
  dataKeyNote: (): Promise<string | null> => ipcRenderer.invoke('security:data-key'),
  gitInfo: (cwd: string): Promise<{ branch: string; dirty: number } | null> => ipcRenderer.invoke('git:info', cwd),
  /** system notifications: show one, set the dock/taskbar badge, hear which session a click asked for */
  notify: {
    show: (r: NotifyRequest): Promise<boolean> => ipcRenderer.invoke('notify:show', r),
    close: (tag: string): Promise<boolean> => ipcRenderer.invoke('notify:close', tag),
    badge: (count: number): Promise<void> => ipcRenderer.invoke('notify:badge', count),
    onClick: (cb: (sessionId: string) => void) => on<string>('notify:click', (v) => typeof v === 'string' && cb(v)),
  },
  /** connection keys live in the OS keychain (main process); they can be set or cleared, never read back */
  keys: {
    status: (): Promise<{ available: boolean; strength: 'keychain' | 'weak'; stored: string[]; setAside?: string }> => ipcRenderer.invoke('keys:status'),
    set: (id: string, key: string): Promise<boolean> => ipcRenderer.invoke('keys:set', id, key),
    clear: (id: string): Promise<boolean> => ipcRenderer.invoke('keys:clear', id),
    unlock: (): Promise<{ unlocked: boolean; count: number }> => ipcRenderer.invoke('keys:unlock'),
    onChanged: (cb: () => void) => on<unknown>('keys:changed', () => cb()),
  },
  platform: process.platform,
  /** window chrome chosen by the main process (mac inset traffic lights / windows overlay / linux frame) */
  chrome: parseChromeArg(process.argv) ?? 'linux',
}

contextBridge.exposeInMainWorld('agent', api)
export type AgentBridge = typeof api
