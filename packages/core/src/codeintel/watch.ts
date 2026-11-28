/**
 * BL-070c watch mode: keep a loaded code index fresh in the background, so the agent's next RepoMap / code-tool call
 * is a stat pass instead of a re-parse + graph rebuild.
 *
 * - After the agent edits files (Edit/Write/MoveFile/RenameSymbol…) or runs a command, the folders it has indexed in
 *   this process are refreshed after a short pause (several edits in a row → one refresh).
 * - Optionally (`files: true`, the server turns it on) the folders that hold indexed code are watched, so edits made in
 *   another editor or a `git checkout` are picked up too. Only folders already indexed are watched, non-recursively
 *   (at most `maxDirs` of them, never node_modules or .git); anything a watcher misses is still caught by the next
 *   load's stat pass, which every load does anyway.
 * - Only roots already loaded are ever refreshed: watching never indexes a folder on its own.
 * `ODE_CODE_INDEX_WATCH=0` turns both off.
 */
import fs from 'node:fs'
import path from 'node:path'
import { langOf } from './lang'
import { refreshRepo, repoMapRoots, setRepoLoadHooks, type CodeIndexBuild } from './repo-map'

export type CodeIndexRefreshReason = 'edit' | 'command' | 'file-watch'

export interface CodeIndexWatchConfig {
  /** refresh after the agent's edits / commands (default on) */
  edits: boolean
  /** watch indexed folders for changes made outside the agent (default off; the server turns it on) */
  files: boolean
  /** pause after the last change before refreshing (ms) */
  debounceMs: number
  /** most folders watched per root */
  maxDirs: number
}

export interface CodeIndexWatchStatus {
  edits: boolean
  files: boolean
  /** folders watched for this root (0 when `files` is off) */
  watching: number
  /** more folders hold code than are watched */
  watchCapped: boolean
  /** a refresh is waiting for the pause to end */
  pending: boolean
  /** a refresh is running now */
  running: boolean
  /** refreshes since the process started (or the root was cleared) */
  refreshes: number
  last?: { at: string; ms: number; parsed: number; files: number; reason: CodeIndexRefreshReason; changed: string[] }
}

interface RootState {
  timer?: NodeJS.Timeout
  reason?: CodeIndexRefreshReason
  changed: Set<string>
  running?: Promise<void>
  again: boolean
  refreshes: number
  last?: CodeIndexWatchStatus['last']
  dirs: Map<string, fs.FSWatcher>
  capped: boolean
  abort?: AbortController
}

const DEFAULTS: CodeIndexWatchConfig = { edits: true, files: false, debounceMs: 400, maxDirs: 400 }
let config: CodeIndexWatchConfig = { ...DEFAULTS }
const states = new Map<string, RootState>()
const envOff = () => /^(0|false|off|no)$/i.test(process.env.ODE_CODE_INDEX_WATCH ?? '')

const state = (root: string): RootState => states.get(root) ?? states.set(root, { changed: new Set(), again: false, refreshes: 0, dirs: new Map(), capped: false }).get(root)!

/** Set how the index is kept fresh (unset fields keep their value). Turning `files` off closes every watcher. */
export function configureCodeIndexWatch(c: Partial<CodeIndexWatchConfig>) {
  config = { ...config, ...c }
  if (!config.files || envOff()) for (const s of states.values()) closeDirs(s)
}

export const codeIndexWatchConfig = (): CodeIndexWatchConfig => ({ ...config, ...(envOff() ? { edits: false, files: false } : {}) })

const inside = (root: string, abs: string) => {
  const rel = path.relative(root, abs)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : rel === '' ? '' : undefined
}
const IGNORED = /(?:^|\/)(?:node_modules|\.git)(?:\/|$)/
const relevant = (rel: string) => {
  if (IGNORED.test(rel)) return false
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  return !!langOf(rel) || base === 'package.json' || base === 'go.mod'
}

function schedule(root: string, reason: CodeIndexRefreshReason, rels: string[]) {
  const s = state(root)
  for (const r of rels) if (r) s.changed.add(r)
  // the most telling reason wins: an edit by the agent over a command over a watcher event
  const rank = { edit: 3, command: 2, 'file-watch': 1 } as const
  if (!s.reason || rank[reason] > rank[s.reason]) s.reason = reason
  if (s.running) {
    s.again = true
    return
  }
  if (s.timer) clearTimeout(s.timer)
  s.timer = setTimeout(() => void run(root), config.debounceMs)
  s.timer.unref?.()
}

