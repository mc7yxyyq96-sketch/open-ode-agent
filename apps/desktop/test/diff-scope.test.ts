import { describe, expect, it } from 'vitest'
import { indentOf, lineScopes, scopeDecl, scopePath, stickyAt, stickyFor } from '../src/renderer/src/lib/diff-scope'

const ctx = (text: string) => ({ sign: ' ', text })
const add = (text: string) => ({ sign: '+', text })
const del = (text: string) => ({ sign: '-', text })
const gap = (text: string) => ({ sign: '…', text })
const names = (s: { name: string }[]) => s.map((x) => x.name)

describe('scopeDecl', () => {
  it.each([
    ['export class Cart {', 'Cart', 'class'],
    ['export default abstract class Base<T> extends X {', 'Base', 'class'],
    ['interface Props {', 'Props', 'class'],
    ['export enum Color {', 'Color', 'class'],
    ['namespace Foo.Bar {', 'Foo.Bar', 'class'],
    ['export async function load(id: string) {', 'load', 'function'],
    ['function* gen() {', 'gen', 'function'],
    ['export const total = (items: Item[]): number => {', 'total', 'function'],
    ['const handler = async (e) => {', 'handler', 'function'],
    ['let f = function () {', 'f', 'function'],
    ['  async checkout(items: Item[], subtotal: number): Promise<Receipt> {', 'checkout', 'function'],
    ['  constructor(private readonly db: Db) {', 'constructor', 'function'],
    ['  private static get size(): number {', 'size', 'function'],
    ['  onClick = (e: MouseEvent) => {', 'onClick', 'function'],
    ['  render: function () {', 'render', 'function'],
    ["describe('cart totals', () => {", "describe('cart totals')", 'block'],
    ['  it.each(cases)("rounds", () => {', 'it("rounds")', 'block'],
    ['def reconcile(self, feed):', 'reconcile', 'function'],
    ['async def fetch(url):', 'fetch', 'function'],
    ['class Ledger(Base):', 'Ledger', 'class'],
    ['func (s *Server) Serve(ctx context.Context) error {', 'Serve', 'function'],
    ['type Server struct {', 'Server', 'class'],
    ['pub async fn run(&self) -> Result<()> {', 'run', 'function'],
    ['impl<T: Clone> Stack<T> {', 'Stack', 'class'],
    ['impl Display for Point {', 'Display', 'class'],
    ['suspend fun load(id: String): User {', 'load', 'function'],
    ['public static void main(String[] args) {', 'main', 'function'],
    ['int Widget::size() const {', 'Widget::size', 'function'],
  ])('%s → %s', (line, name, kind) => {
    const d = scopeDecl(line)
    expect(d?.kind).toBe(kind)
    if (name === 'Widget::size') expect(['size', 'Widget::size']).toContain(d?.name)
    else expect(d?.name).toBe(name)
  })

  it.each([
    'if (x) {',
    '} else if (y) {',
    'for (const x of xs) {',
    'while (true) {',
    'switch (kind) {',
    '} catch (e) {',
    'return foo(bar) {',
    'items.forEach((x) => {',
    'const x = foo(',
    'const value = compute(a, b)',
    '// function commented() {',
    '# def commented():',
    '* class Doc {',
    'export type Opts = {',
    'new Promise((resolve) => {',
    'x = call(a) {',
    '',
  ])('not a declaration: %s', (line) => {
    expect(scopeDecl(line)).toBeUndefined()
  })
})

