// BL-070c: optional tree-sitter declaration parser (ODE_REPO_MAP_PARSER=tree-sitter). Same CodeSymbol shape as
// the built-in scanner; the scanner stays the default and the fallback (no runtime/grammar, or syntax errors).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { langOf, maskCode } from '../src/codeintel/lang'
import { extractSymbols } from '../src/codeintel/symbols'
import { repoMapParser, prepareTreeSitter, resetTreeSitter, treeSitterStatus, treeSitterSymbols } from '../src/codeintel/treesitter'
import { declarationsOf, runParseJob } from '../src/codeintel/parse'
import { activeRepoMapParser, buildRepoMap, clearRepoMapCache, loadRepo } from '../src/codeintel/repo-map'
import { configureRepoMapCache, flushRepoMapCache } from '../src/codeintel/disk-cache'
import { configureRepoMapWorkers, sourceRepoMapWorker, stopRepoMapWorkers } from '../src/codeintel/parse-pool'
import { codeIndexParserStatus, codeIndexStatus } from '../src/codeintel/index-status'
import { outlineFile } from '../src/codeintel/navigate'

const ts = async (src: string, file: string) => {
  const lang = langOf(file)!
  await prepareTreeSitter([{ lang, rel: file }])
  return treeSitterSymbols(src, lang, file)!
}
const names = (syms: Array<{ kind: string; name: string; exported: boolean; parent?: string }>) => syms.map((s) => `${s.kind}:${s.name}${s.exported ? '' : '-'}`)
const scan = (src: string, file: string) => names(extractSymbols(src, langOf(file)!, { file }))

let dir: string
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'treesitter-'))
  clearRepoMapCache()
  resetTreeSitter()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  resetTreeSitter()
  await flushRepoMapCache()
  configureRepoMapCache({ dir: null })
  configureRepoMapWorkers(null)
  await stopRepoMapWorkers()
  clearRepoMapCache()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('switch', () => {
  it('ODE_REPO_MAP_PARSER picks tree-sitter; anything else is the scanner', () => {
    expect(repoMapParser({})).toBe('scanner')
    expect(repoMapParser({ ODE_REPO_MAP_PARSER: 'tree-sitter' })).toBe('tree-sitter')
    expect(repoMapParser({ ODE_REPO_MAP_PARSER: ' TreeSitter ' })).toBe('tree-sitter')
    expect(repoMapParser({ ODE_REPO_MAP_PARSER: 'ts' })).toBe('tree-sitter')
    expect(repoMapParser({ ODE_REPO_MAP_PARSER: 'scanner' })).toBe('scanner')
    expect(repoMapParser({ ODE_REPO_MAP_PARSER: 'nope' })).toBe('scanner')
  })
  it('the active parser is the scanner unless asked for', async () => {
    expect(await activeRepoMapParser()).toBe('scanner')
    expect(await codeIndexParserStatus()).toEqual({ setting: 'scanner', active: 'scanner' })
    vi.stubEnv('ODE_REPO_MAP_PARSER', 'tree-sitter')
    expect(await activeRepoMapParser()).toBe('tree-sitter')
    const st = await codeIndexParserStatus()
    expect(st.active).toBe('tree-sitter')
    expect(st.version).toMatch(/^0\.25\./)
  })
  it('no grammars (ODE_TREE_SITTER_DIR points nowhere): the scanner is used and the reason is told', async () => {
    vi.stubEnv('ODE_REPO_MAP_PARSER', 'tree-sitter')
    vi.stubEnv('ODE_TREE_SITTER_DIR', path.join(dir, 'missing'))
    expect(await activeRepoMapParser()).toBe('scanner')
    const st = await treeSitterStatus()
    expect(st.available).toBe(false)
    expect(st.reason).toMatch(/grammars/)
    expect(await codeIndexParserStatus()).toMatchObject({ setting: 'tree-sitter', active: 'scanner', reason: expect.stringMatching(/grammars/) })
    write({ 'a.ts': 'export function a() {}\n' })
    const m = await buildRepoMap(dir)
    expect(m.parser).toBeUndefined()
    expect(m.files[0]!.symbols.map((s) => s.name)).toEqual(['a'])
  })
  it('a folder without one grammar: those files use the scanner', async () => {
    const own = path.join(dir, 'grammars')
    fs.mkdirSync(own)
    const real = path.join(path.dirname(createRequire(import.meta.url).resolve('tree-sitter-wasms/package.json')), 'out')
    fs.copyFileSync(path.join(real, 'tree-sitter-python.wasm'), path.join(own, 'tree-sitter-python.wasm'))
    vi.stubEnv('ODE_TREE_SITTER_DIR', own)
    const d = declarationsOf('export const A = 1\n', 'ts', { file: 'a.ts', parser: 'tree-sitter' })
    expect(d.fallback).toBe(true)
    expect(d.symbols.map((s) => s.name)).toEqual(['A'])
    await prepareTreeSitter([{ lang: 'py' }, { lang: 'ts', rel: 'a.ts' }])
    expect((await treeSitterStatus()).grammars).toEqual(['python'])
    expect(declarationsOf('export const A = 1\n', 'ts', { file: 'a.ts', parser: 'tree-sitter' }).fallback).toBe(true)
    expect(declarationsOf('def f(): pass\n', 'py', { file: 'a.py', parser: 'tree-sitter' })).toMatchObject({ fallback: false, symbols: [{ name: 'f' }] })
  })
})

