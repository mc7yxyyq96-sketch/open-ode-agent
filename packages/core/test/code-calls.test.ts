import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clearRepoMapCache, loadRepo } from '../src/codeintel/repo-map'
import { callersOf, findCallables, clearCallCache } from '../src/codeintel/calls'
import { codeCallsTool, builtinTools } from '../src/tools'
import { PermissionEngine } from '../src/permission/engine'

let dir: string
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
const ctx = (cwd = dir, extra: Record<string, unknown> = {}) => ({ cwd, readFiles: new Set<string>(), ...extra }) as any
const out = async (input: any, c = ctx()) => (await codeCallsTool.execute(codeCallsTool.inputSchema.parse(input), c)) as { output: string; isError?: boolean }

const L = (...l: string[]) => l.join('\n') + '\n'
const TS: Record<string, string> = {
  'src/price.ts': L(
    'import { round } from "./math"',
    '/** price after discount */',
    'export function applyDiscount(total: number, code: string): number {',
    '  // applyDiscount(total) in a comment is not a call',
    '  const s = "applyDiscount(x)"',
    '  return round(total * rate(code))',
    '}',
    'function rate(code: string) {',
    '  return code === "VIP" ? 0.8 : 1',
    '}',
  ),
  'src/math.ts': 'export function round(n: number) {\n  return Math.round(n * 100) / 100\n}\n',
  'src/cart.ts': L(
    'import { applyDiscount } from "./price"',
    'export class Cart {',
    '  items: number[] = []',
    '  total(code: string): number {',
    '    const sum = this.items.reduce((a, b) => a + b, 0)',
    '    return applyDiscount(sum, code)',
    '  }',
    '  checkout(code: string) {',
    '    return this.total(code)',
    '  }',
    '}',
    'export function makeCart(): Cart {',
    '  return new Cart()',
    '}',
  ),
  'src/api.ts': L(
    'import { Cart, makeCart } from "./cart"',
    'export function handle(code: string) {',
    '  const cart = new Cart()',
    '  cart.checkout(code)',
    '  makeCart().total(code)',
    '  return new Cart().checkout("x")',
    '}',
    'export function other(thing: any) {',
    '  return thing.total("y")',
    '}',
  ),
  'src/unrelated.ts': 'function applyDiscount() { return 0 }\nexport const z = applyDiscount()\n',
  'test/price.test.ts': 'import { applyDiscount } from "../src/price"\napplyDiscount(10, "VIP")\n',
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecalls-'))
  clearRepoMapCache()
  clearCallCache()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('callers', () => {
  it('lists call sites with the enclosing function, skipping comments, strings and same-named locals', async () => {
    write(TS)
    const repo = await loadRepo(dir)
    const [t] = findCallables(repo, 'applyDiscount', 'src/price.ts')
    const r = callersOf(repo, t!, { depth: 1 })
    const sites = r.nodes.flatMap((n) => n.sites.map((s) => `${s.file}:${s.line}:${s.caller ? s.caller.name : '-'}`))
    expect(sites).toEqual(['src/cart.ts:6:total', 'test/price.test.ts:2:-'])
    expect(r.possibleTotal).toBe(0)
  })

  it('follows callers of callers up to depth, and resolves method receivers', async () => {
    write(TS)
    const r = await out({ name: 'applyDiscount', depth: 3, path: 'src/price.ts' })
    expect(r.output).toMatch(/^Callers of applyDiscount \(function\) · src\/price\.ts:3-7: 2 call sites in 2 places \(1 in tests\)/)
    expect(r.output).toContain('• Cart.total (method) · src/cart.ts:4-7')
    expect(r.output).toContain('       6│ return applyDiscount(sum, code)')
    // this.total → Cart.checkout; makeCart().total → handle (return type Cart)
    expect(r.output).toMatch(/↑ Cart\.checkout \(method\) · src\/cart\.ts:8-10/)
    expect(r.output).toMatch(/↑ handle \(function\) · src\/api\.ts:2-7/)
    expect(r.output).toContain('‹makeCart()›')
    // a level-3 caller of checkout: handle again → marked repeat, or listed under checkout
    expect(r.output).toContain('(top level) · test/price.test.ts')
    expect(r.output).not.toContain('unrelated.ts')
  })

  it('separates certain and possible method calls', async () => {
    write(TS)
    const r = await out({ name: 'Cart.checkout', depth: 1 })
    expect(r.output).toMatch(/: 2 call sites in 1 place,/)
    expect(r.output).toContain('‹cart: Cart›')
    expect(r.output).toContain('‹new Cart()›')
    const t = await out({ name: 'Cart.total', depth: 1 })
    expect(t.output).toContain('• Cart.checkout (method) · src/cart.ts:8-10')
    expect(t.output).toContain('‹this›')
    expect(t.output).toContain('Possible calls (1; receiver type unknown')
    expect(t.output).toContain('src/api.ts:9 in other│ return thing.total("y")')
  })

  it('lists constructor calls for a class', async () => {
    write(TS)
    const r = await out({ name: 'Cart', depth: 1 })
    expect(r.output).toMatch(/Callers of Cart \(class\)/)
    expect(r.output).toContain('• makeCart (function) · src/cart.ts:12-14')
    expect(r.output).toContain('• handle (function) · src/api.ts:2-7')
  })

  it('handles recursion without looping', async () => {
    write({ 'a.ts': 'export function fact(n: number): number {\n  return n <= 1 ? 1 : n * fact(n - 1)\n}\nfact(5)\n' })
    const r = await out({ name: 'fact', depth: 4 })
    expect(r.output).toContain('• fact (function) · a.ts:1-3  (already shown — recursion)')
    expect(r.output).toContain('(top level) · a.ts')
  })

  it('reports no callers and missing names with suggestions', async () => {
    write(TS)
    expect((await out({ name: 'rate', path: 'src/price.ts', direction: 'callers', depth: 1 })).output).toContain('applyDiscount (function) · src/price.ts:3-7')
    expect((await out({ name: 'round' })).output).toMatch(/Callers of round/)
    const miss = await out({ name: 'applyDiscnt' })
    expect(miss.output).toMatch(/No function, method or class named "applyDiscnt"\. Similar: applyDiscount/)
    write({ 'src/lonely.ts': 'export function lonely() {}\n' })
    expect((await out({ name: 'lonely' })).output).toMatch(/^No calls to lonely found/)
  })
})

describe('callees', () => {
  it('resolves bare, imported, this. and new calls; lists library calls apart', async () => {
    write(TS)
    const r = await out({ name: 'applyDiscount', direction: 'callees', path: 'src/price.ts' })
    expect(r.output).toMatch(/^Calls made by applyDiscount \(function\) · src\/price\.ts:3-7: 2 functions/)
    expect(r.output).toContain('→ round (function) · src/math.ts:1-3  line 6')
    expect(r.output).toContain('→ rate (function) · src/price.ts:8-10  line 6')
    const h = await out({ name: 'handle', direction: 'callees' })
    expect(h.output).toContain('→ Cart (class) · src/cart.ts:2-11')
    expect(h.output).toContain('→ Cart.checkout (method) · src/cart.ts:8-10  lines 4, 6')
    expect(h.output).toContain('→ makeCart (function)')
    expect(h.output).toContain('→ Cart.total (method)')
    const c = await out({ name: 'Cart.total', direction: 'callees', depth: 2 })
    expect(c.output).toContain('Library / unresolved calls: items.reduce')
    expect(c.output).toMatch(/→ applyDiscount[^\n]*\n {6}→ round/)
  })

  it('both directions in one call', async () => {
    write(TS)
    const r = await out({ name: 'Cart.checkout', direction: 'both', depth: 1 })
    expect(r.output).toMatch(/Callers of Cart\.checkout[\s\S]*Calls made by Cart\.checkout/)
  })
})

describe('other languages', () => {
  it('Python self calls and module functions', async () => {
    write({
      'pkg/__init__.py': '',
      'pkg/engine.py': 'class Engine:\n    def run(self, job):\n        self.log(job)\n\n    def log(self, s):\n        print(s)\n\ndef make():\n    e = Engine()\n    e.run("x")\n    return e\n',
      'main.py': 'from pkg.engine import make\n\nmake()\n',
    })
    const r = await out({ name: 'Engine.log', depth: 2 })
    expect(r.output).toContain('• Engine.run (method) · pkg/engine.py:2-3')
    expect(r.output).toContain('‹self›')
    expect(r.output).toMatch(/↑ make \(function\) · pkg\/engine\.py:8-11/)
    const c = await out({ name: 'Engine', depth: 1 })
    expect(c.output).toContain('• make (function)')
  })

  it('Go methods through typed receivers', async () => {
    write({
      'go.mod': 'module ex\n',
      'eng/eng.go': 'package eng\n\ntype T struct{}\n\nfunc (t *T) Run() {\n\tt.step()\n}\n\nfunc (t *T) step() {}\n\nfunc Start() {\n\tvar t T\n\tt.Run()\n}\n',
    })
    const r = await out({ name: 'T.step', depth: 2 })
    expect(r.output).toContain('• T.Run (method) · eng/eng.go:5-7')
    expect(r.output).toMatch(/↑ Start \(function\)/)
  })

  it('Rust Type::fn and self.method', async () => {
    write({
      'src/lib.rs': 'pub struct S;\nimpl S {\n    pub fn new() -> S { S }\n    pub fn go(&self) { self.step() }\n    fn step(&self) {}\n}\npub fn start() {\n    let s = S::new();\n    s.go();\n}\n',
    })
    const r = await out({ name: 'S::new', depth: 1 })
    expect(r.output).toContain('• start (function) · src/lib.rs:7-10')
    const g = await out({ name: 'S.go', depth: 1 })
    expect(g.output).toContain('• start (function)')
  })
})

describe('tool wiring', () => {
  it('is a builtin read tool covered by Read rules', async () => {
    expect(builtinTools().map((t) => t.name)).toContain('CodeCalls')
    expect(codeCallsTool.kind).toBe('read')
    write(TS)
    const eng = new PermissionEngine({ cwd: dir, rules: { deny: ['Read(src/cart.ts)'] } })
    const denied = (p: string, tool: string) => !!eng.denyReason({ tool, kind: 'read', paths: [p] })
    const r = await out({ name: 'applyDiscount', path: 'src/price.ts', depth: 1 }, ctx(dir, { readDenied: denied }))
    expect(r.output).not.toContain('cart.ts')
  })
})
