/**
 * BL-070: repo map — a token-budgeted skeleton of the most connected files and their key declarations.
 *
 * 1. list files with ripgrep (.gitignore respected), keep code files (≤ 3,000 files, ≤ 300 KiB each, no secret files)
 * 2. per file: mask comments/strings, extract declarations, imports and identifiers — cached by mtime + size
 * 3. graph: import edges (resolved inside the repo, incl. workspace packages, Go modules, Rust `mod`/`use`)
 *    plus reference edges (file A uses a name that only a few files define)
 * 4. PageRank over that graph (optionally personalised toward `focus` files/symbols), best symbols per file
 * 5. render ranked files until the token budget is used up
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { listWorkspaceFiles } from '../tools/files'
import { isSecretFile } from '../permission/engine'
import { LANG_LABEL, langOf, type CodeLang } from './lang'
import type { CodeSymbol } from './symbols'
import { parseFile, type RepoFile } from './parse'
import { graphInWorker, parseInWorkers, rankInWorker, useGraphWorker, useRepoMapWorkers } from './parse-pool'
import { buildGraph, graphInput, pageRank, unpackGraph, type Graph, type ManifestInfo } from './graph'
import { readRepoMapCache, repoMapCacheDir, writeRepoMapCache } from './disk-cache'
import { loadTreeSitter, prepareTreeSitter, repoMapParser, type RepoMapParser } from './treesitter'

export type { RepoFile } from './parse'
export { pageRank, type Graph } from './graph'

export const REPO_MAP_LIMITS = { maxFiles: 3000, maxFileBytes: 300 * 1024, symbolsPerFile: 6, defaultTokens: 2048, minTokens: 256, maxTokens: 16_000 }

/** BL-070c: `ODE_REPO_MAP_MAX_FILES` raises (or lowers) the file cap for big repos */
export const REPO_MAP_MAX_FILES_RANGE = { min: 100, max: 50_000 }

/** the file cap in effect: `ODE_REPO_MAP_MAX_FILES` (whole number, clamped to 100–50,000) or 3,000 */
export function repoMapMaxFiles(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ODE_REPO_MAP_MAX_FILES?.trim()
  if (!raw || !/^\d+$/.test(raw)) return REPO_MAP_LIMITS.maxFiles
  return Math.min(REPO_MAP_MAX_FILES_RANGE.max, Math.max(REPO_MAP_MAX_FILES_RANGE.min, Number(raw)))
}

export interface RankedSymbol extends CodeSymbol {
  /** other files that use this name */
  refs: number
  score: number
}

export interface RankedFile {
  path: string
  lang: CodeLang
  rank: number
  /** files importing / referencing this one */
  inbound: number
  symbols: RankedSymbol[]
  /** all declarations found (before picking the best few) */
  symbolCount: number
}

export interface RepoMap {
  root: string
  files: RankedFile[]
  /** code files scanned per language */
  languages: Partial<Record<CodeLang, number>>
  scanned: number
  /** files over the size cap or the file-count cap */
  skipped: number
  truncated: boolean
  /** this build re-parsed this many files (0 = all from cache) */
  parsed: number
  /** BL-070b: files served from the on-disk cache (first build after a restart) */
  fromDisk: number
  /** BL-070b: the re-parsed files were parsed in worker threads */
  worker: boolean
  ms: number
  edges: number
  /** BL-070c: the file cap used */
  maxFiles?: number
  /** BL-070c: declarations came from tree-sitter (absent = the scanner) */
  parser?: 'tree-sitter'
  /** BL-070c: with tree-sitter, files that used the scanner instead (syntax errors / no grammar) */
  fallbacks?: number
}

export interface RepoMapOptions {
  /** `focus` files (repo-relative or absolute) or symbol names get a personalised rank */
  focus?: string[]
  maxFiles?: number
  maxFileBytes?: number
  symbolsPerFile?: number
  signal?: AbortSignal
  /** tests: list files without ripgrep */
  listFiles?: (root: string) => Promise<string[]>
  /** BL-070b: leave these repo-relative files out (deny rules on sub-paths) */
  exclude?: (rel: string) => boolean
  /** BL-070c watch: a background refresh after edits (recorded on the build, doesn't wait for itself) */
  background?: 'edit' | 'command' | 'file-watch'
  /** BL-MODE-6: this load is the project-open warm-up (other foreground loads wait for it instead of parsing twice) */
  warmup?: boolean
}

