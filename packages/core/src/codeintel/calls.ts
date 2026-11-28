/**
 * BL-071b: call tree on top of the repo scan. Finds call sites of a function / method / class in
 * masked source (so comments and strings never match), the function each site sits in, and — the
 * other way round — what a function calls. Receivers are resolved when the type is obvious
 * (`this.x()`, `self.x()`, `new X().y()`, `X.y()`, `x: X`, `x = new X()`, `f().y()` when `f` returns X);
 * other receivers are listed as "possible".
 */
import fs from 'node:fs'
import path from 'node:path'
import type { CodeSymbol } from './symbols'
import { maskCode } from './lang'
import { isTestPath, type LoadedRepo, type RepoFile } from './repo-map'
import { findSymbols, usersOf } from './navigate'

export const CALL_LIMITS = { defaultDepth: 2, maxDepth: 4, maxSites: 200, maxPossible: 15, maxPossibleAll: 40, possiblePerFile: 3, maxRefs: 40, maxOverrides: 12, maxCallees: 60, lineChars: 120 }

/** languages that link files without import statements (packages, headers) */
const IMPLICIT = new Set<string>(['go', 'java', 'c', 'cpp'])
const CALLABLE = new Set<CodeSymbol['kind']>(['function', 'method', 'const', 'class', 'struct', 'macro'])
/** words followed by `(` that are not calls */
const NOT_CALLS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'case', 'throw', 'try', 'sizeof', 'typeof', 'await', 'yield', 'delete', 'with',
  'function', 'def', 'fn', 'func', 'elif', 'except', 'lambda', 'assert', 'print', 'match', 'in', 'not', 'and', 'or', 'is', 'from', 'import', 'export', 'as',
  'super', 'this', 'self', 'void', 'instanceof', 'keyof', 'new', 'async', 'loop', 'unsafe', 'defer', 'go', 'select', 'synchronized', 'foreach', 'decltype', 'alignof', 'static_assert',
])

export interface Callable {
  file: string
  symbol: CodeSymbol
  /** short name (`run` for `Engine.run`) */
  name: string
  /** class / impl / receiver type for methods */
  owner?: string
}

export interface CallSite {
  file: string
  line: number
  /** the source line, trimmed */
  text: string
  /** innermost function / method holding the call (undefined = top level of the file) */
  caller?: Callable
  /** false = receiver type unknown, may be another method with the same name */
  certain: boolean
  /** how it was resolved: `call`, `this`, `new Engine()`, `e: Engine`, `Engine.`, `makeEngine()`, `receiver job` … */
  how: string
  /**
   * BL-071c, possible sites only: how likely the unknown receiver is ours —
   * 0 typed as a base class / interface (dynamic dispatch), 1 the file imports the declaration,
   * 2 the file reaches it through other imports, 3 no import path (often another method with the same name)
   */
  tier?: 0 | 1 | 2 | 3
}

export interface CallerNode {
  caller?: Callable
  file: string
  sites: CallSite[]
  /** callers of this caller (depth > 1) */
  children: CallerNode[]
  /** already shown higher up (recursion / cycle) */
  repeat?: boolean
}

export interface CallersResult {
  target: Callable
  nodes: CallerNode[]
  possible: CallSite[]
  possibleTotal: number
  /** BL-071c: possible sites left out of `possible` (no import path to the declaration, per-file cap, or include_possible: false) */
  possibleHidden: number
  /** why hidden ones were left out */
  possibleNote?: string
  sites: number
  capped: boolean
  /** BL-071c: the function passed around as a value (callbacks, handlers, `.bind`) — indirect calls */
  refs: CallSite[]
  refsTotal: number
  /** BL-071c: methods with the same name in subclasses / implementations (they replace this one for their instances) */
  overrides: Callable[]
  /** BL-071c: the base-class / interface methods this one overrides or implements */
  overridden: Callable[]
}

/** BL-071c: how to show call sites whose receiver type is unknown */
export type PossibleMode = 'auto' | 'all' | 'none'

export interface Callee {
  name: string
  /** receiver as written (`this`, `Engine`, `job` …) */
  receiver?: string
  lines: number[]
  /** resolved declaration(s) */
  target?: Callable
  certain: boolean
  children?: Callee[]
  repeat?: boolean
}

