import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoMap, clearRepoMapCache, renderRepoMap, loadRepo } from '../src/codeintel/repo-map'
import { configureRepoMapCache, flushRepoMapCache, repoMapCacheFile, readRepoMapCache, dropRepoMapCache } from '../src/codeintel/disk-cache'
import { configureRepoMapWorkers, repoMapWorkerStatus, sourceRepoMapWorker, stopRepoMapWorkers, repoMapEnvOff } from '../src/codeintel/parse-pool'
import { runParseJob } from '../src/codeintel/parse'

let dir: string
let cacheDir: string
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
const repo = () =>
  write({
    'src/money.ts': 'export interface Money { cents: number }\nexport function add(a: Money, b: Money): Money { return { cents: a.cents + b.cents } }\n',
    'src/cart.ts': "import { add, type Money } from './money'\nexport class Cart { total(): Money { return add({ cents: 1 }, { cents: 2 }) } }\n",
    'src/app.ts': "import { Cart } from './cart'\nexport function main() { return new Cart().total() }\n",
    'tools/report.py': 'def report(rows):\n    return len(rows)\n',
  })
/** a bigger generated repo so worker jobs pass the threshold */
const many = (n: number) => {
  const files: Record<string, string> = {}
  for (let i = 0; i < n; i++) files[`pkg/m${i}.ts`] = `${i ? `import { f${i - 1} } from './m${i - 1}'\n` : ''}export function f${i}(x: number) { return ${i ? `f${i - 1}(x) + ` : ''}${i} }\nexport class C${i} { run() { return f${i}(1) } }\n`
  write(files)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repomap-disk-'))
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repomap-cache-'))
  clearRepoMapCache()
})
afterEach(async () => {
  await flushRepoMapCache()
  configureRepoMapCache({ dir: null })
  configureRepoMapWorkers(null)
  await stopRepoMapWorkers()
  clearRepoMapCache()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(cacheDir, { recursive: true, force: true })
})