interface RootCache {
  files: Map<string, RepoFile>
  graph?: Graph
  /** BL-070b: paths whose entry came from the disk cache and was not re-checked yet */
  disk?: Set<string>
  /** BL-070c: what the last load of this repo did, for the code-index status */
  build?: CodeIndexBuild
  /** BL-070c watch: the options of the last foreground load (a background refresh repeats them, so the graph key matches) */
  last?: Pick<RepoMapOptions, 'exclude' | 'listFiles' | 'maxFiles' | 'maxFileBytes'>
  /** BL-070c watch: a background refresh in flight; a foreground load waits for it instead of parsing twice */
  refreshing?: Promise<unknown>
  /** BL-308: last PageRank for this graph key + focus (warm loads skip re-ranking) */
  ranks?: { key: string; focusKey: string; ranks: Float64Array }
}

/** BL-308: when this many files (or fewer) were re-parsed on the same path set, keep graph edges */
const SMALL_EDIT_PARSED = 32

/** BL-070c watch: told when a foreground load starts / any load finishes (the watcher cancels a pending refresh, adds folders) */
export interface RepoLoadHooks {
  start?(root: string): void
  done?(root: string, paths: string[]): void
}
let loadHooks: RepoLoadHooks = {}
export function setRepoLoadHooks(h: RepoLoadHooks) {
  loadHooks = h
}

/** BL-070c watch: re-run the last load of `root` in the background (undefined = root not loaded in this process) */
export function refreshRepo(rootIn: string, reason: NonNullable<RepoMapOptions['background']>, signal?: AbortSignal): Promise<CodeIndexBuild | undefined> | undefined {
  const root = path.resolve(rootIn)
  const rc = cache.get(root)
  if (!rc) return undefined
  if (rc.refreshing) return rc.refreshing.then(() => cache.get(root)?.build)
  const p = loadRepo(root, { ...rc.last, background: reason, ...(signal ? { signal } : {}) }).then(
    () => cache.get(root)?.build,
    () => undefined,
  )
  const tracked = p.finally(() => {
    if (rc.refreshing === tracked) rc.refreshing = undefined
  })
  rc.refreshing = tracked
  return tracked
}

/** BL-070c: one load of a repo's code index (RepoMap or a code-navigation tool, or a rebuild) */
export interface CodeIndexBuild {
  /** ISO time it finished */
  at: string
  ms: number
  files: number
  /** re-parsed this time (0 = all from cache) */
  parsed: number
  fromDisk: number
  worker: boolean
  /** over the size or file-count cap */
  skipped: number
  /** left out by the session's deny rules on that load */
  excluded: number
  truncated: boolean
  edges: number
  declarations: number
  languages: Partial<Record<CodeLang, number>>
  /** BL-070c watch: this load was a background refresh (why) */
  background?: 'edit' | 'command' | 'file-watch'
  /** BL-070c: the file cap this load used */
  maxFiles?: number
  /** BL-070c: linking files (imports + references) this load; absent when the graph was reused unchanged */
  graph?: { ms: number; worker: boolean }
  /** BL-070c: declarations came from tree-sitter (`ODE_REPO_MAP_PARSER=tree-sitter` and it loaded); absent = scanner */
  parser?: 'tree-sitter'
  /** BL-070c: with tree-sitter on, files that used the scanner instead (syntax errors / no grammar) */
  fallbacks?: number
}

/** BL-070c: what this process holds for `root` (undefined = not loaded since start or last clear) */
export function repoMapMemory(root: string): { files: number; build?: CodeIndexBuild } | undefined {
  const rc = cache.get(path.resolve(root))
  return rc ? { files: rc.files.size, ...(rc.build ? { build: rc.build } : {}) } : undefined
}

/** BL-070c: roots this process has loaded */
export const repoMapRoots = () => [...cache.keys()]

const cache = new Map<string, RootCache>()
/** BL-MODE-6: project-open warm-ups in flight, by root */
const warmups = new Map<string, Promise<unknown>>()
/** BL-MODE-6: register a warm-up load of `root`; a foreground load started meanwhile waits for it. */
export function trackRepoMapWarmup(root: string, p: Promise<unknown>): void {
  const r = path.resolve(root)
  warmups.set(r, p)
  void p.catch(() => {}).finally(() => warmups.get(r) === p && warmups.delete(r))
}