describe('declarations per language (same shape as the scanner)', () => {
  it('TypeScript: exports, classes with members, private members, arrow consts, types', async () => {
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
      'export const pick = <T,>(xs: T[]): T => xs[0]!',
    ].join('\n')
    const r = await ts(src, 'a.ts')
    expect(r.hasError).toBe(false)
    expect(names(r.symbols)).toEqual(['interface:Opts', 'function:run', 'class:Box', 'method:add', 'method:of', 'function:helper-', 'type:Id', 'function:main', 'function:pick'])
    const run = r.symbols.find((s) => s.name === 'run')!
    expect([run.line, run.endLine]).toEqual([2, 5])
    expect(r.symbols.find((s) => s.name === 'add')!.parent).toBe('Box')
    expect(r.symbols.find((s) => s.name === 'helper')!.signature).toBe('const helper = (s: string): number')
    // the scanner agrees except that it reads the generic arrow function as a plain const
    expect(scan(src, 'a.ts')).toEqual(names(r.symbols).map((n) => (n === 'function:pick' ? 'const:pick' : n)))
    // and it misses a file-local generic arrow function entirely
    expect(names((await ts('const pick = <T,>(xs: T[]): T => xs[0]!\n', 'b.ts')).symbols)).toEqual(['function:pick-'])
    expect(scan('const pick = <T,>(xs: T[]): T => xs[0]!\n', 'b.ts')).toEqual([])
  })
  it('TSX uses its own grammar', async () => {
    const r = await ts('export function App() {\n  return <div className="x">{1}</div>\n}\n', 'App.tsx')
    expect(r.hasError).toBe(false)
    expect(names(r.symbols)).toEqual(['function:App'])
  })
  it('JavaScript', async () => {
    const r = await ts("export class Store {\n  get(k) { return k }\n}\nexport const make = () => new Store()\nfunction local() {}\nmodule.exports = { local }\n", 'a.js')
    expect(names(r.symbols)).toEqual(expect.arrayContaining(['class:Store', 'method:get', 'function:make', 'function:local-']))
  })
  it('Python: classes, methods, functions, constants, private names, defs under if/try', async () => {
    const src = 'MAX = 3\nclass Cache(Base):\n    def get(self, k):\n        return 1\n\n    def _evict(self):\n        pass\n\nasync def fetch(url,\n          timeout=3):\n    pass\ndef _hidden(): pass\nif TYPE_CHECKING:\n    def typed(): pass\ntry:\n    def fast(): pass\nexcept ImportError:\n    pass\n@cache\ndef memo(): pass\n'
    const r = await ts(src, 'a.py')
    expect(names(r.symbols)).toEqual(['const:MAX', 'class:Cache', 'method:get', 'method:_evict-', 'function:fetch', 'function:_hidden-', 'function:typed', 'function:fast', 'function:memo'])
    expect(r.symbols.find((s) => s.name === 'fetch')!.signature).toBe('async def fetch(url, timeout=3)')
    expect(r.symbols.find((s) => s.name === 'get')!.parent).toBe('Cache')
  })
  it('Go: funcs, methods, grouped types and consts', async () => {
    const src = 'package srv\n\ntype (\n  Server struct{ n int }\n  opt func(*Server)\n)\n\nconst (\n  Version = "1"\n)\n\nfunc New() *Server { return nil }\n\nfunc (s *Server) Start() error {\n  return nil\n}\n'
    const r = await ts(src, 'a.go')
    expect(names(r.symbols)).toEqual(['struct:Server', 'type:opt-', 'const:Version', 'function:New', 'method:Server.Start'])
    expect(scan(src, 'a.go')).toEqual(names(r.symbols))
  })
  it('Rust: structs, traits, impl blocks with methods, macros', async () => {
    const src = 'pub struct Pool { n: usize }\npub trait Run { fn run(&self); }\nimpl Run for Pool {\n    fn run(&self) {}\n}\nimpl Pool {\n    pub fn new() -> Self { Pool { n: 0 } }\n    fn grow(&mut self) {}\n}\nmacro_rules! log { () => {} }\npub mod net { pub fn dial() {} }\n'
    const n = names((await ts(src, 'a.rs')).symbols)
    for (const x of ['struct:Pool', 'trait:Run', 'method:new', 'method:grow-', 'macro:log', 'module:net', 'function:dial']) expect(n).toContain(x)
  })
  it('Java: classes, constructors, methods, enums, records', async () => {
    const r = await ts('package a;\npublic class Shop {\n  public Shop() {}\n  @Override\n  public int total(int x) { return x; }\n  private void log() {}\n}\nenum Kind { A, B; int n() { return 1; } }\nrecord P(int x) {}\n', 'Shop.java')
    const n = names(r.symbols)
    expect(n.slice(0, 4)).toEqual(['class:Shop', 'method:Shop', 'method:total', 'method:log-'])
    expect(n).toEqual(expect.arrayContaining(['enum:Kind-', 'method:n-']))
    expect(r.symbols.find((s) => s.name === 'total')!.line).toBe(5) // the declaration, not the annotation
  })
  it('C and C++: macros, namespaces, classes, out-of-class methods, static helpers, headers', async () => {
    const cpp = '#define MAX 4\nnamespace eng {\nclass Engine {\n public:\n  void tick();\n};\nEngine::Engine(int n) : n_(n) {}\nvoid Engine::tick() { }\nstatic int helper() { return 1; }\n}\n'
    const n = names((await ts(cpp, 'e.cpp')).symbols)
    expect(n).toContain('macro:MAX-')
    expect(n).toContain('class:Engine')
    expect(n.some((x) => x.startsWith('method:Engine::tick') || x.startsWith('function:Engine::tick'))).toBe(true)
    expect(n).toContain('function:helper-')
    const h = names((await ts('#ifndef A_H\n#define A_H\nstruct pt { int x; void (*cb)(int); };\nint area(struct pt *p);\ntypedef int len_t;\n#endif\n', 'a.h')).symbols)
    expect(h).toEqual(expect.arrayContaining(['struct:pt', 'function:area']))
    expect(h.some((x) => x.includes(':cb'))).toBe(false) // a function-pointer field is not a method
  })
})

