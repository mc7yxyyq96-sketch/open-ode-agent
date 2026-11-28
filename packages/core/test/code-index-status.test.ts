import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoMap, clearRepoMapCache, loadRepo, repoMapMemory, repoMapRoots } from '../src/codeintel/repo-map'
import { configureRepoMapCache, flushRepoMapCache, repoMapCacheFile } from '../src/codeintel/disk-cache'
import { clearCodeIndex, codeIndexStatus, rebuildCodeIndex } from '../src/codeintel/index-status'
import * as core from '../src'

let dir: string
let dir2: string
let cacheDir: string
function write(root: string, files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), c)
  }
}
const repo = (root: string) =>
  write(root, {
    'src/money.ts': 'export interface Money { cents: number }\nexport function add(a: Money, b: Money): Money { return { cents: a.cents + b.cents } }\n',
    'src/cart.ts': "import { add, type Money } from './money'\nexport class Cart { total(): Money { return add({ cents: 1 }, { cents: 2 }) } }\n",
    'src/app.ts': "import { Cart } from './cart'\nexport function main() { return new Cart().total() }\n",
    'tools/report.py': 'def report(rows):\n    return len(rows)\n',
  })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeindex-'))
  dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'codeindex2-'))
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeindex-cache-'))
  clearRepoMapCache()
})
afterEach(async () => {
  await flushRepoMapCache()
  configureRepoMapCache({ dir: null })
  clearRepoMapCache()
  for (const d of [dir, dir2, cacheDir]) fs.rmSync(d, { recursive: true, force: true })
})

describe('code index status (BL-070c)', () => {
  it('is exported from @ode/core', () => {
    expect(typeof core.codeIndexStatus).toBe('function')
    expect(typeof core.rebuildCodeIndex).toBe('function')
    expect(typeof core.clearCodeIndex).toBe('function')
  })

  it('says “not loaded” before any tool used the folder, without parsing anything', async () => {
    repo(dir)
    const s = await codeIndexStatus(dir)
    expect(s.root).toBe(path.resolve(dir))
    expect(s.memory).toEqual({ loaded: false, files: 0 })
    expect(s.disk).toEqual({ on: false, exists: false, bytes: 0 })
    expect(s.cache).toEqual({ folders: 0, bytes: 0 })
    expect(s.rebuilding).toBe(false)
    expect(s.limits.maxFiles).toBe(3000)
    expect(repoMapMemory(dir)).toBeUndefined()
  })

  it('records the last build: files, languages, declarations, links, parsed vs cached', async () => {
    repo(dir)
    await buildRepoMap(dir)
    let s = await codeIndexStatus(dir)
    expect(s.memory.loaded).toBe(true)
    expect(s.memory.files).toBe(4)
    const b = s.memory.build!
    expect(b.files).toBe(4)
    expect(b.parsed).toBe(4)
    expect(b.languages).toEqual({ ts: 3, py: 1 })
    expect(b.declarations).toBeGreaterThanOrEqual(5)
    expect(b.edges).toBeGreaterThan(0)
    expect(b.excluded).toBe(0)
    expect(Date.parse(b.at)).toBeGreaterThan(Date.now() - 60_000)
    // second load is all from memory
    await buildRepoMap(dir)
    s = await codeIndexStatus(dir)
    expect(s.memory.build!.parsed).toBe(0)
    expect(repoMapRoots()).toContain(path.resolve(dir))
  })

  it('counts files left out by deny rules', async () => {
    repo(dir)
    await loadRepo(dir, { exclude: (f) => f.startsWith('tools/') })
    const b = (await codeIndexStatus(dir)).memory.build!
    expect(b.files).toBe(3)
    expect(b.excluded).toBe(1)
  })

  it('shows the cache file and the whole cache folder when the disk cache is on', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo(dir)
    write(dir2, { 'a.go': 'package a\n\nfunc A() int { return 1 }\n' })
    await buildRepoMap(dir)
    await buildRepoMap(dir2)
    const s = await codeIndexStatus(dir)
    expect(s.disk.on).toBe(true)
    expect(s.disk.file).toBe(repoMapCacheFile(dir))
    expect(s.disk.exists).toBe(true)
    expect(s.disk.bytes).toBeGreaterThan(100)
    expect(Date.parse(s.disk.savedAt!)).toBeGreaterThan(0)
    expect(s.cache.dir).toBe(path.resolve(cacheDir))
    expect(s.cache.folders).toBe(2)
    expect(s.cache.bytes).toBeGreaterThan(s.disk.bytes)
  })

  it('rebuild forgets memory + disk and parses everything again', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo(dir)
    await buildRepoMap(dir)
    await buildRepoMap(dir)
    expect((await codeIndexStatus(dir)).memory.build!.parsed).toBe(0)
    const [a, b] = await Promise.all([rebuildCodeIndex(dir), rebuildCodeIndex(dir)])
    expect(a).toEqual(b)
    expect(a.memory.build!.parsed).toBe(4)
    expect(a.memory.build!.fromDisk).toBe(0)
    expect(a.disk.exists).toBe(true)
    expect(a.rebuilding).toBe(false)
  })

  it('clear drops one folder (memory + its file) and leaves others and code alone', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo(dir)
    write(dir2, { 'a.go': 'package a\n\nfunc A() int { return 1 }\n' })
    await buildRepoMap(dir)
    await buildRepoMap(dir2)
    await flushRepoMapCache()
    fs.writeFileSync(path.join(cacheDir, 'notes.txt'), 'not ours')
    const r = await clearCodeIndex(dir)
    expect(r.files).toBe(1)
    expect(r.bytes).toBeGreaterThan(0)
    const s = await codeIndexStatus(dir)
    expect(s.memory.loaded).toBe(false)
    expect(s.disk.exists).toBe(false)
    expect(s.cache.folders).toBe(1)
    expect((await codeIndexStatus(dir2)).memory.loaded).toBe(true)
    expect(fs.existsSync(path.join(dir, 'src/money.ts'))).toBe(true)
    // clearing again: nothing to do
    expect(await clearCodeIndex(dir)).toEqual({ files: 0, bytes: 0 })
  })

  it('clear all drops every cached folder but only its own files', async () => {
    configureRepoMapCache({ dir: cacheDir })
    repo(dir)
    write(dir2, { 'a.go': 'package a\n\nfunc A() int { return 1 }\n' })
    await buildRepoMap(dir)
    await buildRepoMap(dir2)
    fs.writeFileSync(path.join(cacheDir, 'notes.txt'), 'not ours')
    const r = await clearCodeIndex()
    expect(r.files).toBe(2)
    expect(repoMapRoots()).toEqual([])
    expect(fs.readdirSync(cacheDir)).toEqual(['notes.txt'])
    const after = await buildRepoMap(dir)
    expect(after.parsed).toBe(4)
  })

  it('works with the disk cache off', async () => {
    repo(dir)
    await buildRepoMap(dir)
    expect(await clearCodeIndex(dir)).toEqual({ files: 0, bytes: 0 })
    expect(await clearCodeIndex()).toEqual({ files: 0, bytes: 0 })
    expect((await codeIndexStatus(dir)).memory.loaded).toBe(false)
  })
})
