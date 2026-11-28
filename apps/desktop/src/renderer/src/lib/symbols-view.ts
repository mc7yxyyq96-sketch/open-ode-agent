// BL-257: the Symbols tool's text answer → a tree (one file) or a file-grouped list (a project search) for the tool card.
// The text stays the model's answer; this only reads it. Anything it can't read falls back to the plain output.

/** LSP kind words as the core prints them (longest first so "enum member" wins over "enum") */
const KINDS = ['type parameter', 'enum member', 'constructor', 'namespace', 'interface', 'property', 'constant', 'variable', 'function', 'operator', 'package', 'boolean', 'method', 'module', 'string', 'number', 'object', 'struct', 'array', 'event', 'field', 'class', 'enum', 'file', 'null', 'key', 'symbol']
const KIND_RE = KINDS.map((k) => k.replace(' ', '\\s')).join('|')

export type SymbolKindGroup = 'type' | 'function' | 'member' | 'constant' | 'variable' | 'module' | 'other'

/** colour group + one-letter badge for a kind word (LSP words and the code index's words) */
export function symbolKindStyle(kind: string): { group: SymbolKindGroup; letter: string } {
  const k = kind.toLowerCase()
  const letter = (s: string): { group: SymbolKindGroup; letter: string } => ({ group: GROUP.get(k) ?? 'other', letter: s })
  const L: Record<string, string> = {
    class: 'C', interface: 'I', struct: 'S', enum: 'E', 'type parameter': 'T', type: 'T', trait: 'T',
    function: 'ƒ', method: 'm', constructor: 'c', operator: 'o', event: 'e',
    property: 'p', field: 'f', 'enum member': 'e', key: 'k',
    constant: 'K', const: 'K', variable: 'v', string: 's', number: 'n', boolean: 'b', array: 'a', object: 'o', null: '∅',
    module: 'M', namespace: 'N', package: 'P', file: 'F',
  }
  return letter((Object.hasOwn(L, k) ? L[k] : undefined) ?? '•')
}
const GROUP = new Map<string, SymbolKindGroup>(Object.entries({
  class: 'type', interface: 'type', struct: 'type', enum: 'type', 'type parameter': 'type', type: 'type', trait: 'type',
  function: 'function', method: 'function', constructor: 'function', operator: 'function', event: 'function',
  property: 'member', field: 'member', 'enum member': 'member', key: 'member',
  constant: 'constant', const: 'constant',
  variable: 'variable', string: 'variable', number: 'variable', boolean: 'variable', array: 'variable', object: 'variable', null: 'variable',
  module: 'module', namespace: 'module', package: 'module', file: 'module',
} as Record<string, SymbolKindGroup>))

export interface SymbolNode {
  id: number
  kind: string
  name: string
  detail?: string
  line: number
  endLine?: number
  depth: number
  children: SymbolNode[]
}

export interface SymbolTreeView {
  mode: 'tree'
  file: string
  server: string
  /** "18 symbols" or "2 matches for "x"" as printed */
  count: number
  matches: boolean
  query?: string
  hiddenLocals: number
  roots: SymbolNode[]
  /** every node in print order */
  all: SymbolNode[]
  /** "… N more not shown" and similar tail notes */
  notes: string[]
}

export interface SymbolHit {
  path: string
  line?: number
  kind: string
  name: string
  container?: string
}

export interface SymbolSearchView {
  mode: 'search'
  query: string
  kindFilter?: string
  /** "in this project" / "in src" */
  scope?: string
  server?: string
  count: number
  libraries: number
  /** true: no language server, these come from the code index */
  index: boolean
  /** why there was no server (index mode) */
  why?: string
  files: Array<{ path: string; hits: SymbolHit[] }>
  notes: string[]
}

export type SymbolsView = SymbolTreeView | SymbolSearchView

const TREE_HEAD = /^Symbols in (.+?) \(([^()]+)\): (\d+) (symbols?|match(?:es)?)(?: for "(.*?)")?(?: \(parents shown for context\))?(?:, (\d+) locals? inside functions hidden)?\. Lines are /
const TREE_LINE = new RegExp(`^\\s*(\\d+)(?:-(\\d+))?│ ( *)(${KIND_RE}) +(.+)$`)
const SEARCH_HEAD = /^Symbols matching "(.*?)"(?: \((\w+)\))? (in .+?): (\d+) results? \((.+?)\)(?: \(\+(\d+) in libraries, not listed\))?\. Lines are /
const INDEX_HEAD = /^No language server \((.*)\) — (\d+) declarations? matching "(.*?)" from the code index/
const SEARCH_LINE = new RegExp(`^(.+?)(?::(\\d+))?  (${KIND_RE}|\\S+) +(.+?)(?:  \\(in (.+)\\))?$`)

