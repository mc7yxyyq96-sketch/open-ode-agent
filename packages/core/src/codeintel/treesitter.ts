/**
 * BL-070c: optional tree-sitter parser for RepoMap / code tools (opt-in with `ODE_REPO_MAP_PARSER=tree-sitter`).
 *
 * The hand-written scanner (`symbols.ts`) stays the default and the fallback: tree-sitter is only used when the
 * optional packages `web-tree-sitter` (0.25.x) and `tree-sitter-wasms` (prebuilt grammars) can be loaded, and per file
 * the scanner answer wins whenever the tree has syntax errors and tree-sitter found fewer declarations. The output is
 * the same `CodeSymbol` shape (names, kinds, `exported`, `parent`, 1-based lines, one-line signature) so ranking,
 * rendering and the code tools need no changes; what improves is precision: exact end lines, multi-line heads,
 * every declarator of a `const a = …, b = …`, members behind macros / `#ifdef`, odd formatting the line scanner
 * misses. Imports and identifiers still come from the scanner (cheap and already good).
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CodeLang } from './lang'
import type { CodeSymbol, SymbolKind } from './symbols'

export type RepoMapParser = 'scanner' | 'tree-sitter'

/** `ODE_REPO_MAP_PARSER=tree-sitter` (or `treesitter` / `ts`) turns tree-sitter on; anything else = scanner */
export function repoMapParser(env: NodeJS.ProcessEnv = process.env): RepoMapParser {
  return /^(tree-?sitter|ts)$/i.test(env.ODE_REPO_MAP_PARSER?.trim() ?? '') ? 'tree-sitter' : 'scanner'
}

/** grammar file (in `tree-sitter-wasms/out`) per language; `.tsx` files use the tsx grammar */
const GRAMMAR: Record<CodeLang, string> = { ts: 'typescript', js: 'javascript', py: 'python', go: 'go', rust: 'rust', java: 'java', c: 'c', cpp: 'cpp' }
const grammarKey = (lang: CodeLang, file?: string) => (lang === 'ts' && file && /\.tsx$/i.test(file) ? 'tsx' : GRAMMAR[lang])

/* eslint-disable @typescript-eslint/no-explicit-any */
type TsNode = any

export interface TreeSitterStatus {
  available: boolean
  /** why it is not available (missing package, failed init) */
  reason?: string
  /** web-tree-sitter version in use */
  version?: string
  /** grammars loaded so far */
  grammars: string[]
}

interface Engine {
  Parser: any
  Language: any
  dir: string
  version?: string
  parsers: Map<string, any>
  failed: Set<string>
}

let enginePromise: Promise<Engine | undefined> | undefined
let lastReason: string | undefined

function resolveFrom(): NodeRequire {
  // `import.meta.url` is missing in some bundles; fall back to the working dir
  let here: NodeRequire
  try {
    here = createRequire(import.meta.url)
  } catch {
    here = createRequire(path.join(process.cwd(), 'noop.js'))
  }
  try {
    here.resolve('web-tree-sitter')
    return here
  } catch {
    // bundled into an app (the desktop main process): the optional packages sit next to @ode/core
    try {
      const fromCore = createRequire(here.resolve('@ode/core'))
      fromCore.resolve('web-tree-sitter')
      return fromCore
    } catch {
      return here
    }
  }
}

/** where the grammar `.wasm` files are: `ODE_TREE_SITTER_DIR`, else the `tree-sitter-wasms` package */
function grammarDir(req: NodeRequire): string | undefined {
  const own = process.env.ODE_TREE_SITTER_DIR?.trim()
  if (own) return existsSync(own) ? own : undefined
  try {
    return path.join(path.dirname(req.resolve('tree-sitter-wasms/package.json')), 'out')
  } catch {
    return undefined
  }
}

