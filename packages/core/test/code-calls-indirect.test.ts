/** BL-071c: indirect calls (callbacks / handlers / bound methods), possible-call noise, subclass / interface dispatch. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clearRepoMapCache, loadRepo } from '../src/codeintel/repo-map'
import { callersOf, findCallables, clearCallCache, refSitesOf, parentsIn, hierarchyOf, overridesOf } from '../src/codeintel/calls'
import { codeCallsTool } from '../src/tools'

let dir: string
function write(files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
}
const L = (...l: string[]) => l.join('\n') + '\n'
const ctx = () => ({ cwd: dir, readFiles: new Set<string>() }) as any
const run = async (input: any) => (await codeCallsTool.execute(codeCallsTool.inputSchema.parse(input), ctx())) as { output: string; isError?: boolean }
const at = (s: { file: string; line: number }) => `${s.file}:${s.line}`
async function target(name: string, under?: string) {
  const repo = await loadRepo(dir)
  const [t] = findCallables(repo, name, under)
  if (!t) throw new Error(`no ${name}`)
  return { repo, t }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecalls-ind-'))
  clearRepoMapCache()
  clearCallCache()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const CALLBACKS: Record<string, string> = {
  'src/fmt.ts': L(
    'export function format(n: number): string {',
    '  return n.toFixed(2)',
    '}',
    'export class Ticker {',
    '  onTick?: () => void',
    '  start() {',
    '    setTimeout(this.tick, 10)',
    '    this.onTick = this.tick.bind(this)',
    '    this.tick()',
    '  }',
    '  tick() {}',
    '}',
  ),
  'src/use.ts': L(
    'import { format } from "./fmt"',
    'import * as fmt from "./fmt"',
    'export { format } from "./fmt"',
    'export function all(xs: number[]) {',
    '  const a = xs.map(format)', // argument
    '  emitter.on("price", format)', // argument after a string
    '  const tool = { execute: format, name: "f" }', // property
    '  const handler = format', // assigned
    '  const b = format.bind(null)', // bound
    '  const list = [format]', // in a list
    '  // xs.map(format) in a comment',
    '  const s = "format"',
    '  type F = typeof format',
    '  const o = other.format', // property of another object
    '  const { format: f2 } = other',
    '  xs.forEach(fmt.format)', // namespace import
    '  return format', // returned
    '}',
    'export function plain(n: number) {',
    '  return format(n)', // a call, not a reference
    '}',
  ),
  'src/elsewhere.ts': L(
    'function format(x: string) { return x }',
    'export const z = ["a"].map(format)',
  ),
  'py/jobs.py': L(
    'import threading',
    'from .text import fmt',
    'class Worker:',
    '    def run(self):',
    '        pass',
    '    def start(self):',
    '        t = threading.Thread(target=self.run)',
    '        return list(map(fmt, [1, 2]))',
  ),
  'py/text.py': L('def fmt(n):', '    return str(n)'),
}

describe('indirect calls (functions passed as values)', () => {
  it('finds callbacks, handlers, bound and stored references but not calls, imports, comments, strings or other objects', async () => {
    write(CALLBACKS)
    const { repo, t } = await target('format', 'src/fmt.ts')
    const refs = refSitesOf(repo, t)
    const got = refs.map((s) => `${s.line}:${s.how}`)
    expect(refs.every((s) => s.file === 'src/use.ts')).toBe(true)
    expect(got).toEqual(['5:argument', '6:argument', '7:property', '8:assigned', '9:bound', '10:in a list', '16:argument', '17:returned'])
    expect(refs[0]!.caller?.name).toBe('all')
  })

  it('finds this.method passed as a value inside the class', async () => {
    write(CALLBACKS)
    const { repo, t } = await target('Ticker.tick')
    const refs = refSitesOf(repo, t)
    expect(refs.map((s) => `${s.line}:${s.how}`)).toEqual(['7:argument', '8:bound'])
    const r = callersOf(repo, t, { depth: 1 })
    expect(r.nodes.flatMap((n) => n.sites.map((s) => s.line))).toEqual([9])
  })

  it('works for Python keyword arguments and map(fn, …)', async () => {
    write(CALLBACKS)
    let { repo, t } = await target('Worker.run')
    expect(refSitesOf(repo, t).map((s) => `${s.line}:${s.how}`)).toEqual(['7:argument'])
    ;({ repo, t } = await target('fmt', 'py/text.py'))
    expect(refSitesOf(repo, t).map((s) => `${s.file}:${s.line}:${s.how}`)).toEqual(['py/jobs.py:8:argument'])
  })

  it('the tool lists them under "Passed as a value" with links-friendly rows', async () => {
    write(CALLBACKS)
    const { output } = await run({ name: 'format', path: 'src/fmt.ts' })
    expect(output).toMatch(/Passed as a value \(8; callbacks/)
    expect(output).toContain('  src/use.ts:5 in all│ const a = xs.map(format)   ‹argument›')
    expect(output).toContain('‹bound›')
    expect(output).not.toMatch(/elsewhere\.ts:2/)
    expect(output).not.toContain('Reflection and string dispatch')
  })
})

const NOISE: Record<string, string> = {
  'src/mail.ts': L('export class Mailer {', '  send(to: string) {', '    return to', '  }', '}'),
  'src/net.ts': L('export class Socket {', '  send(data: string) {}', '}'),
  'src/client.ts': L(
    'import { Mailer } from "./mail"',
    'import { Socket } from "./net"',
    'export function notify(m: any, sock: Socket, x: any) {',
    '  m.send("a")',
    '  sock.send("raw")', // typed as an unrelated class with its own send: not ours
    '  x.send("1")',
    '  x.send("2")',
    '  x.send("3")',
    '  x.send("4")',
    '  return new Mailer().send("b")',
    '}',
  ),
  'src/app.ts': L('import { notify } from "./client"', 'export function main(q: any) {', '  q.send("via app")', '  notify(q, q, q)', '}'),
  'src/far.ts': L('export function unrelated(conn: any) {', '  conn.send("x")', '}'),
}

describe('possible calls: less noise for common names', () => {
  it('drops receivers typed as an unrelated class, ranks by import path, caps per file and hides files with no path', async () => {
    write(NOISE)
    const { repo, t } = await target('Mailer.send')
    const r = callersOf(repo, t, { depth: 1 })
    expect(r.nodes.flatMap((n) => n.sites.map(at))).toEqual(['src/client.ts:10'])
    // 5 in client.ts (imports mail.ts), 1 in app.ts (reaches it through client.ts), 1 in far.ts (no path)
    expect(r.possibleTotal).toBe(7)
    expect(r.possible.map(at)).toEqual(['src/client.ts:4', 'src/client.ts:6', 'src/client.ts:7', 'src/app.ts:3'])
    expect(r.possible.map((s) => s.tier)).toEqual([1, 1, 1, 2])
    expect(r.possibleHidden).toBe(3)
    expect(r.possibleNote).toMatch(/1 in files with no import path to src\/mail\.ts \(1 other class declares send\); 2 more \(at most 3 per file/)
    expect(r.possible.some((s) => s.line === 5 && s.file === 'src/client.ts')).toBe(false)
  })

  it('include_possible: true lists them all, false only counts them', async () => {
    write(NOISE)
    let { output } = await run({ name: 'Mailer.send', include_possible: true })
    expect(output).toContain('src/far.ts:2 in unrelated│ conn.send("x")')
    expect(output).not.toContain('hidden:')
    ;({ output } = await run({ name: 'Mailer.send', include_possible: false }))
    expect(output).toMatch(/Possible calls \(7;/)
    expect(output).toContain('… hidden: not listed (include_possible: false)')
    expect(output).not.toContain('src/client.ts:4')
    ;({ output } = await run({ name: 'Mailer.send' }))
    expect(output).toContain('… hidden: 1 in files with no import path')
    expect(output).toContain('include_possible: true lists them')
  })

  it('a unique method name keeps unreachable possible calls listed', async () => {
    write({ ...NOISE, 'src/net.ts': L('export class Socket {', '  write(data: string) {}', '}') })
    const { repo, t } = await target('Mailer.send')
    const r = callersOf(repo, t, { depth: 1 })
    expect(r.possible.map(at)).toContain('src/far.ts:2')
  })
})

const SHAPES: Record<string, string> = {
  'src/shapes.ts': L(
    'export interface Drawable {',
    '  draw(): void',
    '}',
    'export class Base implements Drawable {',
    '  draw() {',
    '    this.paint()',
    '  }',
    '  paint() {}',
    '}',
    'export class Sub extends Base {}',
    'export class Special extends Base {',
    '  draw() {',
    '    super.draw()',
    '  }',
    '}',
    'export class Deeper extends Sub {}',
  ),
  'src/scene.ts': L(
    'import { Base, Sub, Special, Deeper, Drawable } from "./shapes"',
    'export function render(b: Base, d: Drawable) {',
    '  const s = new Sub()',
    '  s.draw()', // Sub inherits Base.draw
    '  new Special().draw()', // Special overrides: not Base.draw
    '  new Deeper().draw()', // inherits through Sub
    '  b.draw()', // Base itself
    '  d.draw()', // interface: may land on any implementation
    '  Sub.prototype',
    '}',
    'export function makeSub(): Sub {',
    '  return new Sub()',
    '}',
    'export function viaFactory() {',
    '  makeSub().draw()',
    '}',
  ),
  'py/animals.py': L(
    'class Animal:',
    '    def speak(self):',
    '        return self.sound()',
    '    def sound(self):',
    '        return ""',
    'class Dog(Animal):',
    '    def sound(self):',
    '        return "woof"',
    'class Puppy(Dog):',
    '    pass',
    'def walk(p: Puppy, a: Animal):',
    '    p.speak()',
    '    a.sound()',
  ),
}

describe('subclass / interface dispatch', () => {
  it('reads parents from class heads in several languages', async () => {
    const sym = (kind: any, name: string, signature: string) => ({ kind, name, signature, line: 1, endLine: 1, exported: true })
    expect(parentsIn(sym('class', 'A', 'export class A<T> extends B<T> implements C, D<E>'))).toEqual({ child: 'A', parents: ['B', 'C', 'D'] })
    expect(parentsIn(sym('class', 'Dog', 'class Dog(Animal, metaclass=Meta)'))).toEqual({ child: 'Dog', parents: ['Animal'] })
    expect(parentsIn(sym('class', 'W', 'class W : public Base, private Mixin'))).toEqual({ child: 'W', parents: ['Base', 'Mixin'] })
    expect(parentsIn(sym('impl', 'Display for Point', 'impl fmt::Display for Point'))).toEqual({ child: 'Point', parents: ['Display'] })
    expect(parentsIn(sym('interface', 'I', 'public interface I extends J, K'))).toEqual({ child: 'I', parents: ['J', 'K'] })
    expect(parentsIn(sym('function', 'f', 'function f()'))).toBeUndefined()
  })

  it('callers of Base.draw include calls on subclass instances that inherit it, not on ones that override it', async () => {
    write(SHAPES)
    const { repo, t } = await target('Base.draw')
    const r = callersOf(repo, t, { depth: 1 })
    const sites = r.nodes.flatMap((n) => n.sites.map((s) => `${s.line}:${s.how}`))
    expect(sites).toContain('13:super')
    const scene = r.nodes.filter((n) => n.file === 'src/scene.ts').flatMap((n) => n.sites.map((s) => `${s.line}:${s.how}`))
    expect(scene).toEqual(['4:s: Sub (inherits Base)', '6:new Deeper() (inherits Base)', '7:b: Base', '15:makeSub() → Sub (inherits Base)'])
    expect(r.overrides.map((c) => `${c.owner}.${c.name}`)).toEqual(['Special.draw'])
    expect(r.overridden.map((c) => `${c.owner}.${c.name}`)).toEqual(['Drawable.draw'])
    expect(hierarchyOf(repo).parents.get('Deeper')).toEqual(new Set(['Sub']))
  })

  it('callers of an override get base-typed calls as dispatch candidates, ranked first', async () => {
    write(SHAPES)
    const { repo, t } = await target('Special.draw')
    const r = callersOf(repo, t, { depth: 1 })
    expect(r.nodes.flatMap((n) => n.sites.map(at))).toEqual(['src/scene.ts:5'])
    const disp = r.possible.filter((s) => s.tier === 0).map((s) => `${s.line}:${s.how}`)
    expect(disp).toEqual(expect.arrayContaining(['7:b: Base → may dispatch to Special', '8:d: Drawable → may dispatch to Special']))
    expect(r.possible[0]!.tier).toBe(0)
    // super.draw() inside Special itself goes to Base.draw, never back to Special.draw
    expect(r.possible.some((x) => x.how === 'super')).toBe(false)
    expect(overridesOf(repo, t).overridden.map((c) => c.owner)).toEqual(['Drawable', 'Base'])
  })

  it('Python: self.x() in the base class may dispatch to an override; inherited calls through a grandchild', async () => {
    write(SHAPES)
    let { repo, t } = await target('Dog.sound')
    let r = callersOf(repo, t, { depth: 1 })
    expect(r.possible.filter((s) => s.tier === 0).map((s) => `${s.line}:${s.how}`)).toEqual(['3:self in Animal → may dispatch to Dog', '13:a: Animal → may dispatch to Dog'])
    expect(r.overridden.map((c) => c.owner)).toEqual(['Animal'])
    ;({ repo, t } = await target('Animal.speak'))
    r = callersOf(repo, t, { depth: 1 })
    expect(r.nodes.flatMap((n) => n.sites.map((s) => `${s.line}:${s.how}`))).toEqual(['12:p: Puppy (inherits Animal)'])
  })

  it('the tool names overrides and what a method overrides', async () => {
    write(SHAPES)
    let { output } = await run({ name: 'Base.draw' })
    expect(output).toContain('Overridden in: Special.draw src/shapes.ts:12 — calls on those instances go there instead.')
    expect(output).toContain('Overrides / implements: Drawable.draw src/shapes.ts:2')
    ;({ output } = await run({ name: 'Special.draw' }))
    expect(output).toMatch(/src\/scene\.ts:7 in render│ b\.draw\(\)   ‹b: Base → may dispatch to Special›/)
  })
})