async function run(root: string) {
  const s = state(root)
  s.timer = undefined
  const reason = s.reason ?? 'edit'
  const changed = [...s.changed].sort()
  s.reason = undefined
  s.changed.clear()
  s.abort = new AbortController()
  const t0 = performance.now()
  const p = refreshRepo(root, reason, s.abort.signal)
  if (!p) return
  s.running = p.then((build?: CodeIndexBuild) => {
    if (!build || !states.has(root)) return
    s.refreshes++
    s.last = { at: build.at, ms: Math.round(performance.now() - t0), parsed: build.parsed, files: build.files, reason, changed: changed.slice(0, 20) }
  })
  try {
    await s.running
  } finally {
    s.running = undefined
    s.abort = undefined
    if (s.again && states.has(root)) {
      s.again = false
      if (s.timer) clearTimeout(s.timer)
      s.timer = setTimeout(() => void run(root), config.debounceMs)
      s.timer.unref?.()
    }
  }
}

/**
 * The agent changed these files (absolute paths) or, with `reason: 'command'`, ran a command in `paths[0]`.
 * Every indexed root they fall in gets a refresh after the pause. Unindexed folders are ignored.
 */
export function noteCodeChanges(paths: string[], reason: CodeIndexRefreshReason = 'edit') {
  const c = codeIndexWatchConfig()
  if (!c.edits && reason !== 'file-watch') return
  const roots = repoMapRoots()
  if (!roots.length) return
  for (const root of roots) {
    const rels: string[] = []
    let hit = false
    for (const p of paths) {
      const abs = path.resolve(p)
      if (reason === 'command') {
        // a command run inside the root, or in a folder that contains it, may have changed anything in it
        if (inside(root, abs) !== undefined || inside(abs, root) !== undefined) hit = true
        continue
      }
      const rel = inside(root, abs)
      if (rel && relevant(rel)) (rels.push(rel), (hit = true))
    }
    if (hit) schedule(root, reason, rels)
  }
}

/** Run any pending refresh now and wait for it (tests, and before a status read wants fresh numbers). */
export async function flushCodeIndexWatch(root?: string) {
  for (const [r, s] of states) {
    if (root && r !== path.resolve(root)) continue
    if (s.timer) {
      clearTimeout(s.timer)
      await run(r)
    }
    while (s.running) await s.running
  }
}

export function codeIndexWatchStatus(rootIn: string): CodeIndexWatchStatus {
  const c = codeIndexWatchConfig()
  const s = states.get(path.resolve(rootIn))
  return {
    edits: c.edits,
    files: c.files,
    watching: s?.dirs.size ?? 0,
    watchCapped: !!s?.capped,
    pending: !!s?.timer,
    running: !!s?.running,
    refreshes: s?.refreshes ?? 0,
    ...(s?.last ? { last: s.last } : {}),
  }
}

function closeDirs(s: RootState) {
  for (const w of s.dirs.values()) {
    try {
      w.close()
    } catch {}
  }
  s.dirs.clear()
  s.capped = false
}

/** Forget a root (or all): pending refreshes cancelled, watchers closed. Called when the index is cleared. */
export function forgetCodeIndexWatch(rootIn?: string) {
  for (const [r, s] of [...states]) {
    if (rootIn && r !== path.resolve(rootIn)) continue
    if (s.timer) clearTimeout(s.timer)
    s.abort?.abort()
    closeDirs(s)
    states.delete(r)
  }
}

/** Stop everything (process shutdown, tests). */
export function stopCodeIndexWatch() {
  forgetCodeIndexWatch()
}

function watchDirs(root: string, paths: string[]) {
  const c = codeIndexWatchConfig()
  if (!c.files) return
  const s = state(root)
  const want = new Set<string>([''])
  for (const p of paths) want.add(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  // shallow folders first, so a cap keeps the top of the tree
  const dirs = [...want].filter((d) => !IGNORED.test(d)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  s.capped = dirs.length > c.maxDirs
  const keep = new Set(dirs.slice(0, c.maxDirs))
  for (const [d, w] of s.dirs)
    if (!keep.has(d)) {
      try {
        w.close()
      } catch {}
      s.dirs.delete(d)
    }
  for (const d of keep) {
    if (s.dirs.has(d)) continue
    try {
      const w = fs.watch(path.join(root, d), { persistent: false }, (_ev, name) => {
        if (!name) return schedule(root, 'file-watch', [])
        const rel = d ? `${d}/${name}` : String(name)
        if (relevant(rel)) schedule(root, 'file-watch', [rel])
      })
      w.on('error', () => {
        try {
          w.close()
        } catch {}
        s.dirs.delete(d)
      })
      w.unref?.()
      s.dirs.set(d, w)
    } catch {
      /* folder vanished or no permission: skip */
    }
  }
}

// a foreground load already re-reads everything: drop the pending refresh; after any load, watch its folders
setRepoLoadHooks({
  start(root) {
    const s = states.get(root)
    if (s?.timer) {
      clearTimeout(s.timer)
      s.timer = undefined
      s.reason = undefined
      s.changed.clear()
    }
  },
  done(root, paths) {
    watchDirs(root, paths)
  },
})
