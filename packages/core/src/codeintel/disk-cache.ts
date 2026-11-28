/**
 * BL-070b: on-disk RepoMap parse cache (`~/.ode/cache/repo-map/<hash>.json`), so a restarted CLI/server is warm.
 * Holds per file only what the scanner extracted (declarations, import specifiers, identifier names) plus mtime and
 * size; secret files are never scanned. Off until a host sets the folder. Writes are atomic (temp + rename),
 * mode 0600, and the folder keeps the newest `MAX_ROOTS` repos.
 */
import fs, { promises as fsp } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { PARSER_VERSION, type RepoFile } from './parse'

const FORMAT = 1
const MAX_ROOTS = 40
const MAX_BYTES = 64 * 1024 * 1024
const NAME = /^[0-9a-f]{20}\.json$/

let dir: string | null = null
const writes = new Map<string, Promise<void>>()
const queued = new Map<string, Map<string, RepoFile>>()

/** where cache files go (`null` = no disk cache) */
export function configureRepoMapCache(o: { dir: string | null }) {
  dir = o.dir ? path.resolve(o.dir) : null
}

export const repoMapCacheDir = () => dir

/** `~/.ode/cache/repo-map` under `home` */
export const defaultRepoMapCacheDir = (home: string) => path.join(home, '.ode', 'cache', 'repo-map')

export const repoMapCacheFile = (root: string, d = dir) => (d ? path.join(d, createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 20) + '.json') : null)

interface CacheDoc {
  format: number
  parser: number
  root: string
  savedAt: string
  files: RepoFile[]
}

const valid = (f: any): f is RepoFile =>
  f && typeof f.path === 'string' && typeof f.lang === 'string' && typeof f.mtimeMs === 'number' && typeof f.size === 'number' && Array.isArray(f.symbols) && Array.isArray(f.imports) && Array.isArray(f.idents)

/** cached parses of `root` (empty when off, missing, from another parser version or unreadable) */
export async function readRepoMapCache(root: string): Promise<Map<string, RepoFile>> {
  const out = new Map<string, RepoFile>()
  const file = repoMapCacheFile(root)
  if (!file) return out
  await writes.get(file)
  try {
    const st = await fsp.stat(file)
    if (st.size > MAX_BYTES) return out
    const doc = JSON.parse(await fsp.readFile(file, 'utf8')) as CacheDoc
    if (doc?.format !== FORMAT || doc.parser !== PARSER_VERSION || doc.root !== path.resolve(root) || !Array.isArray(doc.files)) return out
    for (const f of doc.files) if (valid(f)) out.set(f.path, f)
  } catch {
    /* missing or corrupt: start cold */
  }
  return out
}

/** Save the parses of `root` in the background (coalesced: one write in flight per repo, the latest state wins). */
export function writeRepoMapCache(root: string, files: Map<string, RepoFile>) {
  const file = repoMapCacheFile(root)
  if (!file) return
  queued.set(file, new Map(files))
  if (writes.has(file)) return
  const run = async () => {
    // BL-308: yield so the after-edit RepoMap (stat + rank) finishes before we JSON.stringify thousands of files
    await new Promise<void>((r) => setImmediate(r))
    while (queued.has(file)) {
      const snap = queued.get(file)!
      queued.delete(file)
      const doc: CacheDoc = { format: FORMAT, parser: PARSER_VERSION, root: path.resolve(root), savedAt: new Date().toISOString(), files: [...snap.values()] }
      const text = JSON.stringify(doc)
      if (text.length > MAX_BYTES) continue
      await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      await fsp.writeFile(tmp, text, { mode: 0o600 })
      await fsp.rename(tmp, file).catch(async (e) => {
        await fsp.rm(tmp, { force: true })
        throw e
      })
    }
    await prune(path.dirname(file))
  }
  const p = run()
    .catch(() => {
      /* a full or read-only disk only costs the warm start */
    })
    .finally(() => writes.delete(file))
  writes.set(file, p)
}

/** keep the newest MAX_ROOTS cache files (only files this module names) */
async function prune(d: string) {
  let names: string[]
  try {
    names = (await fsp.readdir(d)).filter((n) => NAME.test(n))
  } catch {
    return
  }
  if (names.length <= MAX_ROOTS) return
  const withTime = names.map((n) => ({ n, t: fs.statSync(path.join(d, n), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
  withTime.sort((a, b) => b.t - a.t)
  for (const { n } of withTime.slice(MAX_ROOTS)) await fsp.rm(path.join(d, n), { force: true })
}

/** wait for pending cache writes (tests, before exit) */
export async function flushRepoMapCache() {
  while (writes.size) await Promise.all([...writes.values()])
}

/** delete the cache file of `root` (or the whole cache folder's files) */
export async function dropRepoMapCache(root?: string) {
  await flushRepoMapCache()
  if (!dir) return
  if (root) {
    const f = repoMapCacheFile(root)
    if (f) await fsp.rm(f, { force: true })
    return
  }
  const names = await fsp.readdir(dir).catch(() => [] as string[])
  for (const n of names) if (NAME.test(n)) await fsp.rm(path.join(dir, n), { force: true })
}