describe('fallback on syntax errors', () => {
  it('a broken file uses whichever found more (the scanner here) and is marked', async () => {
    await prepareTreeSitter([{ lang: 'ts', rel: 'a.ts' }])
    const broken = 'export function a() {}\nexport function b( {\nexport class C {}\nexport function d() {}\n'
    const d = declarationsOf(broken, 'ts', { masked: maskCode(broken, 'ts'), file: 'a.ts', parser: 'tree-sitter' })
    const viaScanner = extractSymbols(broken, 'ts', { file: 'a.ts' })
    expect(treeSitterSymbols(broken, 'ts', 'a.ts')!.hasError).toBe(true)
    if (viaScanner.length > treeSitterSymbols(broken, 'ts', 'a.ts')!.symbols.length) {
      expect(d.fallback).toBe(true)
      expect(d.symbols).toEqual(viaScanner)
    } else expect(d.fallback).toBe(false)
    // a clean file never falls back
    expect(declarationsOf('export function ok() {}\n', 'ts', { file: 'a.ts', parser: 'tree-sitter' }).fallback).toBe(false)
  })
})

describe('repo map with tree-sitter', () => {
  const repo = () =>
    write({
      'src/money.ts': 'export interface Money { cents: number }\nconst add = <M extends Money>(a: M, b: M): Money => ({ cents: a.cents + b.cents })\nexport { add }\n',
      'src/cart.ts': "import { add, type Money } from './money'\nexport class Cart { total(): Money { return add({ cents: 1 }, { cents: 2 }) } }\n",
      'src/bad.ts': 'export function ok() {}\nexport function b( {\nexport class C {}\nexport function d() {}\nexport function e() {}\n',
      'tools/report.py': 'def report(rows):\n    return len(rows)\n',
    })

  it('the build says which parser and how many files fell back; the files say it too', async () => {
    repo()
    const plain = await buildRepoMap(dir)
    expect(plain.parser).toBeUndefined()
    expect(plain.files.find((f) => f.path === 'src/money.ts')!.symbols.map((s) => s.name)).toEqual(['Money'])
    vi.stubEnv('ODE_REPO_MAP_PARSER', 'tree-sitter')
    const m = await buildRepoMap(dir)
    // a parser change re-reads every file even though nothing changed on disk
    expect(m.parsed).toBe(4)
    expect(m.parser).toBe('tree-sitter')
    expect(m.files.find((f) => f.path === 'src/money.ts')!.symbols.map((s) => s.name)).toEqual(['Money', 'add'])
    const repoFiles = (await loadRepo(dir)).files
    expect(repoFiles.find((f) => f.path === 'src/money.ts')!.parser).toBe('tree-sitter')
    const fellBack = repoFiles.filter((f) => f.fallback).map((f) => f.path)
    expect(m.fallbacks).toBe(fellBack.length)
    const st = await codeIndexStatus(dir)
    expect(st.memory.build).toMatchObject({ parser: 'tree-sitter', fallbacks: fellBack.length })
    expect(st.parser).toMatchObject({ setting: 'tree-sitter', active: 'tree-sitter' })
    // and back
    vi.unstubAllEnvs()
    const again = await buildRepoMap(dir)
    expect(again.parsed).toBe(4)
    expect(again.parser).toBeUndefined()
  })

  it('the disk cache keeps the parser: a restart with the same parser starts warm', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'treesitter-cache-'))
    try {
      vi.stubEnv('ODE_REPO_MAP_PARSER', 'tree-sitter')
      configureRepoMapCache({ dir: cacheDir })
      repo()
      expect((await buildRepoMap(dir)).parsed).toBe(4)
      await flushRepoMapCache()
      clearRepoMapCache()
      const warm = await buildRepoMap(dir)
      expect(warm.parsed).toBe(0)
      expect(warm.fromDisk).toBe(4)
      expect(warm.files.find((f) => f.path === 'src/money.ts')!.symbols.map((s) => s.name)).toEqual(['Money', 'add'])
      await flushRepoMapCache()
      clearRepoMapCache()
      vi.stubEnv('ODE_REPO_MAP_PARSER', 'scanner')
      expect((await buildRepoMap(dir)).parsed).toBe(4)
    } finally {
      configureRepoMapCache({ dir: null })
      fs.rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('parse jobs (the worker side) use tree-sitter when the job says so', async () => {
    repo()
    const item = { rel: 'src/money.ts', lang: 'ts' as const, mtimeMs: 1, size: 2 }
    expect((await runParseJob({ id: 1, root: dir, items: [item] })).files[0]!.symbols.map((s) => s.name)).toEqual(['Money'])
    const r = await runParseJob({ id: 2, root: dir, items: [item], parser: 'tree-sitter' })
    expect(r.files[0]!.symbols.map((s) => s.name)).toEqual(['Money', 'add'])
    expect(r.files[0]!.parser).toBe('tree-sitter')
  })

  it('worker threads give the same map as inline parsing', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 80; i++) files[`pkg/m${i}.ts`] = `${i ? `import { f${i - 1} } from './m${i - 1}'\n` : ''}export const f${i} = <T,>(x: T) => x\nexport class C${i} { run() { return f${i}(1) } }\n`
    write(files)
    vi.stubEnv('ODE_REPO_MAP_PARSER', 'tree-sitter')
    const inline = await buildRepoMap(dir)
    expect(inline.worker).toBe(false)
    clearRepoMapCache()
    const cfg = sourceRepoMapWorker(import.meta.resolve('tsx'))
    configureRepoMapWorkers({ ...cfg!, size: 2, threshold: 40 })
    const viaWorkers = await buildRepoMap(dir)
    expect(viaWorkers.worker).toBe(true)
    expect(viaWorkers.parser).toBe('tree-sitter')
    const syms = (m: typeof inline) => m.files.map((f) => `${f.path}:${f.symbols.map((s) => s.name).join(',')}`).sort()
    expect(syms(viaWorkers)).toEqual(syms(inline))
    expect(syms(inline)).toContain('pkg/m3.ts:f3,C3,run')
  })

  it('CodeOutline reads the file with the same parser', async () => {
    write({ 'a.ts': 'const pick = <T,>(xs: T[]) => xs[0]\nexport function b() {}\n' })
    const plain = await outlineFile(path.join(dir, 'a.ts'))
    vi.stubEnv('ODE_REPO_MAP_PARSER', 'tree-sitter')
    const withTs = await outlineFile(path.join(dir, 'a.ts'))
    const syms = (r: typeof plain) => ('symbols' in r ? r.symbols.map((x) => x.name) : [])
    expect(syms(withTs)).toEqual(['pick', 'b'])
    expect(syms(plain)).toEqual(['b'])
  })
})
