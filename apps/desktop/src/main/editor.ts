// BL-106b: "Open in editor" for the code peek. The editor choice lives in the main process (userData/editor.json);
// a custom command line only takes effect after a native confirmation, so page content can never pick a program to run.
import { nt } from '../shared/native-text'
import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, sep } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { commandFor, defaultChoice, EDITOR_PRESETS, insideWorkspace, parseChoice, type EditorChoice, type EditorPreset, type EditorState, type OpenResult } from '../shared/editor'
import { assertMainFrameSender } from './window-guards'

const isExe = (p: string) => {
  try {
    if (!statSync(p).isFile()) return false
    if (process.platform !== 'win32') accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function which(bin: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    if (!d) continue
    for (const e of exts) if (isExe(join(d, bin + e))) return join(d, bin + e)
  }
  return undefined
}

const binCache = new Map<string, string | undefined>()
function resolveBin(p: EditorPreset): string | undefined {
  if (binCache.has(p.id)) return binCache.get(p.id)
  let found: string | undefined
  for (const b of p.bins) if ((found = which(b))) break
  if (!found && process.platform === 'darwin') found = p.macApp?.find(isExe)
  binCache.set(p.id, found)
  return found
}

export function setupEditor(getWin: () => BrowserWindow | undefined) {
  const file = () => join(app.getPath('userData'), 'editor.json')
  let choice: EditorChoice | undefined
  const load = (): EditorChoice => {
    if (choice !== undefined) return choice
    try {
      const v = parseChoice(JSON.parse(readFileSync(file(), 'utf8')).choice)
      if (v !== undefined) return (choice = v)
    } catch {}
    return (choice = defaultChoice(found()))
  }
  const found = () => EDITOR_PRESETS.filter((p) => resolveBin(p)).map((p) => ({ id: p.id, label: p.label }))
  const state = (): EditorState => ({ choice: load(), found: found() })
  const own = (e: Electron.IpcMainInvokeEvent) => assertMainFrameSender(e, (wc) => BrowserWindow.fromWebContents(wc), getWin())

  ipcMain.handle('editor:state', (e) => (own(e), binCache.clear(), state()))
  ipcMain.handle('editor:set', async (e, v: unknown) => {
    own(e)
    const next = parseChoice(v)
    if (next === undefined) return state()
    if (next && 'custom' in next) {
      const win = getWin()
      const o = { type: 'question' as const, buttons: [nt('Use this command'), nt('Cancel')], defaultId: 0, cancelId: 1, title: nt('Open files with a custom command'), message: nt('Open files from the code peek with this command?'), detail: `${next.custom}\n\n${nt('{file}, {line} and {col} are filled in. The program runs directly (no shell).')}` }
      const r = win ? await dialog.showMessageBox(win, o) : await dialog.showMessageBox(o)
      if (r.response !== 0) return state()
    }
    choice = next
    try {
      writeFileSync(file(), JSON.stringify({ choice: next }, null, 2))
    } catch {}
    return state()
  })
  ipcMain.handle('editor:open', async (e, cwd: unknown, rel: unknown, line: unknown, col: unknown, mode: unknown): Promise<OpenResult> => {
    own(e)
    if (typeof cwd !== 'string' || typeof rel !== 'string') return { ok: false, error: 'Bad request' }
    const abs = insideWorkspace(cwd, rel, sep)
    if (!abs || !existsSync(abs)) return { ok: false, error: abs ? 'File not found' : 'Outside this workspace' }
    // a symlink that leads out of the folder is refused like the peek itself
    try {
      const real = realpathSync(abs)
      const root = realpathSync(cwd)
      if (real !== root && !real.startsWith(root + sep)) return { ok: false, error: 'Outside this workspace' }
    } catch {
      return { ok: false, error: 'File not found' }
    }
    const at = { file: abs, line: typeof line === 'number' ? line : undefined, col: typeof col === 'number' ? col : undefined, dir: dirname(abs) }
    const cmd = mode === 'reveal' ? undefined : commandFor(load(), resolveBin, at)
    if (!cmd) {
      shell.showItemInFolder(abs)
      return { ok: true, how: 'reveal' }
    }
    return new Promise<OpenResult>((resolve) => {
      try {
        const win = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd.bin)
        // Windows .cmd shims (code.cmd) need cmd.exe; every word is quoted so nothing is interpreted
        const child = win
          ? spawn(`"${cmd.bin}"`, cmd.args.map((a) => `"${a.replace(/"/g, '')}"`), { shell: true, detached: true, stdio: 'ignore', cwd, windowsHide: true })
          : spawn(cmd.bin, cmd.args, { detached: true, stdio: 'ignore', cwd })
        child.once('error', (err) => resolve({ ok: false, error: `Couldn't start ${cmd.label}: ${err.message}` }))
        child.once('spawn', () => (child.unref(), resolve({ ok: true, how: 'editor', label: cmd.label })))
      } catch (err) {
        resolve({ ok: false, error: `Couldn't start ${cmd.label}: ${(err as Error).message}` })
      }
    })
  })
}