export interface CalleesResult {
  target: Callable
  callees: Callee[]
  /** names that resolve to nothing in the repo (library / builtin / unknown receiver) */
  external: Array<{ name: string; count: number }>
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const shortName = (n: string) => n.split(/::|\.|: /).pop()!.replace(/^~/, '')

export function callableOf(file: string, s: CodeSymbol): Callable {
  const parts = s.name.split(/::|\./)
  const owner = s.parent ?? (parts.length > 1 ? parts[parts.length - 2] : undefined)
  return { file, symbol: s, name: shortName(s.name), ...(s.kind === 'method' || owner ? { owner } : {}) }
}

export const callableLabel = (c: Callable) => (c.owner && c.symbol.kind !== 'class' ? `${c.owner}.${c.name}` : c.name)
const rangeOf = (s: CodeSymbol) => (s.endLine > s.line ? `${s.line}-${s.endLine}` : `${s.line}`)
const keyOf = (c: Callable) => `${c.file}:${c.symbol.line}:${c.name}`

/* ---------------------------------------------------------------- source cache */

export interface Source { lines: string[]; masked: string[]; text: string }
const sources = new Map<string, { stamp: string; src: Source }>()

function sourceOf(repo: LoadedRepo, f: RepoFile): Source | undefined {
  const abs = path.join(repo.root, f.path)
  const stamp = `${f.mtimeMs}:${f.size}`
  const hit = sources.get(abs)
  if (hit && hit.stamp === stamp) return hit.src
  let text: string
  try {
    text = fs.readFileSync(abs, 'utf8')
  } catch {
    return undefined
  }
  const masked = maskCode(text, f.lang)
  const src = { lines: text.split('\n'), masked: masked.split('\n'), text: masked }
  sources.set(abs, { stamp, src })
  if (sources.size > 400) sources.delete(sources.keys().next().value!)
  return src
}

/** last line of a multi-line `const x = defineTool({ … })` statement (the scanner records consts as one line) */
function statementEnd(masked: string[], from: number): number {
  let d = 0
  let opened = false
  for (let i = from - 1; i < masked.length && i < from - 1 + 5000; i++) {
    for (const ch of masked[i]!) {
      if (ch === '{' || ch === '(' || ch === '[') { d++; opened = true }
      else if (ch === '}' || ch === ')' || ch === ']') d--
    }
    if (opened && d <= 0) return i + 1
    if (!opened && /;\s*$/.test(masked[i]!)) return i + 1
  }
  return from
}

const spans = new WeakMap<RepoFile, CodeSymbol[]>()
/** the file's symbols, with multi-line const initialisers given their real range */
function spansOf(f: RepoFile, src: Source | undefined): CodeSymbol[] {
  const hit = spans.get(f)
  if (hit) return hit
  const out = f.symbols.map((s) => (s.kind === 'const' && s.endLine <= s.line && src && f.lang !== 'py' ? { ...s, endLine: statementEnd(src.masked, s.line) } : s))
  spans.set(f, out)
  return out
}

/** innermost function / method / multi-line const holding `line` (classes only when nothing smaller does) */
export function enclosing(f: RepoFile, line: number, src?: Source): Callable | undefined {
  let best: CodeSymbol | undefined
  let cls: CodeSymbol | undefined
  for (const s of src ? spansOf(f, src) : f.symbols) {
    if (s.line > line || s.endLine < line) continue
    if (s.kind === 'function' || s.kind === 'method' || (s.kind === 'const' && s.endLine > s.line) || s.kind === 'macro') {
      if (!best || s.endLine - s.line < best.endLine - best.line) best = s
    } else if (s.kind === 'class' || s.kind === 'struct' || s.kind === 'impl' || s.kind === 'trait') {
      if (!cls || s.endLine - s.line < cls.endLine - cls.line) cls = s
    }
  }
  const s = best ?? cls
  return s ? callableOf(f.path, s) : undefined
}

/* ---------------------------------------------------------------- targets */

/** callable declarations named `query` (`fn`, `Class.method`, `Type::fn`), code before tests */
export function findCallables(repo: LoadedRepo, query: string, under?: string): Callable[] {
  const { matches } = findSymbols(repo, query, under ? { under } : {})
  return matches.filter((m) => CALLABLE.has(m.symbol.kind)).map((m) => callableOf(m.file, m.symbol))
}

/* ---------------------------------------------------------------- receiver typing */

/** does `v` look like an instance of `T` somewhere in this file (`v: T`, `v = new T(`, `T v =`, Go `v *T`) */
function typedAs(masked: string, v: string, T: string): boolean {
  const V = esc(v)
  const t = esc(T)
  return (
    new RegExp(`\\b${V}\\s*\\??:\\s*&?(?:mut\\s+)?\\*?(?:Readonly<)?${t}\\b`).test(masked) ||
    new RegExp(`\\b${V}\\s*(?::=|=)\\s*(?:await\\s+)?(?:new\\s+|&)?${t}\\s*(?:<[^>]*>)?\\s*(?:[({]|::|\\.)`).test(masked) ||
    new RegExp(`(?:^|[(,\\s])${V}\\s+\\*?${t}\\b`, 'm').test(masked) ||
    new RegExp(`\\b${t}\\s*(?:<[^>]*>)?\\s*[*&]?\\s+${V}\\s*[=;,)]`).test(masked)
  )
}

/** the class a function returns, from its signature (`): Engine`, `-> Engine`, Go `) *Engine {`) */
function returnType(s: CodeSymbol): string | undefined {
  const m = /\)\s*(?::|->)\s*&?(?:mut\s+)?(?:Promise<)?([A-Za-z_$][\w$]*)/.exec(s.signature) ?? /\)\s*\*?([A-Z][\w]*)\s*\{?$/.exec(s.signature)
  return m?.[1]
}

function returnsOf(repo: LoadedRepo, fn: string): string[] {
  const out = new Set<string>()
  for (const f of repo.files) for (const s of f.symbols) if (shortName(s.name) === fn && (s.kind === 'function' || s.kind === 'method')) {
    const r = returnType(s)
    if (r) out.add(r)
  }
  return [...out]
}

interface Receiver { kind: 'none' | 'self' | 'super' | 'name' | 'new' | 'call' | 'expr'; name?: string }

/** what stands before `.name(` / `::name(` on the masked line */
function receiverOf(before: string): Receiver {
  const m = /(\?\.|\.|::|->)\s*$/.exec(before)
  if (!m || /\.\.\.\s*$/.test(before)) return { kind: 'none' }
  const head = before.slice(0, m.index).trimEnd()
  const id = /([A-Za-z_$][\w$]*)$/.exec(head)
  if (id) {
    const w = id[1]!
    if (w === 'this' || w === 'self' || w === 'Self' || w === 'cls') return { kind: 'self', name: w }
    if (w === 'super') return { kind: 'super' }
    return { kind: 'name', name: w }
  }
  if (head.endsWith(')')) {
    // match the parenthesis back
    let d = 0
    let k = head.length - 1
    for (; k >= 0; k--) {
      if (head[k] === ')') d++
      else if (head[k] === '(' && --d === 0) break
    }
    const pre = head.slice(0, Math.max(0, k)).trimEnd()
    const nw = /new\s+([A-Za-z_$][\w$]*)\s*(?:<[^<>]*>)?$/.exec(pre)
    if (nw) return { kind: 'new', name: nw[1] }
    const fn = /([A-Za-z_$][\w$]*)\s*(?:<[^<>]*>)?$/.exec(pre)
    if (fn) return { kind: 'call', name: fn[1] }
  }
  return { kind: 'expr' }
}

/* ---------------------------------------------------------------- class hierarchy (BL-071c) */

interface Hierarchy {
  /** type → direct parents (extends / implements / Python bases / C++ bases / Rust `impl Trait for Type`) */
  parents: Map<string, Set<string>>
  children: Map<string, Set<string>>
  /** owner → method names it declares */
  methods: Map<string, Set<string>>
}
const hierarchies = new WeakMap<LoadedRepo, Hierarchy>()

const typeNames = (list: string) =>
  list
    .replace(/<[^<>]*>/g, '').replace(/<[^<>]*>/g, '')
    .split(',')
    .map((x) => x.replace(/\b(?:public|private|protected|virtual|final)\b/g, '').trim().split(/[.\s:]+/).filter(Boolean).pop() ?? '')
    .filter((x) => /^[A-Za-z_$][\w$]*$/.test(x) && x !== 'object' && !x.includes('='))