describe('RepoMap disk cache (BL-070b)', () => {
  it('writes nothing while off', async () => {
    repo()
    const m = await buildRepoMap(dir)
    await flushRepoMapCache()
    expect(m.parsed).toBe(4)
    expect(m.fromDisk).toBe(0)
    expect(repoMapCacheFile(dir)).toBeNull()
    expect(fs.readdirSync(cacheDir)).toEqual([])
  })

  it('a restarted process starts warm from disk, and re-parses only changed files', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo()
    const cold = await buildRepoMap(dir)
    await flushRepoMapCache()
    expect(cold.parsed).toBe(4)
    const file = repoMapCacheFile(dir)!
    expect(fs.existsSync(file)).toBe(true)
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(cacheDir).filter((n) => n.endsWith('.tmp'))).toEqual([])

    clearRepoMapCache() // = new process
    const warm = await buildRepoMap(dir)
    expect(warm.parsed).toBe(0)
    expect(warm.fromDisk).toBe(4)
    expect(renderRepoMap(warm).text).toBe(renderRepoMap(cold).text)

    // in the same process the entries are memory hits, not disk hits
    const again = await buildRepoMap(dir)
    expect(again.fromDisk).toBe(0)
    expect(again.parsed).toBe(0)

    clearRepoMapCache()
    write({ 'src/app.ts': "import { Cart } from './cart'\nexport function main() { return new Cart().total() }\nexport function second() { return 2 }\n" })
    fs.rmSync(path.join(dir, 'tools/report.py'))
    const changed = await buildRepoMap(dir)
    expect(changed.parsed).toBe(1)
    expect(changed.fromDisk).toBe(2)
    expect(renderRepoMap(changed).text).toContain('second')
    await flushRepoMapCache()
    const onDisk = await readRepoMapCache(dir)
    expect([...onDisk.keys()].sort()).toEqual(['src/app.ts', 'src/cart.ts', 'src/money.ts'])
    expect(onDisk.get('src/app.ts')!.symbols.map((s) => s.name)).toContain('second')
  })

  it('ignores a corrupt file, another parser version, or a cache written for another folder', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo()
    await buildRepoMap(dir)
    await flushRepoMapCache()
    const file = repoMapCacheFile(dir)!
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))

    fs.writeFileSync(file, JSON.stringify({ ...doc, parser: doc.parser + 1 }))
    clearRepoMapCache()
    expect((await buildRepoMap(dir)).parsed).toBe(4)
    await flushRepoMapCache()

    fs.writeFileSync(file, JSON.stringify({ ...doc, root: '/somewhere/else' }))
    clearRepoMapCache()
    expect((await buildRepoMap(dir)).fromDisk).toBe(0)
    await flushRepoMapCache()

    fs.writeFileSync(file, '{"format":1,"parser":')
    clearRepoMapCache()
    const m = await buildRepoMap(dir)
    expect(m.parsed).toBe(4)
    expect(m.scanned).toBe(4)
  })

  it('a stale entry (mtime changed) is re-parsed, not trusted', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo()
    await buildRepoMap(dir)
    await flushRepoMapCache()
    clearRepoMapCache()
    const f = path.join(dir, 'src/money.ts')
    const t = new Date(Date.now() + 5000)
    fs.writeFileSync(f, 'export interface Money { cents: number }\nexport function sub(a: Money, b: Money): Money { return a }\n'.padEnd(fs.statSync(f).size, ' '))
    fs.utimesSync(f, t, t)
    const m = await buildRepoMap(dir)
    expect(m.parsed).toBe(1)
    expect(renderRepoMap(m).text).toContain('sub(')
  })

  it('denied files stay out of the map but the cache is shared by all tools', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo()
    const r = await loadRepo(dir, { exclude: (f) => f.startsWith('tools/') })
    expect(r.files.map((f) => f.path)).not.toContain('tools/report.py')
    await flushRepoMapCache()
    clearRepoMapCache()
    const all = await buildRepoMap(dir)
    expect(all.scanned).toBe(3 + 1)
    expect(all.fromDisk).toBe(3)
  })

  it('keeps the newest 40 repos and only touches its own files', async () => {
    configureRepoMapCache({ dir: cacheDir })
    fs.writeFileSync(path.join(cacheDir, 'notes.txt'), 'keep me')
    const old = Date.now() / 1000 - 3600
    for (let i = 0; i < 41; i++) {
      const f = path.join(cacheDir, `${String(i).padStart(20, '0')}.json`)
      fs.writeFileSync(f, '{}')
      fs.utimesSync(f, old + i, old + i)
    }
    repo()
    await buildRepoMap(dir)
    await flushRepoMapCache()
    const names = fs.readdirSync(cacheDir)
    expect(names).toContain('notes.txt')
    expect(names.filter((n) => n.endsWith('.json'))).toHaveLength(40)
    expect(names).toContain(path.basename(repoMapCacheFile(dir)!))
    expect(names).not.toContain(`${'0'.repeat(20)}.json`)
    expect(names).not.toContain(`${'1'.padStart(20, '0')}.json`)
    await dropRepoMapCache(dir)
    expect(fs.existsSync(repoMapCacheFile(dir)!)).toBe(false)
    expect(fs.readdirSync(cacheDir)).toContain('notes.txt')
  })

  it('env switches', () => {
    expect(repoMapEnvOff('ODE_REPO_MAP_CACHE', { ODE_REPO_MAP_CACHE: '0' })).toBe(true)
    expect(repoMapEnvOff('ODE_REPO_MAP_WORKER', { ODE_REPO_MAP_WORKER: 'off' })).toBe(true)
    expect(repoMapEnvOff('ODE_REPO_MAP_WORKER', {})).toBe(false)
    expect(repoMapEnvOff('ODE_REPO_MAP_CACHE', { ODE_REPO_MAP_CACHE: '1' })).toBe(false)
  })
})

