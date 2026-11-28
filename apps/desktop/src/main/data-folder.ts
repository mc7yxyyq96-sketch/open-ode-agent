// move the data folder from "@ode/desktop" to "Ode Agent" once, before anything opens it.
// Copy-only: the old folder is never deleted or changed (apart from a small note file added after a successful
// copy). The copy goes to "<new>.moving-<pid>" first and is renamed into place, so a crash or a second instance
// never leaves a half-filled "Ode Agent" folder. If the copy fails, the old folder stays in use.
// No electron import, so tests can run it against temp folders.
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_FOLDER_NAME, LEGACY_DATA_FOLDERS, MOVE_RECORD, MOVED_MARKER, OWN_FILES, SKIP_ENTRIES, type DataFolderStatus } from '../shared/data-folder'

export type MoveResult = {
  /** the folder to use as userData */
  dir: string
  status: DataFolderStatus
  from?: string
  movedAt?: string
  files?: number
  bytes?: number
  error?: string
}

export type MoveOptions = {
  /** OS app-data dir (app.getPath('appData')) */
  appData: string
  /** false for dev runs: also looks at a generic 'Electron' folder that holds Open Ode Agent's own files */
  packaged: boolean
  now?: () => Date
  pid?: number
  version?: string
  /** test hook: copy function (defaults to fs.cpSync) */
  copy?: (from: string, to: string, filter: (src: string) => boolean) => void
}

/** Entries that count as data (lock files, caches and our note don't). */
export function meaningfulEntries(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => !SKIP_ENTRIES.has(n) && !n.startsWith('.'))
  } catch {
    return []
  }
}

const isDir = (p: string) => {
  try {
    return lstatSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The older folder to copy from, if any. */
export function findLegacyFolder(appData: string, packaged: boolean): string | undefined {
  for (const parts of LEGACY_DATA_FOLDERS) {
    const generic = parts[0] === 'Electron'
    if (generic && packaged) continue
    const dir = join(appData, ...parts)
    if (!isDir(dir) || existsSync(join(dir, MOVED_MARKER))) continue
    const names = meaningfulEntries(dir)
    if (!names.length) continue
    if (generic && !OWN_FILES.some((f) => names.includes(f))) continue
    return dir
  }
  return undefined
}

function readRecord(dir: string): { from?: string; movedAt?: string; files?: number; bytes?: number } | undefined {
  try {
    const r = JSON.parse(readFileSync(join(dir, MOVE_RECORD), 'utf8'))
    return r && typeof r === 'object' ? r : undefined
  } catch {
    return undefined
  }
}

function tally(dir: string): { files: number; bytes: number } {
  let files = 0
  let bytes = 0
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) (files++, (bytes += statSync(p).size))
    }
  }
  walk(dir)
  return { files, bytes }
}

const shortError = (e: unknown) => {
  const err = e as NodeJS.ErrnoException
  return (err?.code ? `${err.code}: ` : '') + String(err?.message ?? e).split('\n')[0]!.slice(0, 160)
}

export function moveDataFolder(o: MoveOptions): MoveResult {
  const now = o.now ?? (() => new Date())
  const target = join(o.appData, DATA_FOLDER_NAME)
  const targetHasData = meaningfulEntries(target).filter((n) => n !== MOVE_RECORD).length > 0 || existsSync(join(target, MOVE_RECORD))
  const rec = targetHasData ? readRecord(target) : undefined
  if (rec?.from) return { dir: target, status: 'moved-before', from: rec.from, movedAt: rec.movedAt, files: rec.files, bytes: rec.bytes }
  const from = findLegacyFolder(o.appData, o.packaged)
  if (!from) return { dir: target, status: 'fresh' }
  if (targetHasData) return { dir: target, status: 'kept-new', from }

  const tmp = `${target}.moving-${o.pid ?? process.pid}`
  const skip = (src: string) => {
    const rel = src.slice(from.length).replace(/^[\\/]+/, '')
    const top = rel.split(/[\\/]/)[0]!
    if (rel === '') return true
    if (SKIP_ENTRIES.has(top)) return false
    // sockets/fifos can't be copied and are never data
    try {
      const st = lstatSync(src)
      return st.isFile() || st.isDirectory() || st.isSymbolicLink()
    } catch {
      return false
    }
  }
  try {
    rmSync(tmp, { recursive: true, force: true }) // only our own leftover from a crashed earlier attempt
    ;(o.copy ?? ((a, b, filter) => cpSync(a, b, { recursive: true, filter, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false })))(from, tmp, skip)
    const { files, bytes } = tally(tmp)
    const movedAt = now().toISOString()
    writeFileSync(join(tmp, MOVE_RECORD), JSON.stringify({ from, movedAt, files, bytes, version: o.version }, null, 2) + '\n', { mode: 0o600 })
    if (isDir(target)) {
      // the folder exists but holds only lock files/caches (e.g. another start got there first): move entries in
      if (meaningfulEntries(target).length) throw Object.assign(new Error('the new folder filled up during the copy'), { code: 'EEXIST' })
      for (const n of readdirSync(tmp).sort((a, b) => Number(a === MOVE_RECORD) - Number(b === MOVE_RECORD))) renameSync(join(tmp, n), join(target, n))
      rmSync(tmp, { recursive: true, force: true })
    } else renameSync(tmp, target)
    try {
      writeFileSync(
        join(from, MOVED_MARKER),
        `Open Ode Agent now keeps its data in:\n  ${target}\n\nEverything in this folder was copied there on ${movedAt}.\n` +
          `This folder is no longer used. It was kept as a backup; you can delete it once everything looks right.\n`,
      )
    } catch {
      /* read-only old folder: the record in the new folder still stops a second copy */
    }
    return { dir: target, status: 'migrated', from, movedAt, files, bytes }
  } catch (e) {
    try {
      rmSync(tmp, { recursive: true, force: true }) // our partial copy only; the old folder is untouched
    } catch {
      /* ignore */
    }
    return { dir: from, status: 'failed', from, error: shortError(e) }
  }
}