/** the parents written in a class / interface / impl head */
export function parentsIn(s: CodeSymbol): { child: string; parents: string[] } | undefined {
  const sig = s.signature
  const name = shortName(s.name)
  if (s.kind === 'impl') {
    const m = /^impl(?:<[^>]*>)?\s+([\w:]+)(?:<[^>]*>)?\s+for\s+&?(?:mut\s+)?([\w:]+)/.exec(sig)
    return m ? { child: shortName(m[2]!), parents: [shortName(m[1]!)] } : undefined
  }
  if (!['class', 'struct', 'interface', 'trait'].includes(s.kind)) return undefined
  const parents: string[] = []
  const ext = /\bextends\s+(.*?)(?:\bimplements\b|\{|$)/.exec(sig)
  if (ext) parents.push(...typeNames(ext[1]!))
  const imp = /\bimplements\s+(.*?)(?:\{|$)/.exec(sig)
  if (imp) parents.push(...typeNames(imp[1]!))
  const py = /^class\s+[\w$]+\s*\(([^)]*)\)/.exec(sig)
  if (py) parents.push(...typeNames(py[1]!))
  const cpp = /^(?:class|struct)\s+[\w$]+(?:\s+final)?\s*:(?!:)\s*([^{]*)/.exec(sig)
  if (cpp && !ext) parents.push(...typeNames(cpp[1]!))
  const rs = /^(?:pub(?:\([^)]*\))?\s+)?trait\s+[\w$]+(?:<[^>]*>)?\s*:\s*([^{]*)/.exec(sig)
  if (rs) parents.push(...typeNames(rs[1]!.replace(/\+/g, ',')))
  return parents.length ? { child: name, parents: [...new Set(parents)].filter((p) => p !== name) } : { child: name, parents: [] }
}

export function hierarchyOf(repo: LoadedRepo): Hierarchy {
  const hit = hierarchies.get(repo)
  if (hit) return hit
  const h: Hierarchy = { parents: new Map(), children: new Map(), methods: new Map() }
  const add = (m: Map<string, Set<string>>, k: string, v: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v)
  for (const f of repo.files) for (const s of f.symbols) {
    const p = parentsIn(s)
    if (p) for (const q of p.parents) { add(h.parents, p.child, q); add(h.children, q, p.child) }
    if (s.kind === 'method') {
      const c = callableOf(f.path, s)
      if (c.owner) add(h.methods, c.owner, c.name)
    }
  }
  hierarchies.set(repo, h)
  return h
}

const walkTypes = (m: Map<string, Set<string>>, from: string) => {
  const out: string[] = []
  const seen = new Set([from])
  const q = [from]
  for (let i = 0; i < q.length && i < 500; i++) for (const n of m.get(q[i]!) ?? []) if (!seen.has(n)) { seen.add(n); out.push(n); q.push(n) }
  return out
}
export const subtypesOf = (h: Hierarchy, T: string) => walkTypes(h.children, T)
export const supertypesOf = (h: Hierarchy, T: string) => walkTypes(h.parents, T)

/** does a call of `name` on an `S` instance land on `T`'s method (S is T, or inherits it without an override on the way) */
function inheritsFrom(h: Hierarchy, S: string, T: string, name: string): boolean {
  if (S === T) return true
  if (h.methods.get(S)?.has(name)) return false
  const seen = new Set([S])
  const q = [S]
  for (let i = 0; i < q.length && i < 500; i++) {
    for (const p of h.parents.get(q[i]!) ?? []) {
      if (p === T) return true
      if (seen.has(p) || h.methods.get(p)?.has(name)) continue
      seen.add(p)
      q.push(p)
    }
  }
  return false
}

/** files that import `file`, directly or through other files (any depth) */
function reachOf(repo: LoadedRepo, file: string): Set<string> {
  const g = repo.graph
  const i = g.paths.indexOf(file)
  const out = new Set<string>([file])
  if (i < 0) return out
  const rev = new Map<number, number[]>()
  g.imports.forEach((outs, j) => { for (const t of outs) (rev.get(t) ?? rev.set(t, []).get(t)!).push(j) })
  const seen = new Set([i])
  const q = [i]
  for (let k = 0; k < q.length; k++) for (const j of rev.get(q[k]!) ?? []) if (!seen.has(j)) { seen.add(j); out.add(g.paths[j]!); q.push(j) }
  return out
}

/** declarations of method `name` in subtypes of `T` (overrides) and in its supertypes (what it overrides) */
export function overridesOf(repo: LoadedRepo, t: Callable): { overrides: Callable[]; overridden: Callable[] } {
  if (t.symbol.kind !== 'method' || !t.owner) return { overrides: [], overridden: [] }
  const h = hierarchyOf(repo)
  const subs = new Set(subtypesOf(h, t.owner))
  const sups = new Set(supertypesOf(h, t.owner))
  const overrides: Callable[] = []
  const overridden: Callable[] = []
  if (!subs.size && !sups.size) return { overrides, overridden }
  for (const f of repo.files) for (const s of f.symbols) {
    if (s.kind !== 'method' || shortName(s.name) !== t.name) continue
    const c = callableOf(f.path, s)
    if (!c.owner) continue
    if (subs.has(c.owner)) overrides.push(c)
    else if (sups.has(c.owner)) overridden.push(c)
  }
  const order = (a: Callable, b: Callable) => Number(isTestPath(a.file)) - Number(isTestPath(b.file)) || a.file.localeCompare(b.file) || a.symbol.line - b.symbol.line
  return { overrides: overrides.sort(order), overridden: overridden.sort(order) }
}

/* ---------------------------------------------------------------- callers */

/** call sites of `t` across the repo: certain ones, and "possible" ones whose receiver type is unknown */
export function callSitesOf(repo: LoadedRepo, t: Callable): { certain: CallSite[]; possible: CallSite[] } {
  const certain: CallSite[] = []
  const possible: CallSite[] = []
  const isClass = t.symbol.kind === 'class' || t.symbol.kind === 'struct'
  const isMethod = t.symbol.kind === 'method' && !!t.owner
  const visible = new Set([t.file, ...usersOf(repo, t.file, t.name)])
  const defLang = repo.byPath.get(t.file)?.lang
  const defStem = path.basename(t.file).replace(/\.[^.]+$/, '')
  const re = new RegExp(`(?<![\\w$])${esc(t.name)}\\s*(?:<[^<>()]*>)?\\s*(\\(|!\\()`, 'g')
  const returns = new Map<string, string[]>()
  const h = hierarchyOf(repo)
  const subs = new Set(isMethod ? subtypesOf(h, t.owner!) : [])
  const sups = new Set(isMethod ? supertypesOf(h, t.owner!) : [])
  // owners of same-named methods outside our hierarchy: a receiver typed as one of them is not ours
  const otherOwners = isMethod ? [...h.methods].filter(([o, ms]) => ms.has(t.name) && o !== t.owner && !subs.has(o) && !sups.has(o)).map(([o]) => o) : []
  const reach = reachOf(repo, t.file)
  for (const f of repo.files) {
    if (!f.idents.includes(t.name)) continue
    if (isMethod && f.lang !== defLang && !(['ts', 'js'].includes(f.lang) && ['ts', 'js'].includes(defLang ?? ''))) continue
    const src = sourceOf(repo, f)
    if (!src) continue
    const declLines = new Set(f.symbols.filter((s) => shortName(s.name) === t.name).map((s) => s.line))
    const ownDecl = f.path !== t.file && f.symbols.some((s) => shortName(s.name) === t.name && s.kind !== 'method')
    const sees = visible.has(f.path) || (!!defLang && IMPLICIT.has(defLang) && f.lang === defLang)
    src.masked.forEach((ml, i) => {
      if (!ml.includes(t.name)) return
      re.lastIndex = 0
      for (let m; (m = re.exec(ml)); ) {
        const line = i + 1
        const before = ml.slice(0, m.index)
        if (/(?:function\s*\*?|def|fn|func|class|struct|interface|type|enum|trait|impl|macro_rules!)\s*$/.test(before)) continue
        // the declaration head itself (`run(job) {`, `func (t *T) Run(`), unless the line also calls it
        if (declLines.has(line) && !/[.:]\s*$/.test(before) && !/=|\breturn\b|\bnew\s+$/.test(before)) continue
        const r = receiverOf(before)
        const newCall = /\bnew\s+$/.test(before)
        let ok: boolean | undefined
        let how = 'call'
        let tier: CallSite['tier']
        if (isClass) {
          if (newCall) { ok = sees; how = 'new' }
          else if (r.kind === 'none' && (f.lang === 'py' || f.lang === 'rust' || f.lang === 'go')) { ok = sees; how = 'constructor' }
          else continue
        } else if (isMethod) {
          const T = t.owner!
          // BL-071c: the class hierarchy decides where a call on a sub/super type lands
          const via = (S: string) => inheritsFrom(h, S, T, t.name)
          const above = (S: string) => sups.has(S) && h.methods.get(S)?.has(t.name) !== false
          if (r.kind === 'self') {
            // this.x() inside another class is that class's x — unless it inherits T's
            const own = enclosing(f, line, src)?.owner
            const cls = own ? f.symbols.find((s) => s.name === own && (s.kind === 'class' || s.kind === 'struct' || s.kind === 'impl')) : undefined
            const extendsT = !!own && own !== T && (subs.has(own) || !!(cls && new RegExp(`\\b(?:extends|implements)\\b[^{]*\\b${esc(T)}\\b|\\(\\s*${esc(T)}\\s*\\)`).test(cls.signature)))
            if (own && own !== T && extendsT && subs.has(own) && !via(own)) continue // the subclass overrides it: this.x() is its own x
            if (own && own !== T && !extendsT) {
              // this.x() in a base class whose x we override: dispatches here for our instances
              if (sups.has(own)) { ok = undefined; how = `${r.name} in ${own} → may dispatch to ${T}`; tier = 0 }
              else continue
            } else {
              ok = own === T && (f.path === t.file || f.symbols.some((s) => s.name === T)) ? true : undefined
              how = own && own !== T ? `${r.name}, ${own} extends ${T}` : r.name!
              if (own && own !== T) ok = true
            }
          }
          else if (r.kind === 'super') {
            const own = enclosing(f, line, src)?.owner
            if (own && subs.has(own)) {
              // super.x() lands on the nearest parent that declares x
              const first = supertypesOf(h, own).find((p) => p === T || h.methods.get(p)?.has(t.name))
              if (first && first !== T) continue
              ok = first === T ? true : undefined
            } else if (own && (own === T || f.symbols.some((s) => s.name === own && (s.kind === 'class' || s.kind === 'struct')))) continue // super.x() goes to a parent of its own class, never down to T
            else ok = undefined
            how = 'super'
          }
          else if (r.kind === 'name' && r.name === T) { ok = true; how = `${T}.` }
          else if (r.kind === 'name' && subs.has(r.name!) && via(r.name!)) { ok = true; how = `${r.name}. (inherits ${T})` }
          else if (r.kind === 'new') {
            if (r.name === T) { ok = true; how = `new ${T}()` }
            else if (subs.has(r.name!) && via(r.name!)) { ok = true; how = `new ${r.name}() (inherits ${T})` }
            else continue
          }
          else if (r.kind === 'call') {
            const rs = returns.get(r.name!) ?? returns.set(r.name!, returnsOf(repo, r.name!)).get(r.name!)!
            const sub = rs.find((x) => x !== T && subs.has(x) && via(x))
            const sup = rs.find((x) => above(x))
            if (rs.includes(T)) { ok = true; how = `${r.name}()` }
            else if (sub) { ok = true; how = `${r.name}() → ${sub} (inherits ${T})` }
            else if (sup) { ok = undefined; how = `${r.name}() → ${sup}, may dispatch to ${T}`; tier = 0 }
            else if (rs.length) continue
            else how = `${r.name}() result`
          } else if (r.kind === 'name') {
            const n = r.name!
            const sub = typedAs(src.text, n, T) ? undefined : [...subs].find((x) => typedAs(src.text, n, x))
            const sup = [...sups].find((x) => typedAs(src.text, n, x))
            if (typedAs(src.text, n, T)) { ok = true; how = `${n}: ${T}` }
            else if (sub && via(sub)) { ok = true; how = `${n}: ${sub} (inherits ${T})` }
            else if (sub) continue // typed as a subclass that overrides it
            else if (sup) { ok = undefined; how = `${n}: ${sup} → may dispatch to ${T}`; tier = 0 }
            else if (otherOwners.some((o) => typedAs(src.text, n, o))) continue // typed as an unrelated class with its own method
            else how = `receiver ${n}`
          } else if (r.kind === 'none') {
            // Java / C++ / Kotlin-style implicit this inside the same class
            if (f.path === t.file && enclosing(f, line, src)?.owner === T && f.lang !== 'py' && f.lang !== 'rust') { ok = true; how = 'call' }
            else continue
          } else how = 'receiver'
        } else {
          // plain function
          if (r.kind === 'none') {
            if (ownDecl) continue
            ok = sees ? true : undefined
          } else if (r.kind === 'name') {
            const n = r.name!
            if (n === defStem || new RegExp(`\\*\\s*as\\s+${esc(n)}\\b|import\\s+${esc(n)}\\b|\\b${esc(n)}\\s*=\\s*require\\(`).test(src.text)) { ok = sees || n === defStem ? true : undefined; how = `${n}.` }
            else if (repo.files.some((g) => g.symbols.some((s) => s.name === n && (s.kind === 'class' || s.kind === 'struct' || s.kind === 'impl')))) continue
            else how = `receiver ${n}`
          } else continue
        }
        if (ok !== true && tier === undefined) tier = sees || f.path === t.file ? 1 : reach.has(f.path) ? 2 : 3
        const site: CallSite = { file: f.path, line, text: clip(src.lines[i]!.trim()), certain: ok === true, how, ...withCaller(enclosing(f, line, src)), ...(ok !== true ? { tier } : {}) }
        if (site.caller && keyOf(site.caller) === keyOf(t) && !isClass && site.line === t.symbol.line) continue
        ;(ok === true ? certain : possible).push(site)
      }
    })
  }
  const order = (a: CallSite, b: CallSite) => Number(isTestPath(a.file)) - Number(isTestPath(b.file)) || a.file.localeCompare(b.file) || a.line - b.line
  // BL-071c: dispatch through a base type first, then files that import the declaration, then ones that reach it, then the rest
  return { certain: certain.sort(order), possible: possible.sort((a, b) => (a.tier ?? 3) - (b.tier ?? 3) || order(a, b)) }
}

const withCaller = (c: Callable | undefined) => (c ? { caller: c } : {})
const clip = (s: string) => (s.length > CALL_LIMITS.lineChars ? s.slice(0, CALL_LIMITS.lineChars - 1) + '…' : s)

/* ---------------------------------------------------------------- indirect calls (BL-071c) */

/** lines that only name things (imports, re-exports, declarations of the name) */
const NAMING_LINE = /^\s*(?:import\b|from\s+\S+\s+import\b|export\s*(?:type\s*)?\{|export\s+\*|(?:pub\s+)?use\s|#\s*include\b|package\s)|\brequire\s*\(/
/** `const { a, b } = …` / `[a, b] = …` destructuring: names there are new bindings */
const DESTRUCTURE = /(?:\b(?:const|let|var)\s*)?[{[][^}\]]*[}\]]\s*=(?!=)/

/**
 * Places where `t` is used as a value instead of being called: passed as an argument (`arr.map(fn)`,
 * `on('x', fn)`, `setTimeout(this.tick)`), stored (`{ execute: fn }`, `handler = fn`, `callback=fn`), returned,
 * or bound (`fn.bind(…)`, `.call`, `.apply`). These are indirect calls a plain caller search misses.
 */
export function refSitesOf(repo: LoadedRepo, t: Callable): CallSite[] {
  const kind = t.symbol.kind
  if (kind === 'class' || kind === 'struct' || kind === 'macro') return []
  const isMethod = kind === 'method' && !!t.owner
  const T = t.owner
  const h = hierarchyOf(repo)
  const subs = new Set(isMethod ? subtypesOf(h, T!) : [])
  const visible = new Set([t.file, ...usersOf(repo, t.file, t.name)])
  const defLang = repo.byPath.get(t.file)?.lang
  const defStem = path.basename(t.file).replace(/\.[^.]+$/, '')
  const out: CallSite[] = []
  const re = new RegExp(`(?<![\\w$])${esc(t.name)}(?![\\w$])`, 'g')
  for (const f of repo.files) {
    if (!f.idents.includes(t.name)) continue
    if (defLang && f.lang !== defLang && !(['ts', 'js'].includes(f.lang) && ['ts', 'js'].includes(defLang))) continue
    const sees = visible.has(f.path) || (!!defLang && IMPLICIT.has(defLang) && f.lang === defLang)
    if (!sees && !isMethod) continue
    const ownDecl = f.path !== t.file && f.symbols.some((s) => shortName(s.name) === t.name && s.kind !== 'method')
    if (ownDecl && !isMethod) continue
    const src = sourceOf(repo, f)
    if (!src) continue
    const declLines = new Set(f.symbols.filter((s) => shortName(s.name) === t.name).map((s) => s.line))
    src.masked.forEach((ml, i) => {
      if (!ml.includes(t.name) || NAMING_LINE.test(ml)) return
      const line = i + 1
      re.lastIndex = 0
      for (let m; (m = re.exec(ml)); ) {
        const after = ml.slice(m.index + t.name.length)
        // a call, generic call, macro, or a property / path going further
        if (/^\s*(?:<[^<>()]*>\s*)?!?\(/.test(after)) continue
        const bound = /^\s*\.\s*(?:bind|call|apply)\s*\(/.test(after)
        if (!bound && !/^\s*(?:[),;\]}]|$|\?\?|\|\||&&|\?(?!\.)|:(?!:))/.test(after)) continue
        const before = ml.slice(0, m.index)
        if (/(?:\b(?:function\s*\*?|def|fn|func|class|struct|interface|type|enum|trait|impl|typeof|keyof|async|get|set|static|let|const|var)|\*)\s*$/.test(before)) continue
        if (declLines.has(line) && !bound && !/[=(,]\s*(?:this\.|self\.)?$/.test(before)) continue
        // what holds the value: strip the receiver (`this.`, `obj.`, `ns.`) first
        const r = receiverOf(before)
        let lead = before
        let how: string
        let ok: boolean | undefined
        if (r.kind === 'none') {
          if (isMethod) continue // a bare name is not this method (except Java/C++ method refs, not tracked)
          ok = true
        } else if (isMethod) {
          const own = enclosing(f, line, src)?.owner
          if (r.kind === 'self') ok = !!own && (own === T || (subs.has(own) && inheritsFrom(h, own, T!, t.name)))
          else if (r.kind === 'name') ok = r.name === T || (subs.has(r.name!) && inheritsFrom(h, r.name!, T!, t.name)) || typedAs(src.text, r.name!, T!)
          else ok = false
          if (!ok) continue
        } else {
          const n = r.kind === 'name' ? r.name! : ''
          if (!n || !(n === defStem || new RegExp(`\\*\\s*as\\s+${esc(n)}\\b|import\\s+${esc(n)}\\b|\\b${esc(n)}\\s*=\\s*require\\(`).test(src.text))) continue
          ok = true
        }
        if (r.kind !== 'none') lead = before.replace(/(?:[A-Za-z_$][\w$]*|\))\s*(?:\?\.|\.|::|->)\s*$/, '')
        const l = lead.trimEnd()
        // where the value goes
        if (bound) how = 'bound'
        else if (/[(,]$/.test(l)) {
          // `x == fn` / `fn,` inside an object literal / `{ a, fn }` / `[fn, …]`
          how = /\{[^{}()]*$/.test(l) ? 'property' : 'argument'
        }
        else if (/[[]$/.test(l)) how = 'in a list'
        else if (/\{$/.test(l)) {
          if (DESTRUCTURE.test(ml)) continue
          how = 'property'
        }
        else if (/(?<![=!<>])=$/.test(l)) {
          // keyword argument (`target=fn`) or assignment (`handler = fn`)
          if (DESTRUCTURE.test(ml.slice(0, m.index + t.name.length + 2))) continue
          how = /\([^()]*$/.test(l) ? 'argument' : 'assigned'
        }
        else if (/(?<!:):$/.test(l)) how = /\?[^:]*:$/.test(l) ? 'value' : 'property' // `{ execute: fn }`, `cond ? a : fn`
        else if (/(?:\breturn|=>|\?\?|\|\||&&|\?)$/.test(l)) how = /\breturn$/.test(l) || /=>$/.test(l) ? 'returned' : 'value'
        else continue
        if (/(?:[=!]==?)$/.test(l)) continue
        const site: CallSite = { file: f.path, line, text: clip(src.lines[i]!.trim()), certain: ok === true, how, ...withCaller(enclosing(f, line, src)) }
        if (out.some((o) => o.file === site.file && o.line === site.line)) continue
        out.push(site)
      }
    })
  }
  return out.sort((a, b) => Number(isTestPath(a.file)) - Number(isTestPath(b.file)) || a.file.localeCompare(b.file) || a.line - b.line)
}

/** BL-071c: the possible sites to list — dispatch / imported / reachable ones first, a few per file, the rest counted */
function pickPossible(possible: CallSite[], t: Callable, repo: LoadedRepo, mode: PossibleMode): { shown: CallSite[]; hidden: number; note?: string } {
  if (mode === 'none') return { shown: [], hidden: possible.length, ...(possible.length ? { note: 'not listed (include_possible: false)' } : {}) }
  if (mode === 'all') {
    const shown = possible.slice(0, CALL_LIMITS.maxPossibleAll)
    return { shown, hidden: possible.length - shown.length }
  }
  // a name many unrelated classes declare (send, get, run …): calls from files with no import path are mostly theirs
  const h = hierarchyOf(repo)
  const related = new Set(t.owner ? [t.owner, ...subtypesOf(h, t.owner), ...supertypesOf(h, t.owner)] : [])
  const others = [...h.methods].filter(([o, ms]) => ms.has(t.name) && !related.has(o)).length
  const common = others >= 1 || possible.length > CALL_LIMITS.maxPossible
  const shown: CallSite[] = []
  const perFile = new Map<string, number>()
  let unreachable = 0
  let capped = 0
  for (const s of possible) {
    if (s.tier === 3 && common) { unreachable++; continue }
    const n = perFile.get(s.file) ?? 0
    if (n >= CALL_LIMITS.possiblePerFile || shown.length >= CALL_LIMITS.maxPossible) { capped++; continue }
    perFile.set(s.file, n + 1)
    shown.push(s)
  }
  const why: string[] = []
  if (unreachable) why.push(`${unreachable} in files with no import path to ${t.file}${others ? ` (${others} other class${others === 1 ? '' : 'es'} declare${others === 1 ? 's' : ''} ${t.name})` : ''}`)
  if (capped) why.push(`${capped} more (at most ${CALL_LIMITS.possiblePerFile} per file, ${CALL_LIMITS.maxPossible} in all)`)
  return { shown, hidden: unreachable + capped, ...(why.length ? { note: why.join('; ') } : {}) }
}

export function callersOf(repo: LoadedRepo, target: Callable, o: { depth?: number; max?: number; possible?: PossibleMode; refs?: boolean } = {}): CallersResult {
  const depth = Math.min(CALL_LIMITS.maxDepth, Math.max(1, o.depth ?? CALL_LIMITS.defaultDepth))
  const max = o.max ?? CALL_LIMITS.maxSites
  let total = 0
  let capped = false
  const seen = new Set<string>([keyOf(target)])
  const group = (sites: CallSite[], d: number): CallerNode[] => {
    const nodes = new Map<string, CallerNode>()
    for (const s of sites) {
      if (total >= max) { capped = true; break }
      total++
      const k = s.caller ? keyOf(s.caller) : `${s.file}:top`
      const n = nodes.get(k) ?? nodes.set(k, { file: s.file, sites: [], children: [], ...withCaller(s.caller) }).get(k)!
      n.sites.push(s)
    }
    for (const n of nodes.values()) {
      if (!n.caller || n.caller.symbol.kind === 'class' || n.caller.symbol.kind === 'impl' || n.caller.symbol.kind === 'struct' || n.caller.symbol.kind === 'trait') continue
      const k = keyOf(n.caller)
      if (seen.has(k)) { n.repeat = true; continue }
      seen.add(k)
      if (d < depth && !capped) n.children = group(callSitesOf(repo, n.caller).certain, d + 1)
    }
    return [...nodes.values()]
  }
  const { certain, possible } = callSitesOf(repo, target)
  const nodes = group(certain, 1)
  const pick = pickPossible(possible, target, repo, o.possible ?? 'auto')
  const refs = o.refs === false ? [] : refSitesOf(repo, target)
  const ov = overridesOf(repo, target)
  return {
    target, nodes, possible: pick.shown, possibleTotal: possible.length, possibleHidden: pick.hidden, ...(pick.note ? { possibleNote: pick.note } : {}),
    sites: total, capped,
    refs: refs.slice(0, CALL_LIMITS.maxRefs), refsTotal: refs.length,
    overrides: ov.overrides.slice(0, CALL_LIMITS.maxOverrides), overridden: ov.overridden.slice(0, CALL_LIMITS.maxOverrides),
  }
}

/* ---------------------------------------------------------------- callees */

export function calleesOf(repo: LoadedRepo, target: Callable, o: { depth?: number } = {}): CalleesResult {
  const depth = Math.min(CALL_LIMITS.maxDepth, Math.max(1, o.depth ?? 1))
  const external = new Map<string, number>()
  const seen = new Set<string>([keyOf(target)])
  const walk = (t: Callable, d: number): Callee[] => {
    const f = repo.byPath.get(t.file)
    const src = f && sourceOf(repo, f)
    if (!f || !src) return []
    const sym = spansOf(f, src).find((s) => s.line === t.symbol.line && s.name === t.symbol.name) ?? t.symbol
    const body = src.masked.slice(sym.line - 1, Math.max(sym.endLine, sym.line))
    const found = new Map<string, Callee>()
    const imported = new Set((repo.graph.imports[repo.graph.paths.indexOf(f.path)] ?? []).map((i) => repo.graph.paths[i]!))
    body.forEach((ml, k) => {
      const line = t.symbol.line + k
      const re = /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\(/g
      for (let m; (m = re.exec(ml)); ) {
        const name = m[1]!
        if (NOT_CALLS.has(name)) continue
        const before = ml.slice(0, m.index)
        if (line === t.symbol.line && name === t.name) continue
        if (/(?:function\s*\*?|def|fn|func|class|struct)\s*$/.test(before)) continue
        // a nested declaration head (`run(x) {` as a method inside an object literal) is not a call
        if (f.symbols.some((s) => s.line === line && shortName(s.name) === name && s !== t.symbol)) continue
        const r = receiverOf(before)
        const recv = r.kind === 'self' ? r.name : r.kind === 'name' ? r.name : r.kind === 'new' ? `new ${r.name}()` : r.kind === 'call' ? `${r.name}()` : r.kind === 'super' ? 'super' : r.kind === 'expr' ? '…' : undefined
        const res = resolveCallee(repo, f, t, name, r, imported, /\bnew\s+$/.test(before))
        if (!res) { const e = recv ? `${recv}.${name}` : name; external.set(e, (external.get(e) ?? 0) + 1); continue }
        // one row per resolved declaration, whatever the receiver was written as
        const key = `${keyOf(res.target)}:${res.certain}`
        const hit = found.get(key)
        if (hit) { if (!hit.lines.includes(line)) hit.lines.push(line); continue }
        found.set(key, { name, ...(recv ? { receiver: recv } : {}), lines: [line], target: res.target, certain: res.certain })
      }
    })
    const list = [...found.values()].slice(0, CALL_LIMITS.maxCallees)
    for (const c of list) {
      if (!c.target || !c.certain || c.target.symbol.kind === 'class') continue
      const k = keyOf(c.target)
      if (seen.has(k)) { c.repeat = true; continue }
      seen.add(k)
      if (d < depth) c.children = walk(c.target, d + 1)
    }
    return list
  }
  const callees = walk(target, 1)
  return { target, callees, external: [...external.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) }
}

function resolveCallee(repo: LoadedRepo, f: RepoFile, t: Callable, name: string, r: Receiver, imported: Set<string>, isNew: boolean): { target: Callable; certain: boolean } | undefined {
  const decls: Array<{ file: string; s: CodeSymbol }> = []
  for (const g of repo.files) for (const s of g.symbols) if (shortName(s.name) === name && CALLABLE.has(s.kind)) decls.push({ file: g.path, s })
  if (!decls.length) return undefined
  const pick = (d: { file: string; s: CodeSymbol }, certain: boolean) => ({ target: callableOf(d.file, d.s), certain })
  const ownerOf = (d: { s: CodeSymbol }) => callableOf('', d.s).owner
  if (isNew || (r.kind === 'none' && /^[A-Z]/.test(name))) {
    const c = decls.find((d) => (d.s.kind === 'class' || d.s.kind === 'struct') && (d.file === f.path || imported.has(d.file)))
    if (c) return pick(c, true)
  }
  if (r.kind === 'self') {
    const m = decls.find((d) => d.s.kind === 'method' && ownerOf(d) === t.owner && d.file === f.path) ?? decls.find((d) => d.s.kind === 'method' && ownerOf(d) === t.owner)
    return m ? pick(m, true) : undefined
  }
  if (r.kind === 'name' || r.kind === 'new' || r.kind === 'call') {
    let T = r.kind === 'call' ? returnsOf(repo, r.name!)[0] : r.name!
    if (r.kind === 'name' && T && !decls.some((d) => ownerOf(d) === T)) {
      // a typed variable: find its class among the owners of same-named methods
      const owners = [...new Set(decls.map(ownerOf).filter(Boolean) as string[])]
      const src = sourceOf(repo, f)
      T = owners.find((o) => src && typedAs(src.text, r.name!, o)) ?? T
    }
    const m = T ? decls.find((d) => ownerOf(d) === T) : undefined
    if (m) return pick(m, true)
    // `util.log(` with `import * as util` / `import util` / a module name
    if (r.kind === 'name') {
      const src = sourceOf(repo, f)
      const ns = !!src && new RegExp(`\\*\\s*as\\s+${esc(r.name!)}\\b|import\\s+${esc(r.name!)}\\b|\\b${esc(r.name!)}\\s*=\\s*require\\(`).test(src.text)
      const fn = decls.filter((d) => d.s.kind !== 'method' && ((ns && imported.has(d.file)) || path.basename(d.file).replace(/\.[^.]+$/, '') === r.name))
      if (fn.length === 1) return pick(fn[0]!, true)
    }
    const methods = decls.filter((d) => d.s.kind === 'method')
    return methods.length === 1 ? pick(methods[0]!, false) : undefined
  }
  if (r.kind === 'none') {
    const local = decls.find((d) => d.file === f.path && d.s.kind !== 'method')
    if (local) return pick(local, true)
    const imp = decls.find((d) => imported.has(d.file) && d.s.kind !== 'method' && d.s.exported)
    if (imp) return pick(imp, true)
    if (IMPLICIT.has(f.lang)) {
      const same = decls.find((d) => repo.byPath.get(d.file)?.lang === f.lang && d.s.kind !== 'method')
      if (same) return pick(same, true)
      // implicit this in Java / C++
      const m = decls.find((d) => d.s.kind === 'method' && ownerOf(d) === t.owner)
      if (m) return pick(m, true)
    }
    const exported = decls.filter((d) => d.s.kind !== 'method' && d.s.exported)
    return exported.length === 1 ? pick(exported[0]!, false) : undefined
  }
  return undefined
}

/* ---------------------------------------------------------------- render */

const head = (c: Callable) => `${callableLabel(c)} (${c.symbol.kind}) · ${c.file}:${rangeOf(c.symbol)}`

export function renderCallers(r: CallersResult, o: { depth: number; others?: Callable[] }): string {
  const t = r.target
  const files = new Set<string>()
  const callers = new Set<string>()
  let tests = 0
  const count = (ns: CallerNode[]) => { for (const n of ns) { if (n.repeat && !n.sites.length) continue; files.add(n.file); callers.add(n.caller ? keyOf(n.caller) : `${n.file}:top`); if (isTestPath(n.file)) tests++; count(n.children) } }
  count(r.nodes)
  const direct = r.nodes.reduce((a, n) => a + n.sites.length, 0)
  const out: string[] = []
  if (!r.nodes.length) out.push(`No calls to ${callableLabel(t)} found — ${head(t)}.${r.possibleTotal || r.refsTotal ? '' : ' Reflection and string dispatch are not tracked.'}`)
  else out.push(`Callers of ${head(t)}: ${direct} call site${direct === 1 ? '' : 's'} in ${r.nodes.length} place${r.nodes.length === 1 ? '' : 's'}${tests ? ` (${tests} in tests)` : ''}, up to ${o.depth} level${o.depth === 1 ? '' : 's'}. Each caller is followed by its call lines "line│ code"; ↑ lines are callers of that caller.`)
  const walk = (ns: CallerNode[], ind: string, up: boolean) => {
    for (const n of ns) {
      const who = n.caller ? head(n.caller) : `(top level) · ${n.file}`
      out.push(`${ind}${up ? '↑ ' : '• '}${who}${n.repeat ? '  (already shown — recursion)' : ''}${isTestPath(n.file) ? '  [test]' : ''}`)
      for (const s of n.sites) out.push(`${ind}    ${String(s.line).padStart(4)}│ ${s.text}${s.how !== 'call' ? `   ‹${s.how}›` : ''}`)
      walk(n.children, ind + '    ', true)
    }
  }
  walk(r.nodes, '', false)
  const row = (s: CallSite, tag?: string) => `  ${s.file}:${s.line}${s.caller ? ` in ${callableLabel(s.caller)}` : ''}│ ${s.text}${tag ? `   ‹${tag}›` : ''}`
  if (r.refsTotal) {
    out.push('', `Passed as a value (${r.refsTotal}; callbacks, handlers, bound methods — called indirectly from there):`)
    for (const s of r.refs) out.push(row(s, s.how))
    if (r.refsTotal > r.refs.length) out.push(`  … ${r.refsTotal - r.refs.length} more`)
  }
  if (r.overridden.length) out.push('', `Overrides / implements: ${r.overridden.map((c) => `${callableLabel(c)} ${c.file}:${c.symbol.line}`).join(', ')} — calls typed as those may land here (listed under possible).`)
  if (r.overrides.length) out.push('', `Overridden in: ${r.overrides.map((c) => `${callableLabel(c)} ${c.file}:${c.symbol.line}`).join(', ')} — calls on those instances go there instead.`)
  if (r.possibleTotal) {
    out.push('', `Possible calls (${r.possibleTotal}; receiver type unknown — may be another ${t.name}):`)
    for (const s of r.possible) out.push(row(s, s.tier === 0 ? s.how : undefined))
    if (r.possibleHidden) out.push(`  … ${r.possibleNote ? `hidden: ${r.possibleNote}` : `${r.possibleHidden} more`}${r.possibleNote?.includes('include_possible: false') ? '' : ' — include_possible: true lists them'}`)
  }
  if (r.capped) out.push('', `Stopped at ${r.sites} call sites — lower depth or narrow with path.`)
  if (o.others?.length) out.push('', `Other declarations named ${t.name}: ${o.others.slice(0, 5).map((c) => `${callableLabel(c)} ${c.file}:${c.symbol.line}`).join(', ')} — pass "Class.method" or path to pick one.`)
  return out.join('\n')
}

export function renderCallees(r: CalleesResult, o: { depth: number; others?: Callable[] }): string {
  const t = r.target
  const out: string[] = []
  const n = r.callees.length
  out.push(n ? `Calls made by ${head(t)}: ${n} function${n === 1 ? '' : 's'} in this repo, up to ${o.depth} level${o.depth === 1 ? '' : 's'}. "→ callee (kind) · file:range  line N"; ? = receiver type guessed.` : `${head(t)} calls nothing declared in this repo.`)
  const walk = (cs: Callee[], ind: string) => {
    for (const c of cs) {
      const lines = `line${c.lines.length === 1 ? '' : 's'} ${c.lines.slice(0, 6).join(', ')}${c.lines.length > 6 ? ', …' : ''}`
      const via = c.receiver && c.target && c.receiver !== c.target.owner ? `  ‹${c.receiver}.›` : ''
      out.push(`${ind}${c.certain ? '→' : '?'} ${c.target ? head(c.target) : c.name}  ${lines}${via}${c.repeat ? '  (already shown)' : ''}`)
      if (c.children?.length) walk(c.children, ind + '    ')
    }
  }
  walk(r.callees, '  ')
  if (r.external.length) {
    const ext = r.external.slice(0, 20).map((e) => (e.count > 1 ? `${e.name} ×${e.count}` : e.name))
    out.push('', `Library / unresolved calls: ${ext.join(', ')}${r.external.length > 20 ? `, … (+${r.external.length - 20})` : ''}`)
  }
  if (o.others?.length) out.push('', `Other declarations named ${t.name}: ${o.others.slice(0, 5).map((c) => `${callableLabel(c)} ${c.file}:${c.symbol.line}`).join(', ')} — pass "Class.method" or path to pick one.`)
  return out.join('\n')
}

export function clearCallCache() {
  sources.clear()
}