async function loadEngine(): Promise<Engine | undefined> {
  const req = resolveFrom()
  let entry: string
  try {
    entry = req.resolve('web-tree-sitter')
  } catch {
    lastReason = 'web-tree-sitter is not installed'
    return undefined
  }
  const dir = grammarDir(req)
  if (!dir) {
    lastReason = 'no tree-sitter grammars (install tree-sitter-wasms or set ODE_TREE_SITTER_DIR)'
    return undefined
  }
  try {
    // a computed specifier keeps bundlers from inlining the optional package
    const mod: any = await import(pathToFileURL(entry).href)
    const Parser = mod.Parser ?? mod.default?.Parser
    const Language = mod.Language ?? mod.default?.Language
    if (!Parser?.init || !Language?.load) throw new Error('unsupported web-tree-sitter version (need 0.25.x)')
    await Parser.init()
    let version: string | undefined
    try {
      version = req(path.join(path.dirname(entry), 'package.json')).version
    } catch {
      /* fine */
    }
    lastReason = undefined
    return { Parser, Language, dir, version, parsers: new Map(), failed: new Set() }
  } catch (e: any) {
    lastReason = `tree-sitter failed to start: ${String(e?.message ?? e).slice(0, 200)}`
    return undefined
  }
}

/** load the runtime once per process (and thread); `undefined` = not available (see `treeSitterStatus().reason`) */
export function loadTreeSitter(): Promise<Engine | undefined> {
  return (enginePromise ??= loadEngine().then((e) => (syncEngine = e)))
}

/** load the grammars needed for these files up front so `treeSitterSymbols` can stay synchronous */
export async function prepareTreeSitter(items: Array<{ lang: CodeLang; rel?: string }>): Promise<boolean> {
  const eng = await loadTreeSitter()
  if (!eng) return false
  const keys = new Set(items.map((it) => grammarKey(it.lang, it.rel)))
  for (const key of keys) {
    if (eng.parsers.has(key) || eng.failed.has(key)) continue
    try {
      const lang = await eng.Language.load(path.join(eng.dir, `tree-sitter-${key}.wasm`))
      const p = new eng.Parser()
      p.setLanguage(lang)
      eng.parsers.set(key, p)
    } catch {
      eng.failed.add(key)
    }
  }
  return true
}

/** for tests: forget the loaded runtime so the next call reads the environment again */
export function resetTreeSitter(): void {
  enginePromise = undefined
  syncEngine = undefined
  lastReason = undefined
}

export async function treeSitterStatus(): Promise<TreeSitterStatus> {
  const eng = await loadTreeSitter()
  if (!eng) return { available: false, reason: lastReason, grammars: [] }
  return { available: true, version: eng.version, grammars: [...eng.parsers.keys()].sort() }
}

/** set once `loadTreeSitter` resolved, so parsing can be synchronous */
let syncEngine: Engine | undefined

/**
 * Declarations of one file via tree-sitter, or `undefined` when the runtime/grammar is not loaded (call
 * `prepareTreeSitter` first) or parsing failed. `hasError` tells the caller the tree had syntax errors.
 */
export function treeSitterSymbols(src: string, lang: CodeLang, file?: string): { symbols: CodeSymbol[]; hasError: boolean } | undefined {
  return syncParse(src, lang, file)
}

function syncParse(src: string, lang: CodeLang, file?: string) {
  const eng = syncEngine
  if (!eng) return undefined
  const parser = eng.parsers.get(grammarKey(lang, file))
  if (!parser) return undefined
  let tree: any
  try {
    tree = parser.parse(src)
    if (!tree) return undefined
    const x = new Extract(src, lang, !!file && /\.(h|hh|hpp|hxx)$/i.test(file))
    x.top(tree.rootNode)
    return { symbols: x.out.sort((a, b) => a.line - b.line), hasError: !!tree.rootNode.hasError }
  } catch {
    return undefined
  } finally {
    tree?.delete?.()
  }
}
/* ------------------------------------------------------------------ extraction */

const MAX_SIG = 160
const UPPER = /^[A-Z][A-Z0-9_]*$/

