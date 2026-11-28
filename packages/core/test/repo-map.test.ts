import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { maskCode, langOf } from '../src/codeintel/lang'
import { extractSymbols } from '../src/codeintel/symbols'
import { extractImports } from '../src/codeintel/imports'
import { buildRepoMap, clearRepoMapCache, loadRepo, pageRank, renderRepoMap, isTestPath } from '../src/codeintel/repo-map'
import { configureRepoMapWorkers, sourceRepoMapWorker, stopRepoMapWorkers } from '../src/codeintel/parse-pool'
import { repoMapTool, builtinTools } from '../src/tools'
import { PermissionEngine } from '../src/permission/engine'

const names = (src: string, file: string) => extractSymbols(src, langOf(file)!, { file }).map((s) => `${s.kind}:${s.name}${s.exported ? '' : '-'}`)

let dir: string
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repomap-'))
  clearRepoMapCache()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('maskCode', () => {
  it('blanks comments and strings but keeps offsets', () => {
    const src = 'const a = "x { y" // } c\n/* class Fake { */ let b = `t ${a} {`\nconst r = /[{]/g\n'
    const m = maskCode(src, 'ts')
    expect(m.length).toBe(src.length)
    expect(m.split('\n').length).toBe(src.split('\n').length)
    expect(m).not.toContain('Fake')
    expect(m.replace(/[^{}]/g, '')).toBe('')
  })
  it('handles python triple quotes, rust lifetimes and raw strings', () => {
    expect(maskCode('x = """def f():\n  pass"""\ndef g(): pass', 'py')).not.toContain('def f')
    const rs = maskCode("fn a<'a>(s: &'a str) -> &'a str { r#\"}\"# }", 'rust')
    expect(rs.replace(/[^{}]/g, '')).toBe('{}')
  })
})

describe('extractSymbols', () => {
  it('TypeScript: exports, classes, methods, arrow consts; skips locals', () => {
    const src = [
      'export interface Opts { a: number }',
      'export function run(o: Opts): { ok: boolean } {',
      '  const inner = 1',
      '  return { ok: true }',
      '}',
      'export class Box<T> extends Base {',
      '  private items: T[] = []',
      '  add(x: T): void { this.items.push(x) }',
      '  static of<T>(x: T) { return new Box<T>() }',
      '}',
      'const helper = (s: string): number => s.length',
      'const notes = []',
      'export type Id = string',
      'export default function main() {}',
    ].join('\n')
    expect(names(src, 'a.ts')).toEqual(['interface:Opts', 'function:run', 'class:Box', 'method:add', 'method:of', 'function:helper-', 'type:Id', 'function:main'])
    const helper = extractSymbols(src, 'ts').find((s) => s.name === 'helper')!
    expect(helper.signature).toBe('const helper = (s: string): number')
    const run = extractSymbols(src, 'ts').find((s) => s.name === 'run')!
    expect([run.line, run.endLine]).toEqual([2, 5])
  })
  it('Python: classes, methods, functions, constants; private names', () => {
    const src = 'MAX = 3\nclass Cache(Base):\n    def get(self, k):\n        return 1\n\n    def _evict(self):\n        pass\n\nasync def fetch(url,\n          timeout=3):\n    pass\ndef _hidden(): pass\n'
    expect(names(src, 'a.py')).toEqual(['const:MAX', 'class:Cache', 'method:get', 'method:_evict-', 'function:fetch', 'function:_hidden-'])
    expect(extractSymbols(src, 'py').find((s) => s.name === 'fetch')!.signature).toBe('async def fetch(url, timeout=3)')
  })
  it('Go: funcs, methods, grouped types and consts', () => {
    const src = 'package srv\n\ntype (\n  Server struct{ n int }\n  opt func(*Server)\n)\n\nconst (\n  Version = "1"\n)\n\nfunc New() *Server { return nil }\n\nfunc (s *Server) Start() error {\n  return nil\n}\n'
    expect(names(src, 'a.go')).toEqual(['struct:Server', 'type:opt-', 'const:Version', 'function:New', 'method:Server.Start'])
  })
  it('Rust: structs, traits, impl blocks with methods', () => {
    const src = 'pub struct Pool { n: usize }\npub trait Run { fn run(&self); }\nimpl Run for Pool {\n    fn run(&self) {}\n}\nimpl Pool {\n    pub fn new() -> Self { Pool { n: 0 } }\n    fn grow(&mut self) {}\n}\nmacro_rules! log { () => {} }\n'
    const n = names(src, 'a.rs')
    expect(n).toContain('struct:Pool')
    expect(n).toContain('trait:Run')
    expect(n).toContain('method:new')
    expect(n).toContain('method:grow-')
    expect(n).toContain('macro:log')
  })
  it('Java and C++', () => {
    expect(names('package a;\npublic class Shop {\n  public Shop() {}\n  public int total(int x) { return x; }\n  private void log() {}\n}\n', 'Shop.java')).toEqual(['class:Shop', 'method:Shop', 'method:total', 'method:log-'])
    const cpp = '#define MAX 4\nnamespace eng {\nclass Engine {\n public:\n  void tick();\n};\nEngine::Engine(int n) : n_(n) {}\nvoid Engine::tick() { }\nstatic int helper() { return 1; }\n}\n'
    const n = names(cpp, 'e.cpp')
    expect(n).toContain('macro:MAX-') // file-local in a .cpp
    expect(n).toContain('class:Engine')
    expect(n.some((x) => x.startsWith('method:Engine::tick') || x.startsWith('function:Engine::tick'))).toBe(true)
    expect(n).toContain('function:helper-')
  })
})

