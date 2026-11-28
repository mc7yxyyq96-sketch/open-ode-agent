/**
 * BL-070: declaration scanner. Finds top-level declarations and class/impl/trait members for
 * TS/JS, Python, Go, Rust, Java and C/C++ from masked source (see `maskCode`), with 1-based line
 * ranges and a one-line signature. It is a lexer + brace/indent tracker, not a full parser: good
 * enough to outline a file, rank it and jump to a symbol.
 */
import { maskCode, type CodeLang } from './lang'

export type SymbolKind =
  | 'function' | 'method' | 'class' | 'interface' | 'type' | 'enum' | 'const'
  | 'struct' | 'trait' | 'impl' | 'module' | 'namespace' | 'macro'

export interface CodeSymbol {
  name: string
  kind: SymbolKind
  /** 1-based first line of the declaration */
  line: number
  /** 1-based last line (closing brace / end of the indented block); same as `line` when unknown */
  endLine: number
  /** the declaration head, whitespace collapsed, without the body */
  signature: string
  /** public API: `export`, `pub`, `public`, Go capitalised, Python without a leading `_` */
  exported: boolean
  /** enclosing class / impl / trait / namespace */
  parent?: string
}

interface Decl {
  name: string
  kind: SymbolKind
  exported: boolean
  /** its `{ … }` body holds members we list (class, interface, impl, trait, namespace) */
  container?: boolean
}

interface Scope {
  container: boolean
  name?: string
  kind?: SymbolKind
  exported?: boolean
  sym?: CodeSymbol
}

const MAX_SIG = 160
const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'case', 'new', 'throw', 'try', 'sizeof', 'typeof', 'await', 'yield', 'delete', 'with', 'super', 'this', 'function'])

const ID = '[A-Za-z_$][\\w$]*'

/* ------------------------------------------------------------------ TS / JS */

const TS_DECLS: Array<[RegExp, SymbolKind, boolean?]> = [
  [new RegExp(`^(export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})`), 'function'],
  [new RegExp(`^(export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?class\\s+(${ID})`), 'class', true],
  [new RegExp(`^(export\\s+)?(?:declare\\s+)?interface\\s+(${ID})`), 'interface', true],
  [new RegExp(`^(export\\s+)?(?:declare\\s+)?type\\s+(${ID})\\b[^=]*=`), 'type'],
  [new RegExp(`^(export\\s+)?(?:declare\\s+)?(?:const\\s+)?enum\\s+(${ID})`), 'enum'],
  [new RegExp(`^(export\\s+)?(?:declare\\s+)?(?:namespace|module)\\s+(${ID})`), 'namespace', true],
  [new RegExp(`^(export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+(${ID})`), 'const'],
]
const TS_MEMBER = new RegExp(`^((?:(?:public|private|protected|static|readonly|abstract|async|override|declare|get|set)\\s+)*)\\*?\\s*(#?${ID})\\s*\\??\\s*(?:<[^>]*>)?\\s*\\(`)
const ARROW = /=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>|=\s*(?:async\s+)?function\b/

function tsDecl(t: string, scope: Scope | undefined): Decl | undefined {
  if (scope) {
    if (!scope.container) return undefined
    if (scope.kind === 'namespace') {
      const d = tsDecl(t, undefined)
      return d ? { ...d, exported: d.exported && !!scope.exported } : undefined
    }
    const m = TS_MEMBER.exec(t)
    if (!m || CONTROL.has(m[2]!)) return undefined
    const mods = m[1] ?? ''
    const priv = /\b(private|protected)\b/.test(mods) || m[2]!.startsWith('#')
    return { name: m[2]!, kind: 'method', exported: !priv && !!scope.exported }
  }
  for (const [re, kind, container] of TS_DECLS) {
    const m = re.exec(t)
    if (!m) continue
    const k: SymbolKind = kind === 'const' && ARROW.test(t) ? 'function' : kind
    // module-local variables are noise unless they hold a function or a CONSTANT
    if (kind === 'const' && k === 'const' && !m[1] && !/^[A-Z][A-Z0-9_]*$/.test(m[2]!)) return undefined
    return { name: m[2]!, kind: k, exported: !!m[1] || /^export\s+default\b/.test(t), container }
  }
  return undefined
}