function clipSig(text: string): string {
  let s = text.replace(/\s+/g, ' ').replace(/\s*(?:=>|=)\s*$/, '').trim()
  if (s.length > MAX_SIG) s = s.slice(0, MAX_SIG - 1).trimEnd() + '…'
  return s
}

interface Scope {
  name?: string
  kind?: SymbolKind
  exported: boolean
  depth: number
}

class Extract {
  out: CodeSymbol[] = []
  constructor(private src: string, private lang: CodeLang, private header: boolean) {}

  top(root: TsNode) {
    const l = this.lang
    if (l === 'ts' || l === 'js') this.tsList(root, undefined)
    else if (l === 'py') this.pyList(root, undefined)
    else if (l === 'go') this.goList(root)
    else if (l === 'rust') this.rsList(root, undefined)
    else if (l === 'java') this.javaList(root, undefined)
    else this.cList(root, undefined)
  }

  /** the head of a declaration: from `outer`'s start to the body (or its first lines when it has none) */
  private sig(outer: TsNode, body?: TsNode | null, trimColon = false): string {
    let text: string
    if (body) text = this.src.slice(outer.startIndex, body.startIndex)
    else {
      text = this.src.slice(outer.startIndex, outer.endIndex)
      const lines = text.split('\n')
      if (lines.length > 1) {
        // as many lines as it takes to close the parentheses (≤ 6)
        let paren = 0
        const keep: string[] = []
        for (const ln of lines.slice(0, 6)) {
          keep.push(ln)
          for (const ch of ln) paren += ch === '(' ? 1 : ch === ')' ? -1 : 0
          if (paren <= 0) break
        }
        text = keep.join(' ')
      }
      text = text.replace(/;\s*$/, '')
    }
    if (trimColon) text = text.replace(/:\s*$/, '')
    return clipSig(text)
  }

  private add(name: string, kind: SymbolKind, outer: TsNode, exported: boolean, scope: Scope | undefined, sig: string, at: TsNode = outer): CodeSymbol {
    const s: CodeSymbol = { name, kind, line: at.startPosition.row + 1, endLine: outer.endPosition.row + 1, signature: sig, exported, ...(scope?.name ? { parent: scope.name } : {}) }
    this.out.push(s)
    return s
  }

  /* ---------------------------------------------------------------- TS / JS */

  private tsList(list: TsNode, scope: Scope | undefined) {
    for (const child of list.namedChildren) this.tsStmt(child, child, false, scope)
  }