describe('extractImports', () => {
  it('reads each language’s import forms', () => {
    const imp = (src: string, f: string) => extractImports(src, maskCode(src, langOf(f)!), langOf(f)!)
    expect(imp("import { a } from './a.js'\nexport * from '../b'\nconst c = require('c')\n// import x from 'no'\n", 'x.ts')).toEqual(['./a.js', '../b', 'c'])
    expect(imp('from .util import helper\nimport os, pkg.mod\n', 'x.py')).toEqual(expect.arrayContaining(['.util', 'os', 'pkg.mod']))
    expect(imp('import (\n  "fmt"\n  srv "example.com/app/srv"\n)\n', 'x.go')).toEqual(['fmt', 'example.com/app/srv'])
    expect(imp('#include "util.h"\n#include <vector>\n', 'x.c')).toEqual(expect.arrayContaining(['util.h']))
  })
})

describe('pageRank', () => {
  it('ranks the hub of a star highest and sums to ~1', () => {
    const out: Array<Array<[number, number]>> = [[[3, 1]], [[3, 1]], [[3, 1]], []]
    const r = pageRank(4, out)
    expect(r[3]).toBeGreaterThan(r[0]! * 2)
    expect([...r].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 3)
  })
})

const tsRepo = {
  'src/core/engine.ts': 'export class Engine {\n  start(): void {}\n}\nexport function makeEngine() { return new Engine() }\n',
  'src/core/util.ts': 'export function clamp(n: number) { return n }\n',
  'src/a.ts': "import { Engine } from './core/engine'\nimport { clamp } from './core/util'\nexport const a = () => new Engine()\n",
  'src/b.ts': "import { makeEngine } from './core/engine.js'\nexport function b() { return makeEngine() }\n",
  'src/c.ts': "import { Engine } from './core/engine'\nexport function c(e: Engine) { return e }\n",
  'src/leaf.ts': 'export function lonely() {}\n',
  'test/engine.test.ts': "import { Engine } from '../src/core/engine'\nconst now = 1\n",
  '.env': 'SECRET=1\n',
  'node_modules/x/index.js': 'export function vendored() {}\n',
}