/* ------------------------------------------------------------------ Go */

function goDecl(t: string, scope: Scope | undefined, group: string | undefined): Decl | undefined {
  if (scope) return undefined
  const up = (n: string) => /^[A-Z]/.test(n)
  if (group) {
    const m = /^([A-Za-z_]\w*)\b/.exec(t)
    if (!m || m[1] === ')') return undefined
    const kind: SymbolKind = group === 'type' ? (/\binterface\b/.test(t) ? 'interface' : /\bstruct\b/.test(t) ? 'struct' : 'type') : 'const'
    return { name: m[1]!, kind, exported: up(m[1]!) }
  }
  let m = /^func\s+\(\s*(?:\w+\s+)?\*?\s*([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*([A-Za-z_]\w*)/.exec(t)
  if (m) return { name: `${m[1]}.${m[2]}`, kind: 'method', exported: up(m[2]!) }
  m = /^func\s+([A-Za-z_]\w*)/.exec(t)
  if (m) return { name: m[1]!, kind: 'function', exported: up(m[1]!) }
  m = /^type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+(struct|interface)?/.exec(t)
  if (m) return { name: m[1]!, kind: m[2] === 'struct' ? 'struct' : m[2] === 'interface' ? 'interface' : 'type', exported: up(m[1]!) }
  m = /^(?:const|var)\s+([A-Za-z_]\w*)/.exec(t)
  if (m) return { name: m[1]!, kind: 'const', exported: up(m[1]!) }
  return undefined
}

/* ------------------------------------------------------------------ Rust */

const RS_VIS = '(pub(?:\\s*\\([^)]*\\))?\\s+)?'
const RS_DECLS: Array<[RegExp, SymbolKind, boolean?]> = [
  [new RegExp(`^${RS_VIS}(?:default\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+"[^"]*"\\s+)?fn\\s+([A-Za-z_]\\w*)`), 'function'],
  [new RegExp(`^${RS_VIS}struct\\s+([A-Za-z_]\\w*)`), 'struct'],
  [new RegExp(`^${RS_VIS}union\\s+([A-Za-z_]\\w*)`), 'struct'],
  [new RegExp(`^${RS_VIS}enum\\s+([A-Za-z_]\\w*)`), 'enum'],
  [new RegExp(`^${RS_VIS}(?:unsafe\\s+)?trait\\s+([A-Za-z_]\\w*)`), 'trait', true],
  [new RegExp(`^${RS_VIS}type\\s+([A-Za-z_]\\w*)`), 'type'],
  [new RegExp(`^${RS_VIS}mod\\s+([A-Za-z_]\\w*)\\s*\\{`), 'module', true],
  [new RegExp(`^${RS_VIS}(?:const|static)\\s+(?:mut\\s+)?([A-Za-z_]\\w*)`), 'const'],
  [/^()macro_rules!\s*([A-Za-z_]\w*)/, 'macro'],
]

function rustDecl(t: string, scope: Scope | undefined): Decl | undefined {
  if (scope && !scope.container) return undefined
  if (scope && scope.kind !== 'module') {
    const m = new RegExp(RS_DECLS[0]![0].source).exec(t)
    if (!m) return undefined
    // trait items and trait impls are as public as the trait; inherent impls need `pub`
    const viaTrait = scope.kind === 'trait' || (scope.kind === 'impl' && !!scope.name?.includes(': '))
    return { name: m[2]!, kind: 'method', exported: viaTrait ? scope.exported !== false : !!m[1] }
  }
  const impl = /^(?:unsafe\s+)?impl\b\s*(?:<[^{]*?>)?\s*(.+?)\s*(?:where\b.*)?\{?$/.exec(t)
  if (impl) {
    const head = impl[1]!.replace(/\{$/, '').trim()
    const f = /\bfor\s+(.+)$/.exec(head)
    const target = (f ? f[1]! : head).replace(/<.*$/, '').replace(/^&?(?:mut\s+)?/, '').trim()
    const name = f ? `${target}: ${head.slice(0, f.index).trim().replace(/<.*$/, '')}` : target
    return { name, kind: 'impl', exported: true, container: true }
  }
  for (const [re, kind, container] of RS_DECLS) {
    const m = re.exec(t)
    if (m) return { name: m[2]!, kind, exported: !!m[1] || kind === 'macro', container }
  }
  return undefined
}

/* ------------------------------------------------------------------ Java */

const J_MODS = '(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp|synchronized|native|default|transient|volatile)\\s+)*'

function javaDecl(t: string, scope: Scope | undefined): Decl | undefined {
  if (t.startsWith('@') && !t.startsWith('@interface')) return undefined
  if (scope && !scope.container) return undefined
  const pub = /^(?:\w+\s+)*?public\b/.test(t) || (scope?.kind === 'interface' && !/\bprivate\b/.test(t))
  const c = new RegExp(`^${J_MODS}(class|interface|enum|record|@interface)\\s+([A-Za-z_]\\w*)`).exec(t)
  if (c) {
    const kind: SymbolKind = c[1] === 'class' || c[1] === 'record' ? 'class' : c[1] === 'enum' ? 'enum' : 'interface'
    return { name: c[2]!, kind, exported: pub, container: true }
  }
  if (!scope) return undefined
  const ctor = new RegExp(`^${J_MODS}([A-Za-z_]\\w*)\\s*\\(`).exec(t)
  if (ctor && ctor[1] === scope.name) return { name: ctor[1]!, kind: 'method', exported: pub }
  const m = new RegExp(`^${J_MODS}(?:<[^>]+>\\s+)?([\\w.$]+(?:<[^()]*>)?(?:\\[\\])*)\\s+([A-Za-z_]\\w*)\\s*\\(`).exec(t)
  if (!m || CONTROL.has(m[1]!) || CONTROL.has(m[2]!)) return undefined
  return { name: m[2]!, kind: 'method', exported: pub }
}

/* ------------------------------------------------------------------ C / C++ */

const C_FN = /^(?:template\s*<[^>]*>\s*)?((?:[A-Za-z_][\w:<>,]*[\s*&]+)+)(~?[A-Za-z_]\w*(?:::~?[A-Za-z_]\w*)*|operator\s*\S+)\s*\(/
const C_CTOR = /^(?:[A-Za-z_]\w*::)+(~?[A-Za-z_]\w*)\s*\(/
const C_TYPE_WORDS = new Set(['return', 'else', 'case', 'goto', 'delete', 'new', 'throw', 'using', 'typedef'])

function cDecl(t: string, scope: Scope | undefined, header: boolean): Decl | undefined {
  if (scope && !scope.container) return undefined
  let m = /^#\s*define\s+([A-Za-z_]\w*)/.exec(t)
  if (m) return scope ? undefined : { name: m[1]!, kind: 'macro', exported: header }
  if (/^extern\s*"C"\s*\{?$/.test(t)) return { name: '', kind: 'namespace', exported: true, container: true }
  m = /^namespace\s+([A-Za-z_][\w:]*)/.exec(t)
  if (m) return { name: m[1]!, kind: 'namespace', exported: true, container: true }
  m = /^(?:typedef\s+)?(?:template\s*<[^>]*>\s*)?(struct|class|union|enum(?:\s+class)?)\s+(?:\[\[[^\]]*\]\]\s*)?([A-Za-z_]\w*)\s*(?:final\s*)?(?::[^;{]*)?\{?$/.exec(t)
  if (m) {
    const kind: SymbolKind = m[1] === 'class' ? 'class' : m[1]!.startsWith('enum') ? 'enum' : 'struct'
    return { name: m[2]!, kind, exported: true, container: kind !== 'enum' }
  }
  // a prototype (`…);`) only counts in headers and class bodies; anything else must be a definition
  const proto = /;\s*$/.test(t)
  if (proto && !header && !scope) return undefined
  m = C_FN.exec(t)
  if (m) {
    const words = m[1]!.trim().split(/\s+/)
    if (words.some((w) => C_TYPE_WORDS.has(w)) || CONTROL.has(m[2]!)) return undefined
    const isStatic = words.includes('static') && (!scope || scope.kind === 'namespace')
    return { name: m[2]!.replace(/\s+/g, ''), kind: scope && scope.kind !== 'namespace' ? 'method' : 'function', exported: !isStatic }
  }
  m = C_CTOR.exec(t)
  if (m && (!scope || scope.kind === 'namespace')) return { name: t.slice(0, t.indexOf('(')).trim(), kind: 'function', exported: true }
  if (scope && scope.kind !== 'namespace') {
    m = /^(?:explicit\s+|virtual\s+|inline\s+)*(~?[A-Za-z_]\w*)\s*\(/.exec(t)
    if (m && (m[1] === scope.name || m[1] === `~${scope.name}`)) return { name: m[1]!, kind: 'method', exported: true }
  }
  return undefined
}

/* ------------------------------------------------------------------ helpers */

/**
 * Where the body `{` of a declaration that starts on line `idx` is: the first `{` outside parentheses
 * that isn't a TS type literal (`): { a: T } {`), within 6 lines. `undefined` = no body (`;` first, or
 * the head ended without one).
 */
function bodyBrace(masked: string[], idx: number, lang: CodeLang): { line: number; col: number } | undefined {
  let paren = 0
  let typeBraces = 0
  let last = ''
  const ts = lang === 'ts' || lang === 'js'
  for (let k = idx; k < Math.min(masked.length, idx + 6); k++) {
    const mk = masked[k]!
    for (let j = 0; j < mk.length; j++) {
      const ch = mk[j]!
      if (ch === '(' || ch === '[') paren++
      else if (ch === ')' || ch === ']') paren--
      else if (ch === '{' && paren <= 0) {
        if (ts && (typeBraces > 0 || ':|&<,'.includes(last))) typeBraces++
        else return { line: k, col: j }
      } else if (ch === '}' && typeBraces > 0) typeBraces--
      else if (ch === ';' && paren <= 0 && typeBraces === 0) return undefined
      if (ch !== ' ' && ch !== '\t') last = ch
    }
    if (paren <= 0 && typeBraces === 0 && !keepsGoing(mk, lang)) return undefined
  }
  return undefined
}

function clipSig(text: string): string {
  let s = text.replace(/\s+/g, ' ').replace(/\s*(?:=>|=)\s*$/, '').trim()
  if (s.length > MAX_SIG) s = s.slice(0, MAX_SIG - 1).trimEnd() + '…'
  return s
}

function headOf(decl: Decl, orig: string[], mk: string[], i: number, lang: CodeLang, body: { line: number; col: number } | undefined): string {
  if (decl.kind === 'macro' && lang !== 'rust') return clipSig(orig[i]!.trim())
  const sig = braceSignature(orig, mk, i, lang, body)
  // `const f = (a: A): B => …` → keep the parameters and return type, drop the body
  if ((lang === 'ts' || lang === 'js') && decl.kind === 'function' && /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\b/.test(sig)) {
    const k = sig.indexOf('=>')
    if (k > 0) return sig.slice(0, k).trimEnd()
  }
  return sig
}

/** the head of a brace-language declaration, up to its body (or the end of the head) */
function braceSignature(orig: string[], masked: string[], idx: number, lang: CodeLang, body: { line: number; col: number } | undefined): string {
  if (body) {
    const parts: string[] = []
    for (let k = idx; k <= body.line; k++) parts.push((k === body.line ? orig[k]!.slice(0, body.col) : orig[k]!).trim())
    return clipSig(parts.join(' '))
  }
  // no body: the head runs until the parentheses close (at most 6 lines)
  let paren = 0
  const parts: string[] = []
  for (let k = idx; k < Math.min(orig.length, idx + 6); k++) {
    parts.push(orig[k]!.trim())
    for (const ch of masked[k]!) {
      if (ch === '(') paren++
      else if (ch === ')') paren--
    }
    if (paren <= 0) break
  }
  return clipSig(parts.join(' ').replace(/;\s*$/, ''))
}

/** Python: the header up to the `:` that opens the block (joined over continuation lines) */
function pySignature(orig: string[], masked: string[], idx: number): string {
  let text = ''
  let depth = 0
  for (let k = idx; k < Math.min(orig.length, idx + 6); k++) {
    const mk = masked[k]!
    let cut = mk.length
    for (let j = 0; j < mk.length; j++) {
      const ch = mk[j]
      if (ch === '(' || ch === '[' || ch === '{') depth++
      else if (ch === ')' || ch === ']' || ch === '}') depth--
      else if (ch === ':' && depth === 0 && /^\s*(?:async\s+def|def|class)\b/.test(masked[idx]!)) { cut = j; break }
    }
    text += (text ? ' ' : '') + orig[k]!.slice(0, cut).trim()
    if (cut < mk.length || depth <= 0) break
  }
  return clipSig(text)
}

/* ------------------------------------------------------------------ brace languages */

/** the declaration continues on the next line (open parens, trailing operator, Allman-style `{` below) */
function keepsGoing(line: string, lang: CodeLang): boolean {
  let bal = 0
  for (const ch of line) {
    if (ch === '(' || ch === '[' || ch === '<') bal++
    else if (ch === ')' || ch === ']' || ch === '>') bal--
  }
  if (bal > 0) return true
  const t = line.trimEnd()
  if (/(?:[(,=:|&<)]|=>|\bextends|\bimplements|\bthrows\s+[\w., ]+|\bwhere\b.*|\bconst|\bnoexcept|\boverride)$/.test(t)) return true
  // Java / Rust / C: a head that does not end with `;` gets its `{` on a following line
  return (lang === 'java' || lang === 'rust' || lang === 'c' || lang === 'cpp') && !/;$/.test(t)
}

function scanBraces(src: string, masked: string, lang: CodeLang, header: boolean): CodeSymbol[] {
  const orig = src.split('\n')
  const mk = masked.split('\n')
  const out: CodeSymbol[] = []
  const stack: Scope[] = []
  /** body braces we are waiting for: "line:col" → the scope it opens */
  const bodies = new Map<string, Scope>()
  let goGroup: string | undefined
  for (let i = 0; i < mk.length; i++) {
    const line = mk[i]!
    const t = line.trim()
    if (!t) continue
    const top = stack[stack.length - 1]
    const eligible = stack.length === 0 || (stack.length <= 2 && stack.every((s) => s.container))
    if (lang === 'go' && !stack.length) {
      if (goGroup && /^\)/.test(t)) { goGroup = undefined; continue }
      const g = /^(const|var|type)\s*\($/.exec(t)
      if (g) { goGroup = g[1]; continue }
    }
    let decl: Decl | undefined
    if (eligible && !bodies.size) {
      if (lang === 'ts' || lang === 'js') decl = tsDecl(t, top)
      else if (lang === 'go') decl = goDecl(t, top, goGroup)
      else if (lang === 'rust') decl = rustDecl(t, top)
      else if (lang === 'java') decl = javaDecl(t, top)
      else decl = cDecl(t, top, header)
    }
    if (decl && (decl.name || decl.container)) {
      const body = decl.kind === 'macro' && lang !== 'rust' ? undefined : bodyBrace(mk, i, lang)
      let sym: CodeSymbol | undefined
      if (decl.name) {
        const parent = top?.name || undefined
        sym = { name: decl.name, kind: decl.kind, line: i + 1, endLine: i + 1, signature: headOf(decl, orig, mk, i, lang, body), exported: decl.exported, ...(parent ? { parent } : {}) }
        out.push(sym)
      }
      if (body) bodies.set(`${body.line}:${body.col}`, { container: !!decl.container, name: decl.name, kind: decl.kind, exported: decl.exported, sym })
    }
    for (let j = 0; j < line.length; j++) {
      const ch = line[j]
      if (ch === '{') {
        const key = `${i}:${j}`
        const scope = bodies.get(key)
        if (scope) bodies.delete(key)
        stack.push(scope ?? { container: false })
      } else if (ch === '}') {
        const s = stack.pop()
        if (s?.sym) s.sym.endLine = i + 1
      }
    }
    // a promised body that never came (malformed code): forget it after a few lines
    for (const [key] of bodies) if (Number(key.split(':')[0]) < i) bodies.delete(key)
  }
  return out
}

/* ------------------------------------------------------------------ Python */

function scanPython(src: string, masked: string): CodeSymbol[] {
  const orig = src.split('\n')
  const mk = masked.split('\n')
  const out: CodeSymbol[] = []
  const stack: Array<{ indent: number; cls: boolean; name: string; sym?: CodeSymbol; exported: boolean }> = []
  let lastCode = 0
  let bracket = 0
  for (let i = 0; i < mk.length; i++) {
    const line = mk[i]!
    const t = line.trim()
    if (!t) continue
    const continuation = bracket > 0
    for (const ch of line) {
      if (ch === '(' || ch === '[' || ch === '{') bracket++
      else if (ch === ')' || ch === ']' || ch === '}') bracket = Math.max(0, bracket - 1)
    }
    if (continuation) { lastCode = i + 1; continue }
    const indent = line.length - line.trimStart().length
    while (stack.length && stack[stack.length - 1]!.indent >= indent) {
      const s = stack.pop()!
      if (s.sym) s.sym.endLine = lastCode
    }
    lastCode = i + 1
    const top = stack[stack.length - 1]
    const eligible = !stack.length || (stack.length <= 2 && stack.every((s) => s.cls))
    const def = /^(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(t)
    const cls = /^class\s+([A-Za-z_]\w*)/.exec(t)
    if (def || cls) {
      const name = (def ?? cls)![1]!
      const pub = !name.startsWith('_') || /^__\w+__$/.test(name)
      const exported = pub && (top ? top.exported : true)
      let sym: CodeSymbol | undefined
      if (eligible) {
        sym = { name, kind: cls ? 'class' : top ? 'method' : 'function', line: i + 1, endLine: i + 1, signature: pySignature(orig, mk, i), exported, ...(top ? { parent: top.name } : {}) }
        out.push(sym)
      }
      stack.push({ indent, cls: !!cls, name, sym, exported })
      continue
    }
    if (!stack.length && indent === 0) {
      const c = /^([A-Z_][A-Z0-9_]*)\s*(?::[^=]*)?=(?!=)/.exec(t)
      if (c) out.push({ name: c[1]!, kind: 'const', line: i + 1, endLine: i + 1, signature: pySignature(orig, mk, i), exported: !c[1]!.startsWith('_') })
    }
  }
  for (const s of stack) if (s.sym) s.sym.endLine = lastCode
  return out
}

/** declarations of one source file (see the module comment for what is covered) */
export function extractSymbols(src: string, lang: CodeLang, o: { masked?: string; file?: string } = {}): CodeSymbol[] {
  const masked = o.masked ?? maskCode(src, lang)
  if (lang === 'py') return scanPython(src, masked)
  const header = !!o.file && /\.(h|hh|hpp|hxx)$/i.test(o.file)
  return scanBraces(src, masked, lang, header)
}