/** the Symbols tool's output as a tree or a file list; undefined when it isn't one of those (errors, "no symbols", the outline fallback) */
export function parseSymbolsOutput(output: string | undefined): SymbolsView | undefined {
  if (!output) return undefined
  const lines = output.replace(/\r/g, '').split('\n')
  const head = lines[0] ?? ''
  const tm = TREE_HEAD.exec(head)
  if (tm) return parseTree(tm, lines.slice(1))
  const sm = SEARCH_HEAD.exec(head)
  if (sm) return parseSearch(lines.slice(1), { query: sm[1]!, ...(sm[2] ? { kindFilter: sm[2] } : {}), scope: sm[3]!, count: +sm[4]!, server: sm[5]!, libraries: sm[6] ? +sm[6] : 0, index: false })
  const im = INDEX_HEAD.exec(head)
  if (im) return parseSearch(lines.slice(1), { query: im[3]!, count: +im[2]!, libraries: 0, index: true, why: im[1]! })
  return undefined
}

function parseTree(m: RegExpExecArray, rest: string[]): SymbolTreeView | undefined {
  const all: SymbolNode[] = []
  const roots: SymbolNode[] = []
  const stack: SymbolNode[] = []
  const notes: string[] = []
  for (const l of rest) {
    const r = TREE_LINE.exec(l)
    if (!r) {
      if (l.trim()) notes.push(l.trim())
      continue
    }
    const depth = Math.floor(r[3]!.length / 2)
    const body = r[5]!.replace(/\s+$/, '')
    const dash = body.indexOf(' — ')
    const name = (dash < 0 ? body : body.slice(0, dash)).trim()
    const detail = dash < 0 ? undefined : body.slice(dash + 3).trim()
    const node: SymbolNode = { id: all.length, kind: r[4]!.replace(/\s/, ' '), name, ...(detail ? { detail } : {}), line: +r[1]!, ...(r[2] ? { endLine: +r[2] } : {}), depth, children: [] }
    while (stack.length && stack[stack.length - 1]!.depth >= depth) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) node.depth = parent.depth + 1
    else node.depth = 0
    ;(parent ? parent.children : roots).push(node)
    stack.push(node)
    all.push(node)
  }
  if (!all.length) return undefined
  const matches = m[4]!.startsWith('match')
  return { mode: 'tree', file: m[1]!, server: m[2]!, count: +m[3]!, matches, ...(m[5] !== undefined ? { query: m[5] } : {}), hiddenLocals: m[6] ? +m[6] : 0, roots, all, notes }
}

function parseSearch(rest: string[], base: Omit<SymbolSearchView, 'mode' | 'files' | 'notes'>): SymbolSearchView | undefined {
  const files: SymbolSearchView['files'] = []
  const by = new Map<string, SymbolHit[]>()
  const notes: string[] = []
  for (const l of rest) {
    const r = l.startsWith('…') || l.startsWith('(') || l.startsWith('[') ? null : SEARCH_LINE.exec(l)
    if (!r) {
      if (l.trim()) notes.push(l.trim().replace(/^\((.*)\)$/, '$1'))
      continue
    }
    const hit: SymbolHit = { path: r[1]!, ...(r[2] ? { line: +r[2] } : {}), kind: r[3]!.replace(/\s/, ' '), name: r[4]!, ...(r[5] ? { container: r[5] } : {}) }
    let list = by.get(hit.path)
    if (!list) {
      list = []
      by.set(hit.path, list)
      files.push({ path: hit.path, hits: list })
    }
    list.push(hit)
  }
  if (!files.length) return undefined
  return { mode: 'search', ...base, files, notes }
}

/** ids of nodes that have children (what "Collapse all" folds) */
export const foldable = (v: SymbolTreeView): number[] => v.all.filter((n) => n.children.length).map((n) => n.id)

/** does a name hit the filter query (same idea as the core: case-insensitive contains) */
export const nameHits = (name: string, q?: string): boolean => !!q && name.toLowerCase().includes(q.toLowerCase().trim())

/** the visible rows of the tree given the folded ids */
export function visibleNodes(v: SymbolTreeView, folded: ReadonlySet<number>): SymbolNode[] {
  const out: SymbolNode[] = []
  const walk = (n: SymbolNode) => {
    out.push(n)
    if (!folded.has(n.id)) for (const c of n.children) walk(c)
  }
  for (const r of v.roots) walk(r)
  return out
}

/** sorted declaration lines in one file (the peek panel's previous / next marks) */
export const treeMarks = (v: SymbolTreeView): number[] => [...new Set(v.all.map((n) => n.line))].sort((a, b) => a - b)
export const fileMarks = (hits: SymbolHit[]): number[] => [...new Set(hits.map((h) => h.line).filter((n): n is number => !!n))].sort((a, b) => a - b)