describe('buildRepoMap', () => {
  it('ranks imported files first, skips secrets and vendored code, renders a budgeted map', async () => {
    write(tsRepo)
    const map = await buildRepoMap(dir)
    expect(map.scanned).toBe(7)
    expect(map.files[0]!.path).toBe('src/core/engine.ts')
    expect(map.files.find((f) => f.path === 'src/core/engine.ts')!.inbound).toBeGreaterThanOrEqual(3)
    expect(map.files.map((f) => f.path)).not.toContain('node_modules/x/index.js')
    // tests stay below the code they exercise
    expect(map.files.findIndex((f) => f.path === 'test/engine.test.ts')).toBeGreaterThan(map.files.findIndex((f) => f.path === 'src/core/util.ts'))
    const { text, shownFiles, tokens } = renderRepoMap(map, { maxTokens: 2000 })
    expect(text).toContain('src/core/engine.ts')
    expect(text).toMatch(/\s+1│ export class Engine/)
    expect(text).toMatch(/\s+2│ start\(\): void/)
    expect(shownFiles).toBe(7)
    expect(tokens).toBeLessThanOrEqual(2000)
    const tiny = renderRepoMap(map, { maxTokens: 256 })
    expect(tiny.tokens).toBeLessThanOrEqual(256)
  })

  it('keeps the budget on a large map and says what was left out', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 120; i++) files[`src/m${i}.ts`] = `import { f${(i + 1) % 120} } from './m${(i + 1) % 120}'\n` + Array.from({ length: 10 }, (_, k) => `export function f${k ? `${i}_${k}` : i}(x: number) { return x }`).join('\n') + '\n'
    write(files)
    const r = renderRepoMap(await buildRepoMap(dir), { maxTokens: 400 })
    expect(r.tokens).toBeLessThanOrEqual(400)
    expect(r.shownFiles).toBeLessThan(120)
    expect(r.text).toMatch(/more files not shown/)
    expect(r.text).toMatch(/\(6 of 10 declarations\)/)
  })

  it('reuses parses while files are unchanged and re-parses only what changed', async () => {
    write(tsRepo)
    const cold = await buildRepoMap(dir)
    expect(cold.parsed).toBe(7)
    const warm = await buildRepoMap(dir)
    expect(warm.parsed).toBe(0)
    const f = path.join(dir, 'src/leaf.ts')
    fs.writeFileSync(f, 'export function lonely() {}\nexport function friend() {}\n')
    fs.utimesSync(f, new Date(), new Date(Date.now() + 5000))
    const again = await buildRepoMap(dir)
    expect(again.parsed).toBe(1)
    expect(renderRepoMap(again).text).toContain('friend()')
  })

  it('BL-308: one-file edit keeps the graph (no worker re-link) and still surfaces new symbols', async () => {
    write(tsRepo)
    let loader: string | undefined
    try { loader = import.meta.resolve('tsx') } catch { /* no tsx */ }
    if (loader) configureRepoMapWorkers(sourceRepoMapWorker(loader))
    try {
      await buildRepoMap(dir)
      await buildRepoMap(dir)
      const f = path.join(dir, 'src/leaf.ts')
      fs.writeFileSync(f, 'export function lonely() {}\nexport function friend() {}\n')
      fs.utimesSync(f, new Date(), new Date(Date.now() + 5000))
      const loaded = await loadRepo(dir)
      expect(loaded.parsed).toBe(1)
      expect(loaded.smallEdit).toBe(true)
      expect(loaded.linked?.worker).toBe(false)
      const again = await buildRepoMap(dir)
      expect(again.parsed).toBe(0) // second call: ranks/graph reused, parse cache hit
      expect(renderRepoMap(again).text).toContain('friend()')
    } finally {
      await stopRepoMapWorkers()
      configureRepoMapWorkers(null)
    }
  })


  it('focus pulls a leaf file or symbol to the top', async () => {
    write(tsRepo)
    expect((await buildRepoMap(dir, { focus: ['src/leaf.ts'] })).files[0]!.path).toBe('src/leaf.ts')
    expect((await buildRepoMap(dir, { focus: ['leaf.ts'] })).files[0]!.path).toBe('src/leaf.ts')
    expect((await buildRepoMap(dir, { focus: ['lonely'] })).files[0]!.path).toBe('src/leaf.ts')
    expect((await buildRepoMap(dir, { focus: ['src/core'] })).files.slice(0, 2).map((f) => f.path).sort()).toEqual(['src/core/engine.ts', 'src/core/util.ts'])
  })

  it('links Python, Go and Rust modules', async () => {
    write({
      'py/pkg/__init__.py': '',
      'py/pkg/store.py': 'class Store:\n    pass\n',
      'py/app.py': 'from pkg.store import Store\n',
      'py/cli.py': 'from .pkg import store\n',
      'go.mod': 'module example.com/app\n',
      'srv/srv.go': 'package srv\nfunc New() int { return 1 }\n',
      'cmd/main.go': 'package main\nimport "example.com/app/srv"\nfunc main() { srv.New() }\n',
      'rs/src/lib.rs': 'mod pool;\npub use pool::Pool;\n',
      'rs/src/pool.rs': 'pub struct Pool;\n',
    })
    const map = await buildRepoMap(dir)
    const inbound = Object.fromEntries(map.files.map((f) => [f.path, f.inbound]))
    expect(inbound['py/pkg/store.py']).toBeGreaterThanOrEqual(1)
    expect(inbound['srv/srv.go']).toBeGreaterThanOrEqual(1)
    expect(inbound['rs/src/pool.rs']).toBeGreaterThanOrEqual(1)
    expect(map.languages).toMatchObject({ py: 4, go: 2, rust: 2 })
  })

  it('skips oversize files and caps the file count', async () => {
    write({ 'big.ts': 'export const X = 1\n' + '//'.padEnd(400 * 1024, 'x') + '\n', 'a.ts': 'export function a() {}\n', 'b.ts': 'export function b() {}\n' })
    const map = await buildRepoMap(dir, { maxFiles: 1 })
    expect(map.scanned).toBe(1)
    expect(map.truncated).toBe(true)
    expect(map.skipped).toBeGreaterThanOrEqual(1)
  })

  it('stops when aborted', async () => {
    write(tsRepo)
    const ac = new AbortController()
    ac.abort()
    await expect(buildRepoMap(dir, { signal: ac.signal })).rejects.toThrow()
  })

  it('isTestPath', () => {
    expect(['test/a.ts', 'src/a.test.ts', 'x/b.spec.js', 'pkg/srv_test.go', 'tests/test_x.py', 'src/__tests__/a.ts'].every(isTestPath)).toBe(true)
    expect(['src/testing.ts', 'src/latest.ts', 'contest/a.ts'].some(isTestPath)).toBe(false)
  })
})