describe('RepoMap parse workers (BL-070b)', () => {
  const loader = () => import.meta.resolve('tsx')

  it('parse job: one entry per item, null for unreadable files', async () => {
    repo()
    const r = await runParseJob({ id: 7, root: dir, items: [{ rel: 'src/money.ts', lang: 'ts', mtimeMs: 1, size: 2 }, { rel: 'nope.ts', lang: 'ts', mtimeMs: 1, size: 2 }] })
    expect(r.id).toBe(7)
    expect(r.files[0]!.symbols.map((s) => s.name)).toEqual(['Money', 'add'])
    expect(r.files[1]).toBeNull()
  })

  it('parses in worker threads with the same result as inline', async () => {
    many(120)
    const inline = await buildRepoMap(dir)
    expect(inline.worker).toBe(false)
    clearRepoMapCache()
    const cfg = sourceRepoMapWorker(loader())
    expect(cfg).not.toBeNull()
    configureRepoMapWorkers({ ...cfg!, size: 2, threshold: 50 })
    const viaWorkers = await buildRepoMap(dir)
    expect(viaWorkers.worker).toBe(true)
    expect(viaWorkers.parsed).toBe(120)
    expect(renderRepoMap(viaWorkers, { maxTokens: 4000 }).text).toBe(renderRepoMap(inline, { maxTokens: 4000 }).text)
    const st = repoMapWorkerStatus()
    expect(st.running).toBe(2)
    expect(st.parsedFiles).toBe(120)
    expect(st.failed).toBeUndefined()
    // small re-parses stay inline
    write({ 'pkg/m3.ts': 'export function f3() { return 3 }\n' })
    const small = await buildRepoMap(dir)
    expect(small.parsed).toBe(1)
    expect(small.worker).toBe(false)
  }, 30_000)

  it('the main thread stays responsive while workers parse', async () => {
    many(600)
    configureRepoMapWorkers({ ...sourceRepoMapWorker(loader())!, size: 2, threshold: 1 })
    let ticks = 0
    const timer = setInterval(() => ticks++, 5)
    const m = await buildRepoMap(dir)
    clearInterval(timer)
    expect(m.worker).toBe(true)
    expect(ticks).toBeGreaterThan(0)
  }, 30_000)

  it('falls back to inline parsing when the worker cannot start', async () => {
    repo()
    configureRepoMapWorkers({ url: path.join(dir, 'missing-worker.mjs'), threshold: 1 })
    const m = await buildRepoMap(dir)
    expect(m.worker).toBe(false)
    expect(m.parsed).toBe(4)
    expect(repoMapWorkerStatus().failed).toMatch(/worker/)
    // later builds skip the broken pool right away
    clearRepoMapCache()
    expect((await buildRepoMap(dir)).parsed).toBe(4)
  })

  it('a crashing worker falls back too', async () => {
    repo()
    const bad = path.join(cacheDir, 'crash.mjs')
    fs.writeFileSync(bad, "import { parentPort } from 'node:worker_threads'\nparentPort.on('message', () => process.exit(3))\n")
    configureRepoMapWorkers({ url: bad, threshold: 1, size: 1 })
    const m = await buildRepoMap(dir)
    expect(m.worker).toBe(false)
    expect(m.scanned).toBe(4)
    expect(repoMapWorkerStatus().failed).toMatch(/exited \(3\)/)
  })

  it('abort while workers parse rejects', async () => {
    many(200)
    configureRepoMapWorkers({ ...sourceRepoMapWorker(loader())!, size: 1, threshold: 1 })
    const ac = new AbortController()
    const p = buildRepoMap(dir, { signal: ac.signal })
    setTimeout(() => ac.abort(), 1)
    await expect(p).rejects.toThrow(/aborted/)
  }, 30_000)
})
