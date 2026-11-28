import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoMap, clearRepoMapCache, renderRepoMap, loadRepo, repoMapMaxFiles, REPO_MAP_MAX_FILES_RANGE } from '../src/codeintel/repo-map'
import { configureRepoMapWorkers, repoMapWorkerStatus, sourceRepoMapWorker, stopRepoMapWorkers, useGraphWorker, graphInWorker, rankInWorker } from '../src/codeintel/parse-pool'
import { buildGraph, graphInput, packGraph, unpackGraph, pageRank, pageRankCsr, toCsr, runGraphJob } from '../src/codeintel/graph'
import { isSecretFile } from '../src/permission/engine'

let dir: string
const loader = () => import.meta.resolve('tsx')
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
/** chain of modules plus cross references (so the graph has import and reference edges) */
const many = (n: number) => {
  const files: Record<string, string> = {}
  for (let i = 0; i < n; i++) {
    const ref = i > 3 ? `\nexport const use${i} = () => new Widget${i % 4}()` : `\nexport class Widget${i} { go() { return ${i} } }`
    files[`pkg/m${i}.ts`] = `${i ? `import { f${i - 1} } from './m${i - 1}'\n` : ''}export function f${i}(x: number) { return ${i ? `f${i - 1}(x) + ` : ''}${i} }${ref}\n`
  }
  write(files)
}
const workers = (graphThreshold: number) => configureRepoMapWorkers({ ...sourceRepoMapWorker(loader())!, size: 2, threshold: 1_000_000, graphThreshold })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-graph-'))
  clearRepoMapCache()
})
afterEach(async () => {
  configureRepoMapWorkers(null)
  await stopRepoMapWorkers()
  clearRepoMapCache()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('code graph in a worker thread (BL-070c)', () => {
  it('pack/unpack round-trips a graph exactly', async () => {
    many(40)
    const r = await loadRepo(dir)
    const g = r.graph
    const back = await unpackGraph(packGraph(g), async () => {})
    expect(back.paths).toEqual(g.paths)
    expect(back.out).toEqual(g.out)
    expect(back.imports).toEqual(g.imports)
    expect(back.inbound).toEqual(g.inbound)
    expect([...back.refs.entries()]).toEqual([...g.refs.entries()])
    expect(back.edges).toBe(g.edges)
    expect(back.key).toBe(g.key)
  })

  it('CSR PageRank equals the array PageRank, with and without personalisation', async () => {
    many(60)
    const g = (await loadRepo(dir)).graph
    const n = g.paths.length
    const p = new Float64Array(n)
    p[3] = 1
    expect([...pageRankCsr(n, toCsr(g.out))]).toEqual([...pageRank(n, g.out)])
    expect([...pageRankCsr(n, toCsr(g.out), p)]).toEqual([...pageRank(n, g.out, p)])
  })

  it('graph input is cached per file object and links the same graph as before', async () => {
    many(30)
    const r = await loadRepo(dir)
    const input = await graphInput(r.files, { packages: new Map(), goModules: [] }, 'k')
    const again = await graphInput(r.files, { packages: new Map(), goModules: [] }, 'k')
    expect(again.idents[5]).toBe(input.idents[5])
    const g = buildGraph(input)
    expect(g.paths).toEqual(r.graph.paths)
    expect(g.edges).toBe(r.graph.edges)
  })

  it('worker job: rank for an unknown graph reports missing, then works once edges are sent', async () => {
    many(20)
    const g = (await loadRepo(dir)).graph
    const n = g.paths.length
    expect(runGraphJob({ id: 1, type: 'rank', key: 'other', n })).toMatchObject({ type: 'rank', missing: true })
    const r = runGraphJob({ id: 2, type: 'rank', key: 'other', n, edges: toCsr(g.out) })
    expect(r.type === 'rank' && [...r.ranks!]).toEqual([...pageRank(n, g.out)])
    // the thread now holds those edges: no need to send them again
    const r2 = runGraphJob({ id: 3, type: 'rank', key: 'other', n })
    expect(r2.type === 'rank' && r2.ranks!.length).toBe(n)
  })

  it('links and ranks in a worker above the threshold, with the same map as inline', async () => {
    many(150)
    const inline = await buildRepoMap(dir, { focus: ['pkg/m7.ts'] })
    expect((await loadRepo(dir)).linked).toBeUndefined() // reused, unchanged
    clearRepoMapCache()
    expect(useGraphWorker(150)).toBe(false)
    workers(100)
    expect(useGraphWorker(99)).toBe(false)
    expect(useGraphWorker(150)).toBe(true)
    const loaded = await loadRepo(dir)
    expect(loaded.linked?.worker).toBe(true)
    const via = await buildRepoMap(dir, { focus: ['pkg/m7.ts'] })
    expect(renderRepoMap(via, { maxTokens: 4000 }).text).toBe(renderRepoMap(inline, { maxTokens: 4000 }).text)
    const st = repoMapWorkerStatus()
    expect(st.graphs).toBe(1)
    expect(st.ranks).toBeGreaterThanOrEqual(1)
    expect(st.parsedFiles).toBe(0) // parse threshold not reached: parsing stayed inline
  })

  it('records the link step in the build record', async () => {
    many(120)
    workers(100)
    const r = await loadRepo(dir)
    expect(r.linked).toEqual({ ms: expect.any(Number), worker: true })
    clearRepoMapCache()
    configureRepoMapWorkers(null)
    const r2 = await loadRepo(dir)
    expect(r2.linked?.worker).toBe(false)
  })

  it('a ranking after the worker restarted resends the edges', async () => {
    many(120)
    workers(100)
    const g = (await loadRepo(dir)).graph
    await stopRepoMapWorkers()
    const ranks = await rankInWorker(g, g.paths.length, undefined)
    expect([...ranks!]).toEqual([...pageRank(g.paths.length, g.out)])
  })

  it('falls back to linking inline when the worker cannot start or crashes', async () => {
    many(120)
    configureRepoMapWorkers({ url: path.join(dir, 'missing-worker.mjs'), threshold: 1_000_000, graphThreshold: 100 })
    const a = await loadRepo(dir)
    expect(a.linked?.worker).toBe(false)
    expect(a.graph.edges).toBeGreaterThan(0)
    clearRepoMapCache()
    await stopRepoMapWorkers()
    const bad = path.join(dir, 'bad-worker.mjs')
    fs.writeFileSync(bad, "import { parentPort } from 'node:worker_threads'\nparentPort.on('message', () => process.exit(3))\n")
    configureRepoMapWorkers({ url: bad, threshold: 1_000_000, graphThreshold: 100 })
    const b = await loadRepo(dir)
    expect(b.linked?.worker).toBe(false)
    expect(b.graph.edges).toBe(a.graph.edges)
    expect((await buildRepoMap(dir)).files.length).toBeGreaterThan(0)
  })

  it('abort while the worker links rejects', async () => {
    many(120)
    workers(100)
    const r = await loadRepo(dir)
    const input = await graphInput(r.files, { packages: new Map(), goModules: [] }, 'x')
    const ac = new AbortController()
    const p = graphInWorker(input, ac.signal)
    ac.abort()
    await expect(p).rejects.toThrow('aborted')
  })

  it('file cap: ODE_REPO_MAP_MAX_FILES, clamped', () => {
    expect(repoMapMaxFiles({})).toBe(3000)
    expect(repoMapMaxFiles({ ODE_REPO_MAP_MAX_FILES: '20000' })).toBe(20000)
    expect(repoMapMaxFiles({ ODE_REPO_MAP_MAX_FILES: '5' })).toBe(REPO_MAP_MAX_FILES_RANGE.min)
    expect(repoMapMaxFiles({ ODE_REPO_MAP_MAX_FILES: '9999999' })).toBe(REPO_MAP_MAX_FILES_RANGE.max)
    expect(repoMapMaxFiles({ ODE_REPO_MAP_MAX_FILES: 'lots' })).toBe(3000)
  })

  it('isSecretFile still matches the same names (regexes compiled once)', () => {
    expect(isSecretFile('a/.env')).toBe(true)
    expect(isSecretFile('a/.env.local')).toBe(true)
    expect(isSecretFile('src/app.ts')).toBe(false)
  })

  it('ranking a big repo stays fast (no quadratic sort)', async () => {
    many(3000)
    await loadRepo(dir, { maxFiles: 5000 })
    const t = performance.now()
    const m = await buildRepoMap(dir, { maxFiles: 5000, focus: ['pkg/m10.ts'] })
    expect(m.files.length).toBeGreaterThan(0)
    expect(performance.now() - t).toBeLessThan(3000)
  }, 60_000)
})