describe('benchmark', () => {
  it('maps a 2,000-file repo within budget (cold < 3s, warm < 200ms, with slack for a loaded CI box)', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 2000; i++) {
      const dirN = `pkg${i % 40}`
      const imports = [1, 7, 31].map((d) => (i + d) % 2000).map((j) => `import { fn${j}, Type${j} } from '../pkg${j % 40}/mod${j}'`).join('\n')
      const body = Array.from({ length: 12 }, (_, k) => `export function fn${i}${k ? `_${k}` : ''}(a: number, b: string): Type${i} {\n  // comment { with braces }\n  const s = "str } {"\n  return { a, b: \`\${b} {\` } as Type${i}\n}`).join('\n')
      files[`src/${dirN}/mod${i}.ts`] = `${imports}\nexport interface Type${i} { a: number; b: string }\nexport class Klass${i} {\n  method(x: number) { return x }\n}\n${body}\n`
    }
    write(files)
    const cold = await buildRepoMap(dir)
    expect(cold.scanned).toBe(2000)
    const warm = await buildRepoMap(dir)
    expect(warm.parsed).toBe(0)
    const t = performance.now()
    const text = renderRepoMap(warm).text
    const renderMs = performance.now() - t
    expect(text.length).toBeGreaterThan(100)
    console.log(`[repo-map bench] 2000 files: cold ${cold.ms}ms, warm ${warm.ms}ms (+render ${renderMs.toFixed(1)}ms), edges ${cold.edges}`)
    expect(cold.ms).toBeLessThan(3000 * 2)
    expect(warm.ms + renderMs).toBeLessThan(200 * 2)
  }, 30_000)
})

describe('RepoMap tool', () => {
  it('is a built-in read tool covered by Read rules', async () => {
    expect(builtinTools().map((t) => t.name)).toContain('RepoMap')
    write(tsRepo)
    const ctx = { cwd: dir, readFiles: new Set<string>() } as any
    const r = await repoMapTool.execute({ focus: ['src/c.ts'], max_tokens: 1000 }, ctx)
    expect(r.isError).toBeFalsy()
    expect(r.output).toMatch(/^Repo map of repomap-\w+ — 7 source files/)
    expect(r.output.indexOf('src/c.ts')).toBeLessThan(r.output.indexOf('src/b.ts'))
    expect((await repoMapTool.execute({ path: 'src/a.ts' }, ctx)).isError).toBe(true)
    expect((await repoMapTool.execute({ path: 'nope' }, ctx)).isError).toBe(true)
    const subject = repoMapTool.subject({ path: 'src' }, ctx)
    expect(subject).toMatchObject({ tool: 'RepoMap', kind: 'read', paths: [path.join(dir, 'src')] })
    const eng = new PermissionEngine({ mode: 'default', cwd: dir, rules: { allow: [], ask: [], deny: [`Read(${path.join(dir, 'src')}/**)`] } } as any)
    expect(eng.evaluate(subject).decision).toBe('deny')
  })
})
