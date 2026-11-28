/**
 * BL-070c: the code index as something a person can look at and reset — what this process holds for a folder,
 * its on-disk cache file, the whole cache folder, and the parse workers — plus "rebuild" and "clear".
 * Clearing only ever deletes this module's own cache files (`<hash>.json` in the repo-map cache folder).
 */
import fs, { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoMap, clearRepoMapCache, repoMapMemory, repoMapMaxFiles, trackRepoMapWarmup, REPO_MAP_LIMITS, type CodeIndexBuild } from './repo-map'
import { dropRepoMapCache, flushRepoMapCache, repoMapCacheDir, repoMapCacheFile } from './disk-cache'
import { repoMapWorkerStatus, type RepoMapWorkerStatus } from './parse-pool'
import { codeIndexWatchStatus, forgetCodeIndexWatch, type CodeIndexWatchStatus } from './watch'
import { repoMapParser, treeSitterStatus, type RepoMapParser } from './treesitter'

export type { CodeIndexBuild } from './repo-map'

export interface CodeIndexStatus {
  root: string
  /** held in memory by this process (`loaded: false` = not used since start or the last clear) */
  memory: { loaded: boolean; files: number; build?: CodeIndexBuild }
  /** this folder's cache file (`on: false` = disk cache switched off) */
  disk: { on: boolean; file?: string; exists: boolean; bytes: number; savedAt?: string }
  /** the whole cache folder: cached folders and their size */
  cache: { dir?: string; folders: number; bytes: number }
  workers: RepoMapWorkerStatus
  limits: { maxFiles: number; maxFileBytes: number }
  /** a rebuild of this folder is running */
  rebuilding: boolean
  /** BL-MODE-6: a background warm-up (coding chat opened on this folder) is running */
  warming: boolean
  /** BL-070c watch: how the index is kept fresh between tool calls */
  watch: CodeIndexWatchStatus
  /** BL-070c: which declaration parser loads use (`ODE_REPO_MAP_PARSER`) */
  parser: CodeIndexParserStatus
}

export interface CodeIndexParserStatus {
  /** what `ODE_REPO_MAP_PARSER` asks for */
  setting: RepoMapParser
  /** what is used: tree-sitter only when asked for and it loaded */
  active: RepoMapParser
  /** web-tree-sitter version (when active) */
  version?: string
  /** why tree-sitter is not used although asked for */
  reason?: string
  /** grammars loaded in this thread so far */
  grammars?: string[]
}

/** BL-070c: parser status (only touches tree-sitter when the setting asks for it) */
export async function codeIndexParserStatus(): Promise<CodeIndexParserStatus> {
  const setting = repoMapParser()
  if (setting === 'scanner') return { setting, active: 'scanner' }
  const ts = await treeSitterStatus()
  return ts.available
    ? { setting, active: 'tree-sitter', ...(ts.version ? { version: ts.version } : {}), grammars: ts.grammars }
    : { setting, active: 'scanner', ...(ts.reason ? { reason: ts.reason } : {}) }
}

const CACHE_NAME = /^[0-9a-f]{20}\.json$/
const rebuilds = new Map<string, Promise<CodeIndexStatus>>()
const warming = new Map<string, Promise<void>>()

async function cacheFolder(dir: string | null): Promise<CodeIndexStatus['cache']> {
  if (!dir) return { folders: 0, bytes: 0 }
  let folders = 0
  let bytes = 0
  const names = await fsp.readdir(dir).catch(() => [] as string[])
  for (const n of names) {
    if (!CACHE_NAME.test(n)) continue
    const st = fs.statSync(path.join(dir, n), { throwIfNoEntry: false })
    if (!st?.isFile()) continue
    folders++
    bytes += st.size
  }
  return { dir, folders, bytes }
}

/** Status of the code index of `root` (cheap: stats only, never parses). */
export async function codeIndexStatus(rootIn: string): Promise<CodeIndexStatus> {
  const root = path.resolve(rootIn)
  await flushRepoMapCache()
  const mem = repoMapMemory(root)
  const dir = repoMapCacheDir()
  const file = repoMapCacheFile(root)
  const st = file ? fs.statSync(file, { throwIfNoEntry: false }) : undefined
  return {
    root,
    memory: { loaded: !!mem, files: mem?.files ?? 0, ...(mem?.build ? { build: mem.build } : {}) },
    disk: { on: !!dir, ...(file ? { file } : {}), exists: !!st?.isFile(), bytes: st?.isFile() ? st.size : 0, ...(st?.isFile() ? { savedAt: st.mtime.toISOString() } : {}) },
    cache: await cacheFolder(dir),
    workers: repoMapWorkerStatus(),
    limits: { maxFiles: repoMapMaxFiles(), maxFileBytes: REPO_MAP_LIMITS.maxFileBytes },
    rebuilding: rebuilds.has(root),
    warming: warming.has(root),
    watch: codeIndexWatchStatus(root),
    parser: await codeIndexParserStatus(),
  }
}

