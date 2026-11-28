/**
 * BL-071: code navigation on top of the repo map's parse cache and graph.
 *
 * - `outlineFile`: every declaration of a file, nested under its class / impl / namespace, with line ranges
 * - `findSymbols`: where a name is declared (`name`, `Class.method`, `Type::fn`), with its source and the files using it
 * - `impactOf`: what depends on a file or symbol — the reverse import graph (plus "uses a name from" links), by depth
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import type { CodeSymbol, SymbolKind } from './symbols'
import { langOf, maskCode, LANG_LABEL } from './lang'
import { activeRepoMapParser, isTestPath, type LoadedRepo } from './repo-map'
import { declarationsOf } from './parse'
import { prepareTreeSitter } from './treesitter'

export const NAV_LIMITS = { maxMatches: 20, sourceMatches: 5, defaultSourceLines: 120, maxSourceLines: 600, maxDepth: 6, defaultDepth: 3, maxImpactFiles: 300, docLines: 12 }

/** languages that link files without import statements (packages, headers) */
const IMPLICIT = new Set<string>(['go', 'java', 'c', 'cpp'])
/** re-export hubs that are passed through when following a symbol */
const BARREL = /(?:^|\/)(?:index\.[cm]?[jt]sx?|__init__\.py|mod\.rs|lib\.rs)$/

const shortName = (n: string) => n.split(/::|\.|: /).pop()!.replace(/^~/, '')

/* ---------------------------------------------------------------- outline */

export interface OutlineEntry extends CodeSymbol {
  depth: number
}

/** declarations of one file in source order, with nesting depth from `parent` + line containment */
export function outlineSymbols(symbols: CodeSymbol[]): OutlineEntry[] {
  const sorted = [...symbols].sort((a, b) => a.line - b.line || b.endLine - a.endLine)
  const out: OutlineEntry[] = []
  const open: OutlineEntry[] = []
  for (const s of sorted) {
    while (open.length && open[open.length - 1]!.endLine < s.line) open.pop()
    let holder: OutlineEntry | undefined
    if (s.parent)
      for (let k = open.length - 1; k >= 0 && !holder; k--) {
        const o = open[k]!
        if ((o.name === s.parent || shortName(o.name) === s.parent) && o.endLine >= s.line) holder = o
      }
    const e: OutlineEntry = { ...s, depth: holder ? holder.depth + 1 : 0 }
    out.push(e)
    open.push(e)
  }
  return out
}

export function renderOutline(rel: string, src: string, symbols: CodeSymbol[]): string {
  const lines = src.split('\n').length
  const lang = langOf(rel)
  if (!symbols.length) return `${rel} — ${lines} lines${lang ? `, ${LANG_LABEL[lang]}` : ''}: no declarations found.`
  const entries = outlineSymbols(symbols)
  const out = [`${rel} — ${lines} lines${lang ? `, ${LANG_LABEL[lang]}` : ''}, ${symbols.length} declaration${symbols.length === 1 ? '' : 's'}. Lines are "start-end│ kind declaration"; exported names marked •.`]
  for (const e of entries) {
    const range = e.endLine > e.line ? `${e.line}-${e.endLine}` : String(e.line)
    const sig = e.signature || e.name
    const owner = e.parent && !e.depth ? `${e.parent} › ` : ''
    out.push(`${'  '.repeat(e.depth + 1)}${range.padStart(9)}│ ${e.exported ? '•' : ' '} ${e.kind.padEnd(9)} ${owner}${sig}`)
  }
  return out.join('\n')
}

/** outline straight from disk (no repo scan needed) */
export async function outlineFile(abs: string): Promise<{ src: string; symbols: CodeSymbol[] } | { error: string }> {
  const lang = langOf(abs)
  if (!lang) return { error: `${path.basename(abs)} is not a supported source file (TypeScript/JavaScript, Python, Go, Rust, Java, C/C++).` }
  const src = await fsp.readFile(abs, 'utf8')
  // BL-070c: same parser as the repo map (tree-sitter when turned on and loaded)
  const parser = await activeRepoMapParser()
  if (parser === 'tree-sitter') await prepareTreeSitter([{ lang, rel: abs }])
  return { src, symbols: declarationsOf(src, lang, { masked: maskCode(src, lang), file: abs, parser }).symbols }
}

/* ---------------------------------------------------------------- symbol lookup */

export interface SymbolMatch {
  file: string
  symbol: CodeSymbol
  /** exact match on the qualified name (or name + parent) rather than a looser one */
  exact: boolean
}