describe('lineScopes', () => {
  it('nests by indentation and closes on dedent / closing braces', () => {
    const lines = [
      ctx('export class Cart {'),
      ctx('  total(): number {'),
      ctx('    let s = 0'),
      add('    s += 1'),
      ctx('  }'),
      ctx(''),
      ctx('  checkout() {'),
      ctx('    if (ok) {'),
      del('      pay()'),
      add('      payNow()'),
      ctx('    }'),
      ctx('  }'),
      ctx('}'),
      ctx('export function free() {'),
      ctx('  return 1'),
    ]
    const s = lineScopes(lines)
    expect(names(s[3]!)).toEqual(['Cart', 'total'])
    expect(names(s[4]!)).toEqual(['Cart']) // the closing brace ends total
    expect(names(s[5]!)).toEqual(['Cart']) // blank lines keep the chain
    expect(names(s[8]!)).toEqual(['Cart', 'checkout']) // removed row: old side
    expect(names(s[9]!)).toEqual(['Cart', 'checkout'])
    expect(names(s[12]!)).toEqual([])
    expect(names(s[14]!)).toEqual(['free'])
    expect(scopePath(s[9]!)).toBe('Cart › checkout')
  })

  it('walks removed and added lines on their own side', () => {
    const lines = [ctx('class A {'), del('  oldName() {'), add('  newName() {'), ctx('    work()'), ctx('  }'), ctx('}')]
    const s = lineScopes(lines)
    expect(names(s[1]!)).toEqual(['A', 'oldName'])
    expect(names(s[2]!)).toEqual(['A', 'newName'])
    expect(names(s[3]!)).toEqual(['A', 'newName']) // context follows the new side
  })

  it('handles python indentation (no braces) and decorators / comments popping', () => {
    const lines = [ctx('class Ledger:'), ctx('    def a(self):'), ctx('        x = 1'), ctx('    @property'), ctx('    def b(self):'), add('        y = 2'), ctx('x = 3')]
    const s = lineScopes(lines)
    expect(names(s[2]!)).toEqual(['Ledger', 'a'])
    expect(names(s[3]!)).toEqual(['Ledger'])
    expect(names(s[5]!)).toEqual(['Ledger', 'b'])
    expect(names(s[6]!)).toEqual([])
  })

  it('does not end a scope on a multi-line signature or chained call continuation', () => {
    const lines = [ctx('export function long('), ctx('  a: number,'), ctx('  b: number,'), ctx(') {'), ctx('  return a'), ctx('}')]
    const s = lineScopes(lines)
    expect(names(s[3]!)).toEqual(['long'])
    expect(names(s[4]!)).toEqual(['long'])
    expect(names(s[5]!)).toEqual([])
  })

  it('seeds the scope from a git hunk header and keeps it until column 0', () => {
    const lines = [gap('@@ export class Cart {'), ctx('  private n = 0'), ctx('  bump() {'), add('    this.n++'), ctx('  }'), gap('@@ def other():'), ctx('    pass'), ctx('}'), ctx('x = 1')]
    const s = lineScopes(lines)
    expect(names(s[1]!)).toEqual(['Cart'])
    expect(s[1]![0]).toMatchObject({ row: 0, header: true })
    expect(stickyFor(s, 0)).toEqual([]) // the gap row itself is on screen
    expect(names(s[3]!)).toEqual(['Cart', 'bump'])
    expect(names(s[4]!)).toEqual(['Cart'])
    expect(names(s[6]!)).toEqual(['other']) // a new hunk replaces the chain
    expect(names(s[7]!)).toEqual([]) // a closer at column 0 ends the header scope
    expect(names(lineScopes([gap('@@ some random header')])[0]!)).toEqual(['some random header'])
  })

  it('keeps the chain across core hunk gaps and review folds', () => {
    const lines = [ctx('function f() {'), ctx('  a()'), gap('… 40 unchanged lines'), ctx('  b()'), add('  c()'), ctx('}')]
    const s = lineScopes(lines)
    expect(names(s[2]!)).toEqual(['f'])
    expect(names(s[4]!)).toEqual(['f'])
  })

  it('shares chain arrays and stays fast on 20k lines', () => {
    const lines = [ctx('class Big {'), ctx('  run() {'), ...Array.from({ length: 20_000 }, (_, i) => (i % 50 === 0 ? add(`    x${i}()`) : ctx(`    y${i}()`))), ctx('  }'), ctx('}')]
    const t = performance.now()
    const s = lineScopes(lines)
    expect(performance.now() - t).toBeLessThan(1500)
    expect(s[5]).toBe(s[6])
    expect(names(s[10_000]!)).toEqual(['Big', 'run'])
  })

  it('indentOf counts tabs as 4', () => {
    expect(indentOf('\t\tx')).toBe(8)
    expect(indentOf('  \tx')).toBe(6)
  })
})

describe('sticky header', () => {
  const lines = [ctx('class A {'), ctx('  m() {'), ...Array.from({ length: 20 }, (_, i) => ctx(`    s${i}()`)), ctx('  }'), ctx('}')]
  const s = lineScopes(lines)
  it('pins only declarations scrolled above the row', () => {
    expect(stickyFor(s, 0)).toEqual([])
    expect(names(stickyFor(s, 1))).toEqual(['A']) // m is on screen at the top
    expect(names(stickyFor(s, 5))).toEqual(['A', 'm'])
    expect(names(stickyFor(s, 5, 1))).toEqual(['m']) // innermost kept
    expect(stickyFor(s, -1)).toEqual([])
  })
  it('accounts for the header covering the first rows', () => {
    const rowH = 10
    const at = (y: number) => Math.floor(y / rowH)
    expect(names(stickyAt(s, at, 0, rowH))).toEqual([])
    // top row is m() (row 1): with A pinned, the row under the header is row 2 → A, m
    expect(names(stickyAt(s, at, 10, rowH))).toEqual(['A', 'm'])
    expect(names(stickyAt(s, at, 100, rowH))).toEqual(['A', 'm'])
    // past the closing braces nothing is pinned
    expect(stickyAt(s, at, 240, rowH)).toEqual([])
  })
})

describe('Diff wiring', () => {
  it('renders the sticky header and lets the navigator leave room for it', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../src/renderer/src/ui/Diff.tsx', import.meta.url), 'utf8')
    expect(src).toContain('<DiffSticky')
    expect(src).toMatch(/pinnedAt=\{pinnedAt\}/)
    expect(src).toMatch(/NAV_CONTEXT \+ pinnedAbove\(/)
    const css = fs.readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.diff-sticky \{[^}]*position: absolute/)
  })
})
