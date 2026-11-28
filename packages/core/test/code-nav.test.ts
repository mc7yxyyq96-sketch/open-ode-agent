import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clearRepoMapCache, loadRepo } from '../src/codeintel/repo-map'
import { impactOf, outlineSymbols, symbolSource, usersOf } from '../src/codeintel/navigate'
import { extractSymbols } from '../src/codeintel/symbols'
import { codeImpactTool, codeOutlineTool, codeSymbolTool, repoMapTool, builtinTools } from '../src/tools'
import { PermissionEngine } from '../src/permission/engine'
import { createSession, ScriptedMockModel, type AgentEvent } from '../src'

let dir: string
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
const ctx = (cwd = dir, extra: Record<string, unknown> = {}) => ({ cwd, readFiles: new Set<string>(), ...extra }) as any
const out = async (t: any, input: any, c = ctx()) => {
  const r = await t.execute(t.inputSchema.parse(input), c)
  return r as { output: string; isError?: boolean }
}

const TS_REPO: Record<string, string> = {
  'src/engine.ts': [
    'import { log } from "./util"',
    '',
    '/** Runs jobs in order. */',
    'export class Engine {',
    '  private queue: string[] = []',
    '  /** Start one job. */',
    '  run(job: string): void {',
    '    log(job)',
    '    this.queue.push(job)',
    '  }',
    '  stop() {}',
    '}',
    '',
    'export function makeEngine(): Engine {',
    '  return new Engine()',
    '}',
  ].join('\n'),
  'src/util.ts': 'export function log(s: string) {\n  console.log(s)\n}\nexport const VERSION = "1"\n',
  'src/index.ts': 'export * from "./engine"\nexport * from "./util"\n',
  'src/cli.ts': 'import { makeEngine } from "./index"\nexport function main() {\n  makeEngine().run("x")\n}\n',
  'src/server.ts': 'import { Engine } from "./engine"\nexport const server = () => new Engine()\n',
  'src/other.ts': 'import { VERSION } from "./util"\nexport const banner = VERSION\n',
  'src/app.ts': 'import { main } from "./cli"\nmain()\n',
  'test/engine.test.ts': 'import { makeEngine } from "../src/index"\nmakeEngine()\n',
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenav-'))
  clearRepoMapCache()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('CodeOutline', () => {
  it('nests methods under their class with line ranges and export marks', async () => {
    write(TS_REPO)
    const r = await out(codeOutlineTool, { path: 'src/engine.ts' })
    expect(r.isError).toBeFalsy()
    const lines = r.output.split('\n')
    expect(lines[0]).toMatch(/^src\/engine\.ts — 16 lines, TypeScript, \d+ declarations\./)
    const cls = lines.find((l) => /class\s+export class Engine/.test(l))!
    const run = lines.find((l) => /method\s+run\(job: string\): void/.test(l))!
    expect(cls).toMatch(/4-12│ •/)
    expect(run).toMatch(/7-10│/)
    // the method is indented one level deeper than its class
    expect(run.search(/\S/)).toBeGreaterThan(cls.search(/\S/))
    expect(lines.find((l) => /makeEngine/.test(l))).toMatch(/14-16│ • function/)
  })

  it('outlines Python classes, Go methods and Rust impl blocks', () => {
    const py = outlineSymbols(extractSymbols('class A:\n    def f(self):\n        pass\n\n    def _g(self):\n        pass\n\ndef top():\n    pass\n', 'py'))
    expect(py.map((e) => `${e.depth}:${e.name}`)).toEqual(['0:A', '1:f', '1:_g', '0:top'])
    const rs = outlineSymbols(extractSymbols('pub struct S;\nimpl S {\n    pub fn new() -> S { S }\n}\n', 'rust'))
    expect(rs.find((e) => e.name === 'new')?.depth).toBe(1)
    const go = outlineSymbols(extractSymbols('package p\ntype T struct{}\nfunc (t *T) Run() {}\nfunc Free() {}\n', 'go'))
    expect(go.map((e) => e.name)).toEqual(expect.arrayContaining(['T', 'Free']))
  })

  it('rejects folders, unknown files and missing paths', async () => {
    write({ 'README.md': '# hi', 'src/a.ts': 'export const a = 1' })
    expect((await out(codeOutlineTool, { path: 'src' })).output).toMatch(/is a folder — use RepoMap/)
    expect((await out(codeOutlineTool, { path: 'README.md' })).isError).toBe(true)
    expect((await out(codeOutlineTool, { path: 'nope.ts' })).output).toMatch(/No such file/)
    write({ 'src/empty.ts': '// nothing\n' })
    expect((await out(codeOutlineTool, { path: 'src/empty.ts' })).output).toMatch(/no declarations found/)
  })
})

describe('CodeSymbol', () => {
  it('finds a qualified method with its doc comment, source and users', async () => {
    write(TS_REPO)
    const r = await out(codeSymbolTool, { name: 'Engine.run' })
    expect(r.output).toMatch(/^1 declaration of "Engine.run":/)
    expect(r.output).toContain('src/engine.ts:7-10 · method (exported) · Engine › run(job: string): void')
    expect(r.output).toContain(' 6│   /** Start one job. */')
    expect(r.output).toContain('10│   }')
    expect(r.output).not.toContain('stop()')
  })

  it('lists users with importers first, and tests', async () => {
    write(TS_REPO)
    const r = await out(codeSymbolTool, { name: 'makeEngine', include_source: false })
    expect(r.output).toContain('Used in 2 files: src/cli.ts, test/engine.test.ts')
    expect(r.output).not.toContain('│')
    const repo = await loadRepo(dir)
    const users = usersOf(repo, 'src/util.ts', 'log')
    expect(users).toEqual(['src/engine.ts'])
  })

  it('falls back to case-insensitive matches, then suggestions', async () => {
    write(TS_REPO)
    expect((await out(codeSymbolTool, { name: 'makeengine' })).output).toMatch(/1 declaration of "makeengine" \(case-insensitive match\)/)
    const miss = await out(codeSymbolTool, { name: 'mkEngin' })
    expect(miss.output).toMatch(/No declaration named "mkEngin"\. Similar: makeEngine/)
    expect((await out(codeSymbolTool, { name: 'zzz' })).output).toMatch(/try Grep/)
  })

  it('narrows by path and kind, and cuts long bodies', async () => {
    write({ ...TS_REPO, 'lib/engine.ts': 'export function run() {\n' + '  x()\n'.repeat(40) + '}\n' })
    expect((await out(codeSymbolTool, { name: 'run' })).output).toMatch(/^2 declarations of "run"/)
    const fn = await out(codeSymbolTool, { name: 'run', kind: 'function' })
    expect(fn.output).toMatch(/^1 declaration of "run" \(function\):/)
    // only files that import lib/engine.ts count as users (src/cli.ts calls a different run)
    expect(fn.output).not.toMatch(/Used in/)
    const lib = await out(codeSymbolTool, { name: 'run', path: 'lib', max_lines: 10 })
    expect(lib.output).toMatch(/^1 declaration of "run" in lib:/)
    expect(lib.output).toMatch(/… 32 more lines \(Read lib\/engine\.ts from line 11/)
  })

  it('symbolSource keeps decorators and stops at the declaration', () => {
    const src = 'x = 1\n@app.route("/")\n# handler\ndef home():\n    return 1\n'
    const [s] = extractSymbols(src, 'py').filter((s) => s.name === 'home')
    const body = symbolSource(src, s!, 50)
    expect(body.from).toBe(2)
    expect(body.text.split('\n')).toHaveLength(4)
  })

  it('works on the shop example', async () => {
    const shop = path.resolve(__dirname, '../../../examples/shop')
    const r = await out(codeSymbolTool, { name: 'total' }, ctx(shop))
    expect(r.output).toContain('src/cart.js:9-13 · function (exported)')
    expect(r.output).toContain('Total in cents')
    expect(r.output).toMatch(/Used in 1 file: test\/cart\.test\.js/)
  })
})

describe('CodeImpact', () => {
  it('walks the reverse import graph by level and lists tests separately', async () => {
    write(TS_REPO)
    const r = await out(codeImpactTool, { target: 'src/engine.ts' })
    expect(r.output).toMatch(/^Impact of src\/engine\.ts: 4 files and 1 test depend on it/)
    const direct = r.output.split('Level 2:')[0]!
    expect(direct).toContain('src/index.ts  (imports)')
    expect(direct).toContain('src/server.ts  (imports)')
    expect(r.output).toContain('src/cli.ts  (imports src/index.ts)')
    expect(r.output).toMatch(/Level 3:\n  src\/app\.ts  \(imports src\/cli\.ts\)/)
    expect(r.output).toMatch(/Tests to run:\n  test\/engine\.test\.ts  \(level 2/)
    expect(r.output).not.toContain('other.ts')
  })

  it('depth limits the walk and says when there is more', async () => {
    write(TS_REPO)
    const r = await out(codeImpactTool, { target: 'src/engine.ts', depth: 1 })
    expect(r.output).not.toContain('Level 2')
    expect(r.output).toMatch(/More dependents beyond level 1/)
  })

  it('for a symbol keeps only files that use it, passing through barrels', async () => {
    write(TS_REPO)
    const r = await out(codeImpactTool, { target: 'makeEngine' })
    expect(r.output).toMatch(/^Impact of makeEngine \(declared in src\/engine\.ts\)/)
    expect(r.output).toContain('src/cli.ts  (imports, uses makeEngine)')
    expect(r.output).not.toContain('src/server.ts')
    expect(r.output).not.toMatch(/^\s+src\/index\.ts/m)
    expect(r.output).toContain('test/engine.test.ts  (level 1, imports, uses makeEngine)')
    expect(r.output).toContain('src/app.ts  (imports src/cli.ts)')
  })

  it('links Go files of one package by names (no imports between them)', async () => {
    write({
      'go.mod': 'module example.com/m\n',
      'store/store.go': 'package store\n\nfunc Open() *DB { return nil }\n\ntype DB struct{}\n',
      'store/cache.go': 'package store\n\nfunc Cached() *DB { return Open() }\n',
      'cmd/main.go': 'package main\n\nimport "example.com/m/store"\n\nfunc main() { store.Cached() }\n',
    })
    const r = await out(codeImpactTool, { target: 'store/store.go' })
    expect(r.output).toMatch(/store\/cache\.go  \(uses (Open|DB)\)/)
    expect(r.output).toContain('cmd/main.go')
  })

  it('reports nothing and errors helpfully', async () => {
    write(TS_REPO)
    expect((await out(codeImpactTool, { target: 'src/app.ts' })).output).toMatch(/^Nothing in the repo depends on src\/app\.ts/)
    expect((await out(codeImpactTool, { target: 'src/missing.ts' })).output).toMatch(/No such file/)
    expect((await out(codeImpactTool, { target: 'Engin' })).output).toMatch(/neither a file nor a declared symbol here\. Similar: Engine/)
  })

  it('caps very wide fan-in', async () => {
    const files: Record<string, string> = { 'src/core.ts': 'export const CORE = 1\n' }
    for (let i = 0; i < 30; i++) files[`src/f${i}.ts`] = `import { CORE } from "./core"\nexport const v${i} = CORE\n`
    write(files)
    const repo = await loadRepo(dir)
    const imp = impactOf(repo, ['src/core.ts'], { max: 10 })
    expect(imp.hits).toHaveLength(10)
    expect(imp.capped).toBe(true)
  })

  it('works on the shop example', async () => {
    const shop = path.resolve(__dirname, '../../../examples/shop')
    const r = await out(codeImpactTool, { target: 'src/codes.js' }, ctx(shop))
    expect(r.output).toContain('src/cart.js  (imports)')
    expect(r.output).toMatch(/Tests to run:\n  test\/cart\.test\.js  \(level 2, imports src\/cart\.js\)/)
  })
})

describe('deny rules inside the scanned folder (BL-070b)', () => {
  const denyCtx = (rules: string[]) => {
    const eng = new PermissionEngine({ cwd: dir, rules: { deny: rules } })
    return ctx(dir, { readDenied: (p: string, tool: string) => !!eng.denyReason({ tool, kind: 'read', paths: [p] }) })
  }

  it('drops denied files from CodeSymbol, CodeImpact and RepoMap', async () => {
    write({ ...TS_REPO, 'src/private/keys.ts': 'export function signingKey() { return "s3cr3t" }\n', 'src/use.ts': 'import { signingKey } from "./private/keys"\nexport const k = signingKey()\n' })
    const c = denyCtx(['Read(src/private/**)'])
    const sym = await out(codeSymbolTool, { name: 'signingKey' }, c)
    expect(sym.output).toMatch(/No declaration named "signingKey"/)
    expect(sym.output).not.toContain('s3cr3t')
    expect((await out(codeImpactTool, { target: 'signingKey' }, c)).isError).toBe(true)
    const map = await out(repoMapTool, {}, c)
    expect(map.output).not.toContain('private/keys.ts')
    expect(map.output).toContain('src/engine.ts')
    // without the rule (same process, cached parse) it is back
    const open = await out(codeSymbolTool, { name: 'signingKey' }, ctx())
    expect(open.output).toContain('src/private/keys.ts:1')
    expect((await out(repoMapTool, {}, ctx())).output).toContain('private/keys.ts')
  })

  it('Read(...) rules cover the new tools; they are read tools for sub-agents and the model', () => {
    const eng = new PermissionEngine({ cwd: dir, rules: { deny: ['Read(secret/**)'] } })
    for (const t of [codeOutlineTool, codeSymbolTool, codeImpactTool] as any[]) {
      expect(t.kind).toBe('read')
      const subj = t.subject(t.name === 'CodeOutline' ? { path: 'secret/a.ts' } : t.name === 'CodeSymbol' ? { name: 'x', path: 'secret' } : { target: 'x', path: 'secret' }, ctx())
      expect(eng.evaluate(subj).decision).toBe('deny')
    }
    expect(builtinTools().map((t) => t.name)).toEqual(expect.arrayContaining(['CodeOutline', 'CodeSymbol', 'CodeImpact']))
  })

  it('a session applies settings deny rules to files inside the folder (mock provider)', async () => {
    write({ ...TS_REPO, 'src/private/keys.ts': 'export function signingKey() { return 1 }\n' })
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'CodeSymbol', input: { name: 'signingKey' } }] },
      { toolCalls: [{ name: 'CodeSymbol', input: { name: 'Engine.run', include_source: false } }] },
      { text: 'done' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], rules: { deny: ['Read(src/private/**)'] } })
    const events: AgentEvent[] = []
    for await (const e of s.send('find it')) events.push(e)
    const results = events.filter((e) => e.type === 'tool.result') as any[]
    expect(results[0].output).toMatch(/No declaration named "signingKey"/)
    expect(results[1].output).toContain('src/engine.ts:7-10')
  })
})