/** `buildRepoMap`, `Session.send`, `Engine::run`, `T.Method` (Go) — exact first, then case-insensitive */
export function findSymbols(repo: LoadedRepo, query: string, o: { kind?: SymbolKind; under?: string } = {}): { matches: SymbolMatch[]; suggestions: string[] } {
  const q = query.trim()
  const parts = q.split(/::|\.|#/)
  const name = parts.pop()!
  const owner = parts.length ? parts[parts.length - 1] : undefined
  const exact: SymbolMatch[] = []
  const loose: SymbolMatch[] = []
  const lname = name.toLowerCase()
  const near = new Map<string, number>()
  for (const f of repo.files) {
    if (o.under && !(f.path === o.under || f.path.startsWith(o.under.replace(/\/$/, '') + '/'))) continue
    for (const s of f.symbols) {
      if (o.kind && s.kind !== o.kind) continue
      const sn = shortName(s.name)
      const own = s.parent ?? (s.name.includes('.') || s.name.includes('::') ? s.name.split(/::|\./).slice(-2, -1)[0] : undefined)
      if (sn === name && (!owner || own === owner)) exact.push({ file: f.path, symbol: s, exact: true })
      else if (sn.toLowerCase() === lname && (!owner || own?.toLowerCase() === owner.toLowerCase())) loose.push({ file: f.path, symbol: s, exact: false })
      else if (lname.length >= 3 && (sn.toLowerCase().includes(lname) || (lname.length >= 4 && subsequence(lname, sn.toLowerCase())))) {
        const label = own ? `${own}.${sn}` : sn
        near.set(label, (near.get(label) ?? 0) + (s.exported ? 2 : 1))
      }
    }
  }
  const rankKind = (m: SymbolMatch) => (m.symbol.kind === 'method' ? 1 : 0) + (isTestPath(m.file) ? 2 : 0) + (m.symbol.exported ? 0 : 0.5)
  const matches = (exact.length ? exact : loose).sort((a, b) => rankKind(a) - rankKind(b) || a.file.localeCompare(b.file) || a.symbol.line - b.symbol.line)
  const suggestions = [...near.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, 8).map(([n]) => n)
  return { matches, suggestions }
}

/** every character of `q` appears in `s` in order (`rankfil` ~ `RankedFile`) */
function subsequence(q: string, s: string): boolean {
  let k = 0
  for (let j = 0; j < s.length && k < q.length; j++) if (s[j] === q[k]) k++
  return k === q.length && s[0] === q[0]
}

/**
 * files (other than the defining one) whose code uses `name` and can see it: importers of the file (also through
 * barrels such as index.ts) — or, for Go/Java/C/C++, any file of that language. Code first, then tests.
 */
export function usersOf(repo: LoadedRepo, file: string, name: string): string[] {
  const g = repo.graph
  const i = g.paths.indexOf(file)
  const lang = repo.byPath.get(file)?.lang
  const reach = new Set<number>()
  if (i >= 0) {
    const queue = [i]
    for (let q = 0; q < queue.length; q++) {
      const t = queue[q]!
      g.imports.forEach((outs, j) => {
        if (!outs.includes(t) || reach.has(j) || j === i) return
        reach.add(j)
        if (BARREL.test(g.paths[j]!)) queue.push(j)
      })
    }
  }
  const hits: string[] = []
  repo.files.forEach((f, k) => {
    if (f.path === file || !f.idents.includes(name)) return
    const j = g.paths.indexOf(f.path)
    if (reach.has(j) || (lang && IMPLICIT.has(lang) && f.lang === lang)) hits.push(f.path)
  })
  return hits.sort((a, b) => Number(isTestPath(a)) - Number(isTestPath(b)) || a.localeCompare(b))
}

/** the declaration's lines (with a leading doc comment / decorators), numbered like Read, cut at `maxLines` */
export function symbolSource(src: string, s: CodeSymbol, maxLines: number): { text: string; from: number; to: number; cut: boolean } {
  const lines = src.split('\n')
  let from = s.line
  // pull in the doc comment / attributes / decorators right above
  for (let k = s.line - 2, n = 0; k >= 0 && n < NAV_LIMITS.docLines; k--, n++) {
    const t = lines[k]!.trim()
    if (/^(\/\/|\/\*|\*|#\[|@|"""|''')/.test(t) || (t.startsWith('#') && !t.startsWith('#include') && !t.startsWith('#define'))) from = k + 1
    else break
  }
  const end = Math.max(s.endLine, s.line)
  const to = Math.min(end, from + maxLines - 1)
  const width = String(to).length
  const text = lines.slice(from - 1, to).map((l, k) => `${String(from + k).padStart(width)}│ ${l}`).join('\n')
  return { text, from, to, cut: to < end }
}

/* ---------------------------------------------------------------- impact */


export interface ImpactHit {
  file: string
  depth: number
  /** the file one step closer to the target */
  via: string
  /** `imports` or `uses <name>` */
  how: string
  test: boolean
}

export interface Impact {
  targets: string[]
  hits: ImpactHit[]
  /** more dependents existed past the cap */
  capped: boolean
  /** deepest level reached had more beyond `depth` */
  deeper: boolean
}

/**
 * Files that (transitively) depend on `targets`. Level 1 for a symbol is narrowed to files that use the name;
 * further levels follow the reverse import graph (and reference links: a file using a name defined in a dependent).
 */
export function impactOf(repo: LoadedRepo, targets: string[], o: { depth?: number; symbol?: string; max?: number } = {}): Impact {
  const g = repo.graph
  const depth = Math.min(NAV_LIMITS.maxDepth, Math.max(1, o.depth ?? NAV_LIMITS.defaultDepth))
  const max = o.max ?? NAV_LIMITS.maxImpactFiles
  const n = g.paths.length
  // reverse adjacency: to → [from, how]
  const rev: Array<Array<[number, string]>> = Array.from({ length: n }, () => [])
  g.imports.forEach((outs, from) => { for (const to of outs) rev[to]!.push([from, 'imports']) })
  // name links only where the language links files without imports (Go/Java packages, C/C++ headers);
  // in TS/JS/Python/Rust the imports are authoritative and a shared name is usually a coincidence
  g.refVia.forEach((m, from) => {
    const lang = repo.byPath.get(g.paths[from]!)!.lang
    if (!IMPLICIT.has(lang)) return
    for (const [to, name] of m) if (!g.imports[from]!.includes(to)) rev[to]!.push([from, `uses ${name}`])
  })
  const start = targets.map((t) => g.paths.indexOf(t)).filter((i) => i >= 0)
  const seen = new Set(start)
  const hits: ImpactHit[] = []
  let frontier = start
  let capped = false
  let deeper = false
  const mentions = (i: number) => !!o.symbol && repo.byPath.get(g.paths[i]!)!.idents.includes(o.symbol)
  for (let d = 1; d <= depth + 1 && frontier.length; d++) {
    const next: number[] = []
    // a barrel (index.ts, __init__.py, mod.rs) that re-exports the symbol is passed through, not reported
    const queue = [...frontier]
    for (let q = 0; q < queue.length; q++) {
      const t = queue[q]!
      for (const [from, how0] of rev[t]!) {
        if (seen.has(from)) continue
        let how = how0
        if (o.symbol) {
          // for a symbol, a direct dependent must actually mention it; deeper ones that do are marked
          if (d === 1 && !mentions(from)) {
            if (BARREL.test(g.paths[from]!)) { seen.add(from); queue.push(from) }
            continue
          }
          if (mentions(from)) how = how0 === 'imports' ? `imports, uses ${o.symbol}` : `uses ${o.symbol}`
        }
        if (d > depth) { deeper = true; break }
        if (hits.length >= max) { capped = true; break }
        seen.add(from)
        next.push(from)
        hits.push({ file: g.paths[from]!, depth: d, via: g.paths[t]!, how, test: isTestPath(g.paths[from]!) })
      }
    }
    frontier = next
  }
  return { targets: start.map((i) => g.paths[i]!), hits, capped, deeper }
}

export function renderImpact(imp: Impact, o: { label: string; depth: number }): string {
  if (!imp.hits.length) return `Nothing in the repo depends on ${o.label} (no importers or users found${imp.targets.length ? '' : '; target not found'}). Dynamic imports, reflection and config-based wiring are not tracked.`
  const code = imp.hits.filter((h) => !h.test)
  const tests = imp.hits.filter((h) => h.test)
  const out = [`Impact of ${o.label}: ${code.length} file${code.length === 1 ? '' : 's'} and ${tests.length} test${tests.length === 1 ? '' : 's'} depend on it (up to ${o.depth} level${o.depth === 1 ? '' : 's'}; static imports + name references).`]
  const byDepth = new Map<number, ImpactHit[]>()
  for (const h of code) (byDepth.get(h.depth) ?? byDepth.set(h.depth, []).get(h.depth)!).push(h)
  for (const [d, list] of [...byDepth.entries()].sort((a, b) => a[0] - b[0])) {
    out.push('', d === 1 ? 'Direct dependents:' : `Level ${d}:`)
    for (const h of list.sort((a, b) => a.file.localeCompare(b.file))) out.push(`  ${h.file}  (${h.how}${d > 1 ? ` ${h.via}` : ''})`)
  }
  if (tests.length) {
    out.push('', 'Tests to run:')
    for (const h of tests.sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file))) out.push(`  ${h.file}  (level ${h.depth}, ${h.how}${h.depth > 1 ? ` ${h.via}` : ''})`)
  }
  if (imp.capped) out.push('', `Stopped at ${imp.hits.length} files — narrow the target or lower depth.`)
  else if (imp.deeper) out.push('', `More dependents beyond level ${o.depth} — raise depth (max ${NAV_LIMITS.maxDepth}) to see them.`)
  return out.join('\n')
}