async function openRoot(root: string): Promise<RootCache> {
  const rc: RootCache = { files: new Map() }
  // BL-070b: first look at this repo in this process → start from the disk cache when there is one
  if (repoMapCacheDir()) {
    const disk = await readRepoMapCache(root)
    if (disk.size) {
      rc.files = disk
      rc.disk = new Set(disk.keys())
    }
  }
  // two concurrent first calls: keep whichever finished first
  return cache.get(root) ?? (cache.set(root, rc), rc)
}

/** forget cached parses (tests, or after a big checkout) */
export function clearRepoMapCache(root?: string) {
  if (root) cache.delete(path.resolve(root))
  else cache.clear()
}

const yieldNow = () => new Promise<void>((r) => setImmediate(r))

async function listCode(root: string, o: RepoMapOptions): Promise<{ code: string[]; manifests: string[] }> {
  const all = o.listFiles ? await o.listFiles(root) : (await listWorkspaceFiles(root, { limit: 200_000, signal: o.signal })).files
  const code: string[] = []
  const manifests: string[] = []
  for (const f of all) {
    const p = f.replace(/\\/g, '/')
    if (/(?:^|\/)node_modules\//.test(p)) continue
    const base = p.slice(p.lastIndexOf('/') + 1)
    if (base === 'package.json' || base === 'go.mod') manifests.push(p)
    else if (langOf(p) && !isSecretFile(p)) code.push(p)
  }
  return { code, manifests }
}

async function readManifests(root: string, manifests: string[], files: Set<string>) {
  const packages = new Map<string, { dir: string; entry?: string }>()
  const goModules: Array<{ module: string; dir: string }> = []
  for (const m of manifests.slice(0, 400)) {
    const dir = m.includes('/') ? m.slice(0, m.lastIndexOf('/')) : ''
    try {
      const text = await fsp.readFile(path.join(root, m), 'utf8')
      if (m.endsWith('go.mod')) {
        const mod = /^module\s+(\S+)/m.exec(text)
        if (mod) goModules.push({ module: mod[1]!, dir })
        continue
      }
      const pkg = JSON.parse(text)
      if (typeof pkg?.name !== 'string') continue
      const exp = pkg.exports?.['.'] ?? pkg.exports
      const fromExports = typeof exp === 'string' ? exp : (exp?.types ?? exp?.import ?? exp?.default)
      const entries = [pkg.types, pkg.typings, fromExports, pkg.module, pkg.main, 'src/index.ts', 'src/index.js', 'index.ts', 'index.js']
      let entry: string | undefined
      for (const e of entries) {
        if (typeof e !== 'string') continue
        const p = path.posix.normalize(path.posix.join(dir || '.', e)).replace(/^\.\//, '')
        const cands = [p, p.replace(/\.d\.ts$/, '.ts'), p.replace(/\.[mc]?js$/, '.ts'), p.replace(/^(.*?)(?:dist|out|lib|build)\//, '$1src/').replace(/\.[mc]?js$/, '.ts')]
        entry = cands.find((c) => files.has(c))
        if (entry) break
      }
      packages.set(pkg.name, { dir, entry })
    } catch {
      /* unreadable manifest: skip */
    }
  }
  // longest module path first, so nested modules win
  goModules.sort((a, b) => b.module.length - a.module.length)
  return { packages, goModules }
}

const KIND_WEIGHT: Partial<Record<CodeSymbol['kind'], number>> = { class: 1.2, interface: 1.1, struct: 1.1, trait: 1.1, function: 1, type: 0.9, enum: 0.8, method: 0.7, impl: 0.6, const: 0.5, macro: 0.5, module: 0.6, namespace: 0.4 }

/** Parsed files + import/reference graph of a repo (shared by RepoMap and the BL-071 navigation tools). */
export interface LoadedRepo {
  root: string
  files: RepoFile[]
  byPath: Map<string, RepoFile>
  graph: Graph
  manifests: string[]
  skipped: number
  truncated: boolean
  parsed: number
  fromDisk: number
  worker: boolean
  /** BL-070c: the file cap used */
  maxFiles: number
  /** BL-070c: the graph was (re)built by this load */
  linked?: { ms: number; worker: boolean }
  /** BL-308: few files re-parsed with same path set — graph linked on the main thread */
  smallEdit?: true
  /** BL-070c: the parser this load used */
  parser: RepoMapParser
}

/**
 * BL-070c: the parser loads use: tree-sitter only when `ODE_REPO_MAP_PARSER=tree-sitter` and the optional runtime
 * starts; otherwise the scanner (so a missing package never re-parses everything on each load).
 */
export async function activeRepoMapParser(): Promise<RepoMapParser> {
  if (repoMapParser() !== 'tree-sitter') return 'scanner'
  return (await loadTreeSitter()) ? 'tree-sitter' : 'scanner'
}

/** List, parse (cached by mtime + size) and link the code files of `root`. */
export async function loadRepo(rootIn: string, o: RepoMapOptions = {}): Promise<LoadedRepo> {
  if (o.signal?.aborted) throw new Error('aborted')
  const t0 = performance.now()
  const root = path.resolve(rootIn)
  if (!o.background) {
    loadHooks.start?.(root)
    // a background refresh is already re-reading this folder: wait for it, then this load is only a stat pass
    const bg = cache.get(root)?.refreshing
    if (bg) await bg.catch(() => {})
    const warm = o.warmup ? undefined : warmups.get(root)
    if (warm) await warm.catch(() => {})
    if (o.signal?.aborted) throw new Error('aborted')
  }
  const maxFiles = o.maxFiles ?? repoMapMaxFiles()
  const maxBytes = o.maxFileBytes ?? REPO_MAP_LIMITS.maxFileBytes
  const listed = await listCode(root, o)
  if (o.signal?.aborted) throw new Error('aborted')
  const manifests = listed.manifests
  const code = o.exclude ? listed.code.filter((f) => !o.exclude!(f)) : listed.code
  const rc = cache.get(root) ?? (await openRoot(root))
  if (!o.background) rc.last = { ...(o.exclude ? { exclude: o.exclude } : {}), ...(o.listFiles ? { listFiles: o.listFiles } : {}), ...(o.maxFiles ? { maxFiles: o.maxFiles } : {}), ...(o.maxFileBytes ? { maxFileBytes: o.maxFileBytes } : {}) }
  const keep = code.slice(0, maxFiles)
  let skipped = code.length - keep.length
  const parser = await activeRepoMapParser()
  // 1. stat everything; cache hits by mtime + size
  const slots: Array<RepoFile | 'big' | undefined> = new Array(keep.length)
  const misses: Array<{ at: number; rel: string; lang: CodeLang; mtimeMs: number; size: number }> = []
  let fromDisk = 0
  const BATCH = 64
  for (let b = 0; b < keep.length; b += BATCH) {
    if (o.signal?.aborted) throw new Error('aborted')
    await Promise.all(
      keep.slice(b, b + BATCH).map(async (rel, k) => {
        const at = b + k
        let st
        try {
          st = await fsp.stat(path.join(root, rel))
        } catch {
          return
        }
        if (!st.isFile()) return
        if (st.size > maxBytes) return void (slots[at] = 'big')
        const hit = rc.files.get(rel)
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && (hit.parser ?? 'scanner') === parser) {
          slots[at] = hit
          if (rc.disk?.delete(rel)) fromDisk++
          return
        }
        misses.push({ at, rel, lang: langOf(rel)!, mtimeMs: st.mtimeMs, size: st.size })
      }),
    )
  }
  // 2. parse the misses: in worker threads when the host set them up and there are enough, else here in batches
  let parsed = 0
  let worker = false
  if (misses.length) {
    misses.sort((a, b) => a.at - b.at)
    const viaWorkers = useRepoMapWorkers(misses.length) ? await parseInWorkers(root, misses.map(({ rel, lang, mtimeMs, size }) => ({ rel, lang, mtimeMs, size })), o.signal, parser) : undefined
    if (viaWorkers) {
      worker = true
      viaWorkers.forEach((f, k) => {
        if (f) (slots[misses[k]!.at] = f), parsed++
      })
    } else {
      if (parser === 'tree-sitter') await prepareTreeSitter(misses)
      for (let b = 0; b < misses.length; b += 48) {
        if (o.signal?.aborted) throw new Error('aborted')
        await Promise.all(
          misses.slice(b, b + 48).map(async (m) => {
            try {
              slots[m.at] = await parseFile(root, m.rel, m.lang, m, parser)
              parsed++
            } catch {
              /* unreadable: leave out */
            }
          }),
        )
        await yieldNow()
      }
    }
  }
  const files: RepoFile[] = []
  const seen = new Set<string>()
  for (const g of slots) {
    if (g === 'big') skipped++
    else if (g) {
      files.push(g)
      seen.add(g.path)
      rc.files.set(g.path, g)
    }
  }
  const before = rc.files.size
  // an excluded file stays cached (it may be allowed again in another session); vanished ones go
  if (!o.exclude) for (const k of rc.files.keys()) if (!seen.has(k)) rc.files.delete(k)
  if (repoMapCacheDir() && (parsed || rc.files.size !== before)) writeRepoMapCache(root, rc.files)
  const key = createHash('sha1')
    .update(files.map((f) => `${f.path}\0${f.mtimeMs}\0${f.size}`).join('\n'))
    .update(manifests.join('\n'))
    .update(parser)
    .digest('hex')
  let linked: CodeIndexBuild['graph']
  /** BL-308: a few re-parsed files on the same path set → keep edges (watch refresh re-links soon) */
  let smallEdit = false
  if (rc.graph?.key !== key) {
    const tg = performance.now()
    const samePaths = !!rc.graph && rc.graph.paths.length === files.length && rc.graph.paths.every((p, i) => p === files[i]!.path)
    smallEdit = parsed > 0 && parsed <= SMALL_EDIT_PARSED && samePaths
    if (smallEdit && rc.graph) {
      // Same files, only content changed: reuse import/ref edges. Symbol text comes from the new parses;
      // background watch refresh (and the next large rebuild) re-links for import renames.
      rc.graph = { ...rc.graph, key }
      // ranks stay valid enough for the same topology — retarget the cache key below in buildRepoMap
      linked = { ms: Math.round(performance.now() - tg), worker: false }
    } else {
      const extra: ManifestInfo = await readManifests(root, manifests, new Set(files.map((f) => f.path)))
      // BL-070c: big repos are linked in a worker thread so the event loop stays free (packing the input and unpacking
      // the reply yield every 1,000 files); any worker failure links here instead.
      const big = useGraphWorker(files.length)
      const input = await graphInput(files, extra, key, big ? yieldNow : undefined)
      const off = big ? await graphInWorker(input, o.signal) : undefined
      if (o.signal?.aborted) throw new Error('aborted')
      const graph = off ? await unpackGraph(off, yieldNow) : buildGraph(input)
      if (o.signal?.aborted) throw new Error('aborted')
      rc.graph = graph
      rc.ranks = undefined
      linked = { ms: Math.round(performance.now() - tg), worker: !!off }
    }
  }
  // BL-070c: remember what this load did (files left out by deny rules are counted, not described)
  {
    const languages: Partial<Record<CodeLang, number>> = {}
    let declarations = 0
    let fallbacks = 0
    for (const f of files) {
      languages[f.lang] = (languages[f.lang] ?? 0) + 1
      declarations += f.symbols.length
      if (f.fallback) fallbacks++
    }
    rc.build = { at: new Date().toISOString(), ms: Math.round(performance.now() - t0), files: files.length, parsed, fromDisk, worker, skipped, excluded: listed.code.length - code.length, truncated: code.length > maxFiles, edges: rc.graph.edges, declarations, languages, maxFiles, ...(linked ? { graph: linked } : {}), ...(o.background ? { background: o.background } : {}), ...(parser === 'tree-sitter' ? { parser, fallbacks } : {}) }
  }
  try {
    loadHooks.done?.(root, files.map((f) => f.path))
  } catch {}
  return { root, files, byPath: new Map(files.map((f) => [f.path, f])), graph: rc.graph, manifests, skipped, truncated: code.length > maxFiles, parsed, fromDisk, worker, maxFiles, ...(linked ? { linked } : {}), ...(smallEdit ? { smallEdit: true as const } : {}), parser }
}

/** Build (or refresh from cache) the ranked map of `root`. */
export async function buildRepoMap(rootIn: string, o: RepoMapOptions = {}): Promise<RepoMap> {
  const t0 = performance.now()
  const per = o.symbolsPerFile ?? REPO_MAP_LIMITS.symbolsPerFile
  const { root, files, byPath, graph: g, skipped, truncated, parsed, fromDisk, worker, maxFiles, parser, smallEdit } = await loadRepo(rootIn, o)

  // personalisation: focus files, and files defining focus symbols
  const n = g.paths.length
  let personal: Float64Array | undefined
  const focusFiles = new Set<number>()
  const focusNames = new Set<string>()
  for (const raw of o.focus ?? []) {
    const f = raw.trim()
    if (!f) continue
    const rel = path.isAbsolute(f) ? path.relative(root, f).split(path.sep).join('/') : f.replace(/^\.\//, '')
    const i = g.paths.indexOf(rel)
    if (i >= 0) focusFiles.add(i)
    else {
      // a folder → every file in it; a path tail (`permission/engine.ts`) → files ending with it; else a symbol name
      const pre = rel.replace(/\/$/, '') + '/'
      let any = false
      g.paths.forEach((p, k) => {
        if (p.startsWith(pre) || (rel.includes('.') && p.endsWith('/' + rel)) || (rel.includes('/') && p.includes('/' + pre))) { focusFiles.add(k); any = true }
      })
      if (!any) focusNames.add(f)
    }
  }
  if (focusNames.size)
    g.paths.forEach((p, k) => {
      if (byPath.get(p)!.symbols.some((s) => focusNames.has(s.name) || focusNames.has(s.name.split(/::|\.|: /).pop()!))) focusFiles.add(k)
    })
  if (focusFiles.size) {
    personal = new Float64Array(n).fill(0.1 / n)
    const share = 0.9 / focusFiles.size
    for (const i of focusFiles) personal[i]! += share
  }
  // BL-070c: big graphs are ranked in the worker that built them (only the personalisation vector travels).
  // BL-308: reuse a cached rank for an unchanged graph; after a small edit, rank on the main thread (worker would
  // re-ship every edge because the graph was built here).
  const focusKey = (o.focus ?? []).map((s) => s.trim()).filter(Boolean).join(' ')
  const rc = cache.get(root)
  let ranks: Float64Array
  if (rc?.ranks && rc.ranks.focusKey === focusKey && rc.ranks.ranks.length === n && (rc.ranks.key === g.key || smallEdit)) {
    // BL-308: small-edit keeps topology, so prior ranks still apply; retarget the cache key
    ranks = rc.ranks.ranks
    if (rc.ranks.key !== g.key) rc.ranks = { key: g.key, focusKey, ranks }
  } else {
    const off = !smallEdit && useGraphWorker(n) ? await rankInWorker(g, n, personal, o.signal) : undefined
    if (o.signal?.aborted) throw new Error('aborted')
    ranks = off ?? pageRank(n, g.out, personal)
    if (rc) rc.ranks = { key: g.key, focusKey, ranks }
  }

  const ranked: RankedFile[] = g.paths.map((p, i) => {
    const f = byPath.get(p)!
    const refs = g.refs[i]!
    const scored = f.symbols.map((s) => {
      const short = s.name.split(/::|\.|: /).pop()!.replace(/^~/, '')
      const r = refs.get(short) ?? 0
      let score = (s.exported ? 1 : 0.35) * (KIND_WEIGHT[s.kind] ?? 0.5) * (1 + Math.log2(1 + r))
      if (focusNames.has(s.name) || focusNames.has(short)) score += 100
      if (s.parent && s.kind === 'method') score *= 0.8
      return { ...s, refs: r, score }
    })
    // a container is at least as interesting as its best member, so a shown method always has its class above it
    for (const s of scored) {
      if (!s.parent) continue
      const owner = scored.find((o) => o.name === s.parent && o.line <= s.line && o.endLine >= s.line && o !== s)
      if (owner && owner.score <= s.score) owner.score = s.score + 0.001
    }
    const best = [...scored].sort((a, b) => b.score - a.score || a.line - b.line).slice(0, per).sort((a, b) => a.line - b.line)
    return { path: p, lang: f.lang, rank: ranks[i]!, inbound: g.inbound[i]!, symbols: best, symbolCount: f.symbols.length }
  })
  // tests and examples are leaves: keep them below the code they exercise
  for (const r of ranked) if (isTestPath(r.path)) r.rank *= 0.3
  // BL-070c: focus flags by index (looking the path up inside the comparator was quadratic: 8 s at 10,000 files)
  const focused = new Map(ranked.map((r, i) => [r, focusFiles.has(i) ? 1 : 0]))
  ranked.sort((a, b) => focused.get(b)! - focused.get(a)! || b.rank - a.rank || a.path.localeCompare(b.path))
  const languages: Partial<Record<CodeLang, number>> = {}
  for (const f of files) languages[f.lang] = (languages[f.lang] ?? 0) + 1
  return { root, files: ranked, languages, scanned: files.length, skipped, truncated, parsed, fromDisk, worker, ms: Math.round(performance.now() - t0), edges: g.edges, maxFiles, ...(parser === 'tree-sitter' ? { parser, fallbacks: files.filter((f) => f.fallback).length } : {}) }
}

export const isTestPath = (p: string) =>
  /(?:^|\/)(?:tests?|__tests__|spec|e2e|fixtures?)\//.test(p) || /(?:\.test|\.spec|_test)\.[a-z]+$/.test(p) || /(?:^|\/)test_[^/]*\.py$/.test(p)

/** rough token count (≈ 4 characters per token for code) */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4)

export interface RenderOptions {
  maxTokens?: number
  /** folder shown in the header (defaults to the root's name) */
  label?: string
}

/** The text the model sees: ranked files with their best declarations, within the token budget. */
export function renderRepoMap(map: RepoMap, o: RenderOptions = {}): { text: string; shownFiles: number; tokens: number } {
  const budget = Math.min(REPO_MAP_LIMITS.maxTokens, Math.max(REPO_MAP_LIMITS.minTokens, o.maxTokens ?? REPO_MAP_LIMITS.defaultTokens))
  const langs = Object.entries(map.languages)
    .sort((a, b) => b[1]! - a[1]!)
    .map(([l, c]) => `${LANG_LABEL[l as CodeLang]} ${c}`)
    .join(' · ')
  if (!map.scanned) return { text: `No source files found in ${o.label ?? map.root} (TypeScript/JavaScript, Python, Go, Rust, Java, C/C++).`, shownFiles: 0, tokens: 0 }
  const head = `Repo map of ${o.label ?? path.basename(map.root)} — ${map.scanned} source files (${langs}), most connected first. Lines are "line│ declaration".`
  const blocks: string[] = []
  let used = estimateTokens(head) + 40
  let misses = 0
  for (const f of map.files) {
    const lines = [`${f.path}${f.symbolCount > f.symbols.length ? ` (${f.symbols.length} of ${f.symbolCount} declarations)` : ''}`]
    const shown = new Set(f.symbols.map((s) => s.name))
    for (const s of f.symbols) {
      const nested = !!s.parent && shown.has(s.parent)
      const sig = s.signature || s.name
      lines.push(`${nested ? '    ' : '  '}${String(s.line).padStart(4)}│ ${s.parent && !nested ? `${s.parent} › ${sig}` : sig}`)
    }
    const block = lines.join('\n')
    const cost = estimateTokens(block) + 1
    if (used + cost > budget) {
      if (++misses > 25) break
      continue
    }
    blocks.push(block)
    used += cost
  }
  const rest = map.scanned - blocks.length
  const notes: string[] = []
  if (rest > 0) notes.push(`${rest} more file${rest === 1 ? '' : 's'} not shown — raise max_tokens, narrow with path, or center the map with focus (files, folders or symbol names).`)
  if (map.truncated || map.skipped) notes.push(`${map.skipped} file${map.skipped === 1 ? '' : 's'} skipped (over ${map.maxFiles ?? REPO_MAP_LIMITS.maxFiles} files or ${REPO_MAP_LIMITS.maxFileBytes / 1024} KiB).`)
  const text = [head, '', blocks.join('\n\n'), ...(notes.length ? ['', ...notes] : [])].join('\n')
  return { text, shownFiles: blocks.length, tokens: estimateTokens(text) }
}