/**
 * Forget everything cached for `root` (memory + its cache file) and index it again from scratch.
 * A second call while one runs gets the same result.
 */
export function rebuildCodeIndex(rootIn: string, o: { signal?: AbortSignal; listFiles?: (root: string) => Promise<string[]> } = {}): Promise<CodeIndexStatus> {
  const root = path.resolve(rootIn)
  const running = rebuilds.get(root)
  if (running) return running
  const p = (async () => {
    await warming.get(root) // a project-open warm-up finishes first, so it cannot refill what this clears
    forgetCodeIndexWatch(root)
    clearRepoMapCache(root)
    await dropRepoMapCache(root)
    await buildRepoMap(root, { signal: o.signal, ...(o.listFiles ? { listFiles: o.listFiles } : {}) })
    await flushRepoMapCache()
  })().finally(() => rebuilds.delete(root))
  const done = p.then(() => codeIndexStatus(root))
  rebuilds.set(root, done)
  return done
}

/**
 * Delete cached parses: of `root` (memory + its cache file), or with no root every cached folder (memory + all
 * cache files). Returns how many cache files and bytes went. Code files are never touched.
 */
export async function clearCodeIndex(rootIn?: string): Promise<{ files: number; bytes: number }> {
  await flushRepoMapCache()
  const dir = repoMapCacheDir()
  if (rootIn) {
    const root = path.resolve(rootIn)
    const file = repoMapCacheFile(root)
    await warming.get(root)
    const st = file ? fs.statSync(file, { throwIfNoEntry: false }) : undefined
    forgetCodeIndexWatch(root)
    clearRepoMapCache(root)
    await dropRepoMapCache(root)
    return st?.isFile() ? { files: 1, bytes: st.size } : { files: 0, bytes: 0 }
  }
  await Promise.all(warming.values())
  const before = await cacheFolder(dir)
  forgetCodeIndexWatch()
  clearRepoMapCache()
  await dropRepoMapCache()
  return { files: before.folders, bytes: before.bytes }
}

// ---- BL-MODE-6: warm the code index when a project is opened in a coding chat ----

/** What `warmCodeIndex` did: started a background build, one is already running, the index is held, or why not. */
export interface CodeIndexWarm {
  root: string
  state: 'started' | 'running' | 'ready' | 'off' | 'skipped'
  /** `skipped`: the folder is the home folder / a drive root, or not a folder */
  reason?: 'home' | 'root' | 'missing'
  /** `ready`: files held in memory and how long the build that loaded them took */
  files?: number
  ms?: number
}

/** `ODE_CODE_INDEX_WARM=0` turns the warm-up off (the index is then built on the first RepoMap / code-tool call). */
export const codeIndexWarmOff = (env: NodeJS.ProcessEnv = process.env) => /^(0|false|off|no)$/i.test(env.ODE_CODE_INDEX_WARM ?? '')

/**
 * Start loading the code index of `root` in the background (memory + disk cache, parse workers) so a coding chat's
 * first RepoMap / CodeOutline call does not pay the cold build. Never blocks: returns at once; a second call while
 * one runs, or after the index is held, does nothing. The home folder and drive roots are never walked.
 */
export function warmCodeIndex(rootIn: string, o: { env?: NodeJS.ProcessEnv; home?: string; listFiles?: (root: string) => Promise<string[]> } = {}): CodeIndexWarm {
  const root = path.resolve(rootIn)
  if (codeIndexWarmOff(o.env)) return { root, state: 'off' }
  if (path.parse(root).root === root) return { root, state: 'skipped', reason: 'root' }
  if (root === path.resolve(o.home ?? os.homedir())) return { root, state: 'skipped', reason: 'home' }
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) return { root, state: 'skipped', reason: 'missing' }
  const mem = repoMapMemory(root)
  if (mem) return { root, state: 'ready', files: mem.files, ...(mem.build ? { ms: mem.build.ms } : {}) }
  if (warming.has(root) || rebuilds.has(root)) return { root, state: 'running' }
  const build = buildRepoMap(root, { warmup: true, ...(o.listFiles ? { listFiles: o.listFiles } : {}) })
  trackRepoMapWarmup(root, build)
  const p = build
    .then(() => flushRepoMapCache())
    .catch(() => {}) // a failed warm-up only means the first tool call builds it (and reports the error there)
    .finally(() => warming.delete(root))
  warming.set(root, p)
  return { root, state: 'started' }
}

/** The running warm-up of `root`, if any (tests and the bench wait on it). */
export const codeIndexWarming = (root: string): Promise<void> | undefined => warming.get(path.resolve(root))