  private tsStmt(node: TsNode, outer: TsNode, exported: boolean, scope: Scope | undefined): void {
    const t = node.type
    if (t === 'export_statement') {
      const d = node.childForFieldName('declaration') ?? node.namedChildren.find((c: TsNode) => /declaration|^class$|^function/.test(c.type))
      if (d) this.tsStmt(d, outer, true, scope)
      return
    }
    if (t === 'ambient_declaration') {
      for (const c of node.namedChildren) this.tsStmt(c, outer, exported, scope)
      return
    }
    if (t === 'expression_statement') {
      const c = node.namedChildren[0]
      if (c?.type === 'internal_module') this.tsStmt(c, outer, exported, scope)
      return
    }
    const exp = scope ? exported && scope.exported : exported
    const name = node.childForFieldName('name')
    switch (t) {
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_signature':
        if (name) this.add(name.text, 'function', outer, exp, scope, this.sig(outer, node.childForFieldName('body')))
        return
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class':
      case 'interface_declaration': {
        if (!name) return
        const body = node.childForFieldName('body')
        const kind: SymbolKind = t === 'interface_declaration' ? 'interface' : 'class'
        this.add(name.text, kind, outer, exp, scope, this.sig(outer, body))
        if (body && (scope?.depth ?? 0) < 2) this.tsMembers(body, { name: name.text, kind, exported: exp, depth: (scope?.depth ?? 0) + 1 })
        return
      }
      case 'type_alias_declaration':
        if (name) this.add(name.text, 'type', outer, exp, scope, this.sig(outer, node.childForFieldName('value')))
        return
      case 'enum_declaration':
        if (name) this.add(name.text, 'enum', outer, exp, scope, this.sig(outer, node.childForFieldName('body')))
        return
      case 'internal_module':
      case 'module': {
        if (!name || name.type === 'string') return
        const body = node.childForFieldName('body')
        this.add(name.text, 'namespace', outer, exp, scope, this.sig(outer, body))
        if (body && (scope?.depth ?? 0) < 2) this.tsList(body, { name: name.text, kind: 'namespace', exported: exp, depth: (scope?.depth ?? 0) + 1 })
        return
      }
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const d of node.namedChildren) {
          if (d.type !== 'variable_declarator') continue
          const n = d.childForFieldName('name')
          if (n?.type !== 'identifier') continue
          const v = d.childForFieldName('value')
          const fn = !!v && /^(arrow_function|function_expression|function|generator_function)$/.test(v.type)
          if (!fn && !exp && !UPPER.test(n.text)) continue
          const one = node.namedChildren.length === 1
          const head = one ? outer : d
          let sig: string
          if (fn) sig = this.sig(head, v.childForFieldName('body'))
          else if (v && v.startPosition.row !== v.endPosition.row) sig = this.sig(head, v)
          else sig = this.sig(head)
          if (fn) sig = sig.replace(/\s*=>\s*$/, '')
          this.add(n.text, fn ? 'function' : 'const', outer, exp, scope, sig, one ? outer : d)
        }
        return
    }
  }

  private tsMembers(body: TsNode, scope: Scope) {
    for (const m of body.namedChildren) {
      if (!/^(method_definition|method_signature|abstract_method_signature)$/.test(m.type)) continue
      const name = m.childForFieldName('name')
      if (!name || name.type === 'computed_property_name') continue
      const mods = m.namedChildren.filter((c: TsNode) => c.type === 'accessibility_modifier').map((c: TsNode) => c.text).join(' ')
      const priv = /\b(private|protected)\b/.test(mods) || name.type === 'private_property_identifier'
      this.add(name.text, 'method', m, !priv && scope.exported, scope, this.sig(m, m.childForFieldName('body')))
    }
  }

  /* ---------------------------------------------------------------- Python */

  private pyList(block: TsNode, scope: Scope | undefined) {
    for (const c of block.namedChildren) {
      // the scanner sees through `if TYPE_CHECKING:` / `try:` / `with …:` blocks; so do we
      if (/^(if_statement|try_statement|with_statement|elif_clause|else_clause|except_clause|except_group_clause|finally_clause)$/.test(c.type)) {
        this.pyList({ namedChildren: c.namedChildren.filter((x: TsNode) => x.type === 'block' || /_clause$/.test(x.type)).flatMap((x: TsNode) => (x.type === 'block' ? x.namedChildren : [x])) }, scope)
        continue
      }
      let def = c
      if (c.type === 'decorated_definition') def = c.childForFieldName('definition') ?? c
      if (def.type === 'function_definition' || def.type === 'class_definition') {
        const name = def.childForFieldName('name')?.text
        if (!name) continue
        const pub = !name.startsWith('_') || /^__\w+__$/.test(name)
        const exported = pub && (scope ? scope.exported : true)
        const cls = def.type === 'class_definition'
        const body = def.childForFieldName('body')
        this.add(name, cls ? 'class' : scope ? 'method' : 'function', def, exported, scope, this.sig(def, body, true))
        if (cls && body && (scope?.depth ?? 0) < 2) this.pyList(body, { name, kind: 'class', exported, depth: (scope?.depth ?? 0) + 1 })
        continue
      }
      if (!scope && c.type === 'expression_statement') {
        const a = c.namedChildren[0]
        const left = a?.type === 'assignment' ? a.childForFieldName('left') : undefined
        if (left?.type === 'identifier' && /^[A-Z_][A-Z0-9_]*$/.test(left.text)) this.add(left.text, 'const', c, !left.text.startsWith('_'), undefined, this.sig(c))
      }
    }
  }

  /* ---------------------------------------------------------------- Go */

  private goList(root: TsNode) {
    const up = (n: string) => /^[A-Z]/.test(n)
    for (const c of root.namedChildren) {
      const name = c.childForFieldName('name')
      if (c.type === 'function_declaration' && name) this.add(name.text, 'function', c, up(name.text), undefined, this.sig(c, c.childForFieldName('body')))
      else if (c.type === 'method_declaration' && name) {
        const recv = c.childForFieldName('receiver')
        const ty = recv?.descendantsOfType?.('type_identifier')?.[0]?.text
        this.add(ty ? `${ty}.${name.text}` : name.text, 'method', c, up(name.text), undefined, this.sig(c, c.childForFieldName('body')))
      } else if (c.type === 'type_declaration') {
        const specs = c.namedChildren.filter((s: TsNode) => s.type === 'type_spec' || s.type === 'type_alias')
        for (const s of specs) {
          const n = s.childForFieldName('name')
          if (!n) continue
          const ty = s.childForFieldName('type')
          const kind: SymbolKind = ty?.type === 'struct_type' ? 'struct' : ty?.type === 'interface_type' ? 'interface' : 'type'
          const body = ty?.namedChildren.find((x: TsNode) => /field_declaration_list|method_spec_list/.test(x.type)) ?? (ty?.type === 'interface_type' ? ty : undefined)
          const head = specs.length === 1 ? c : s
          const sig = body ? this.src.slice(head.startIndex, ty.type === 'interface_type' ? ty.startIndex + 'interface'.length : body.startIndex) : undefined
          this.add(n.text, kind, specs.length === 1 ? c : s, up(n.text), undefined, sig !== undefined ? clipSig(sig) : this.sig(head))
        }
      } else if (c.type === 'const_declaration' || c.type === 'var_declaration') {
        const specs = c.namedChildren.filter((s: TsNode) => s.type === 'const_spec' || s.type === 'var_spec')
        for (const s of specs) {
          for (const n of s.namedChildren.filter((x: TsNode) => x.type === 'identifier')) {
            if (n.startIndex >= (s.childForFieldName('type')?.startIndex ?? s.childForFieldName('value')?.startIndex ?? Infinity)) break
            this.add(n.text, 'const', specs.length === 1 ? c : s, up(n.text), undefined, this.sig(specs.length === 1 ? c : s))
          }
        }
      }
    }
  }

  /* ---------------------------------------------------------------- Rust */

  private rsList(list: TsNode, scope: Scope | undefined) {
    const pub = (n: TsNode) => n.namedChildren.some((c: TsNode) => c.type === 'visibility_modifier')
    const depth = scope?.depth ?? 0
    for (const c of list.namedChildren) {
      const name = c.childForFieldName('name')
      const body = c.childForFieldName('body')
      const inImpl = scope && (scope.kind === 'impl' || scope.kind === 'trait')
      if (inImpl) {
        if ((c.type === 'function_item' || c.type === 'function_signature_item') && name) {
          const viaTrait = scope.kind === 'trait' || !!scope.name?.includes(': ')
          this.add(name.text, 'method', c, viaTrait ? scope.exported : pub(c), scope, this.sig(c, body))
        }
        continue
      }
      switch (c.type) {
        case 'function_item':
        case 'function_signature_item':
          if (name) this.add(name.text, 'function', c, pub(c), scope, this.sig(c, body))
          break
        case 'struct_item':
        case 'union_item':
        case 'enum_item':
        case 'type_item':
        case 'const_item':
        case 'static_item': {
          if (!name) break
          const kind: SymbolKind = c.type === 'enum_item' ? 'enum' : c.type === 'type_item' ? 'type' : c.type === 'const_item' || c.type === 'static_item' ? 'const' : 'struct'
          this.add(name.text, kind, c, pub(c), scope, this.sig(c, body ?? (kind === 'const' ? c.childForFieldName('value') : undefined)))
          break
        }
        case 'macro_definition':
          if (name) this.add(name.text, 'macro', c, true, scope, this.sig(c, c.namedChildren.find((x: TsNode) => x.type === 'macro_rule')))
          break
        case 'trait_item':
          if (name) {
            this.add(name.text, 'trait', c, pub(c), scope, this.sig(c, body))
            if (body && depth < 2) this.rsList(body, { name: name.text, kind: 'trait', exported: pub(c), depth: depth + 1 })
          }
          break
        case 'mod_item':
          if (name && body) {
            this.add(name.text, 'module', c, pub(c), scope, this.sig(c, body))
            if (depth < 2) this.rsList(body, { name: name.text, kind: 'module', exported: pub(c), depth: depth + 1 })
          }
          break
        case 'impl_item': {
          const ty = c.childForFieldName('type')
          if (!ty) break
          const base = (n: TsNode) => (n.type === 'generic_type' ? (n.childForFieldName('type') ?? n) : n).text.replace(/^&?(?:mut\s+)?/, '').trim()
          const target = base(ty.type === 'reference_type' ? (ty.childForFieldName('type') ?? ty) : ty)
          const tr = c.childForFieldName('trait')
          const iname = tr ? `${target}: ${base(tr)}` : target
          this.add(iname, 'impl', c, true, scope, this.sig(c, body))
          if (body && depth < 2) this.rsList(body, { name: iname, kind: 'impl', exported: true, depth: depth + 1 })
          break
        }
      }
    }
  }

  /* ---------------------------------------------------------------- Java */

  private javaList(list: TsNode, scope: Scope | undefined) {
    const depth = scope?.depth ?? 0
    for (const c of list.namedChildren) {
      if (c.type === 'enum_body_declarations') {
        this.javaList(c, scope)
        continue
      }
      const mods = c.namedChildren.find((x: TsNode) => x.type === 'modifiers')?.text ?? ''
      const pub = /\bpublic\b/.test(mods) || (scope?.kind === 'interface' && !/\bprivate\b/.test(mods))
      const name = c.childForFieldName('name')
      if (!name) continue
      const body = c.childForFieldName('body')
      const ck: Record<string, SymbolKind> = { class_declaration: 'class', record_declaration: 'class', interface_declaration: 'interface', annotation_type_declaration: 'interface', enum_declaration: 'enum' }
      const kind = ck[c.type]
      if (kind) {
        this.add(name.text, kind, c, pub, scope, this.sig(c, body), this.afterAnnotations(c))
        if (body && depth < 2) this.javaList(body, { name: name.text, kind, exported: pub, depth: depth + 1 })
      } else if (scope && (c.type === 'method_declaration' || c.type === 'constructor_declaration' || c.type === 'compact_constructor_declaration')) {
        this.add(name.text, 'method', c, pub, scope, this.sig(c, body), this.afterAnnotations(c))
      }
    }
  }

  /** Java: the line after leading annotations (the scanner reports the declaration line, not `@Override`) */
  private afterAnnotations(c: TsNode): TsNode {
    const mods = c.namedChildren.find((x: TsNode) => x.type === 'modifiers')
    if (!mods) return c
    const words = mods.children.filter((x: TsNode) => !/annotation/.test(x.type))
    return words[0] ?? mods.nextSibling ?? c
  }

  /* ---------------------------------------------------------------- C / C++ */

  private cList(list: TsNode, scope: Scope | undefined) {
    const depth = scope?.depth ?? 0
    const inClass = !!scope && scope.kind !== 'namespace'
    for (const c of list.namedChildren) {
      const t = c.type
      if (/^preproc_(if|ifdef|else|elif|elifdef)$/.test(t)) {
        this.cList(c, scope)
        continue
      }
      if (t === 'template_declaration') {
        const inner = c.namedChildren.find((x: TsNode) => x.type !== 'template_parameter_list')
        if (inner) this.cDecl(inner, c, scope, depth, inClass)
        continue
      }
      if (t === 'linkage_specification') {
        const body = c.childForFieldName('body')
        if (body?.type === 'declaration_list') this.cList(body, scope)
        else if (body) this.cDecl(body, body, scope, depth, inClass)
        continue
      }
      this.cDecl(c, c, scope, depth, inClass)
    }
  }

  private cDecl(c: TsNode, outer: TsNode, scope: Scope | undefined, depth: number, inClass: boolean) {
    const t = c.type
    if ((t === 'preproc_def' || t === 'preproc_function_def') && !scope) {
      const n = c.childForFieldName('name')
      if (n) this.add(n.text, 'macro', c, this.header, undefined, clipSig(this.src.slice(c.startIndex, c.endIndex).split('\n')[0]!), c)
      // a macro's node ends after its newline
      if (n) this.out[this.out.length - 1]!.endLine = c.startPosition.row + 1
      return
    }
    if (t === 'namespace_definition') {
      const n = c.childForFieldName('name')
      const body = c.childForFieldName('body')
      if (n) this.add(n.text, 'namespace', outer, true, scope, this.sig(outer, body))
      if (body && depth < 2) this.cList(body, { name: n?.text, kind: 'namespace', exported: true, depth: depth + 1 })
      return
    }
    // struct / class / union / enum with a body (bare, in a typedef, or in a declaration `struct S {…} s;`)
    const spec = /^(struct|class|union|enum)_specifier$/.test(t) ? c : t === 'type_definition' || t === 'declaration' || t === 'field_declaration' ? c.childForFieldName('type') : undefined
    if (spec && /^(struct|class|union|enum)_specifier$/.test(spec.type) && spec.childForFieldName('body')) {
      const n = spec.childForFieldName('name')
      if (!n) return
      const body = spec.childForFieldName('body')
      const kind: SymbolKind = spec.type === 'class_specifier' ? 'class' : spec.type === 'enum_specifier' ? 'enum' : 'struct'
      this.add(n.text.replace(/\s+/g, ''), kind, outer, true, scope, this.sig(outer, body))
      if (kind !== 'enum' && depth < 2) this.cList(body, { name: n.text, kind, exported: true, depth: depth + 1 })
      return
    }
    const isDef = t === 'function_definition'
    if (!isDef && t !== 'declaration' && t !== 'field_declaration') return
    const fd = funcDeclarator(c.childForFieldName('declarator'))
    if (!fd) return
    // prototypes only count in headers and class bodies
    if (!isDef && !this.header && !inClass) return
    const id = fd.childForFieldName('declarator')
    // plain names only: function pointers (`(*cb)(…)`) are fields, not functions
    if (!id || !/^(identifier|field_identifier|qualified_identifier|destructor_name|operator_name|template_function)$/.test(id.type)) return
    const name = id.text.replace(/\s+/g, '')
    if (inClass && (id.type === 'qualified_identifier')) return
    const isStatic = c.namedChildren.some((x: TsNode) => x.type === 'storage_class_specifier' && x.text === 'static') && !inClass
    const body = c.childForFieldName('body')
    this.add(name, inClass ? 'method' : 'function', outer, !isStatic, scope, this.sig(outer, body))
  }
}

function funcDeclarator(d: TsNode | null): TsNode | undefined {
  for (let n = d, k = 0; n && k < 6; k++) {
    if (n.type === 'function_declarator') return n
    if (!/^(pointer|reference|parenthesized)_declarator$/.test(n.type)) return undefined
    n = n.childForFieldName('declarator') ?? n.namedChildren.find((x: TsNode) => /declarator/.test(x.type))
  }
  return undefined
}
