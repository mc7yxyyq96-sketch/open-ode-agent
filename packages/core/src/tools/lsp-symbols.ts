/**
 * BL-072c: `Symbols` — declarations as the language server sees them. With a file `path` (and no `query`): that file's
 * symbol tree (kinds, line ranges, the server's detail such as types/signatures). With `query`: a project-wide symbol
 * search (workspace/symbol), optionally limited to a folder or file. Without a server both fall back to the code index,
 * labelled as such. CodeOutline / CodeSymbol stay scanner-based (instant, no server start).
 */
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { defineTool, truncate, type ToolContext } from './types'
import { rel, resolvePath } from './util'
import { listWorkspaceFiles } from './files'
import { inside, plural, poolOf } from './lsp'
import { fromUri, symbolKindName, type LspSymbol, type LspWorkspaceSymbol } from '../lsp/client'
import type { LspServerSpec } from '../lsp/servers'
import { outlineFile, renderOutline } from '../codeintel/navigate'
import { loadRepo } from '../codeintel/repo-map'

export const SYMBOLS_TOOL = 'Symbols'

export const SYMBOLS_LIMITS = { maxTreeLines: 300, defaultResults: 40, maxResults: 200, maxServers: 2, listFiles: 5_000 }

/** kind filter words → LSP SymbolKind numbers */
export const SYMBOL_KIND_FILTER = {
  class: [5],
  interface: [11],
  struct: [23],
  enum: [10],
  function: [12],
  method: [6, 9],
  property: [7, 8, 22],
  variable: [13, 14],
  constant: [14],
  module: [2, 3, 4],
  type: [5, 11, 23, 10, 26],
} as const
type KindFilter = keyof typeof SYMBOL_KIND_FILTER
const KIND_WORDS = Object.keys(SYMBOL_KIND_FILTER) as [KindFilter, ...KindFilter[]]

/** kinds whose children are locals (hidden from the tree unless they are declarations in their own right) */
const BODY_KINDS = new Set([6, 9, 12])
const LOCAL_KINDS = new Set([7, 8, 13, 14, 15, 16, 17, 18, 19, 20, 21])

const isLibrary = (cwd: string, abs: string) => !inside(cwd, abs) || /[\\/](node_modules|site-packages|\.venv|vendor|target)[\\/]/.test(abs) || /[\\/]go[\\/]pkg[\\/]mod[\\/]/.test(abs)

interface TreeLine { depth: number; s: LspSymbol }

/** flatten the tree; drop locals inside function/method bodies; keep a symbol if it or a descendant matches */
export function symbolTree(roots: LspSymbol[], o: { match?: (s: LspSymbol) => boolean; locals?: boolean } = {}): { lines: TreeLine[]; hidden: number; matched: number } {
  const lines: TreeLine[] = []
  let hidden = 0
  let matched = 0
  const visit = (s: LspSymbol, depth: number, inBody: boolean): TreeLine[] | null => {
    if (inBody && !o.locals && LOCAL_KINDS.has(s.kind)) {
      hidden++
      for (const c of s.children) countAll(c)
      return null
    }
    const kids: TreeLine[] = []
    for (const c of s.children) {
      const got = visit(c, depth + 1, inBody || BODY_KINDS.has(s.kind))
      if (got) kids.push(...got)
    }
    const self = !o.match || o.match(s)
    if (self && o.match) matched++
    if (!self && !kids.length) return null
    return [{ depth, s }, ...kids]
  }
  const countAll = (s: LspSymbol) => { hidden++; for (const c of s.children) countAll(c) }
  for (const r of roots) {
    const got = visit(r, 0, false)
    if (got) lines.push(...got)
  }
  return { lines, hidden, matched }
}

/** case-insensitive: exact name 0, prefix 1, contains 2, else (server's fuzzy match) 3 */
export function matchRank(name: string, query: string): number {
  const n = name.toLowerCase().replace(/\(.*$/, '')
  const q = query.toLowerCase().trim()
  if (!q) return 3
  if (n === q) return 0
  if (n.startsWith(q)) return 1
  if (n.includes(q)) return 2
  return 3
}

const oneLine = (s: string, max = 100) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export function renderSymbolTree(relPath: string, server: string, roots: LspSymbol[], o: { query?: string; kinds?: readonly number[]; locals?: boolean } = {}): string {
  const q = o.query?.trim()
  const match = q || o.kinds ? (s: LspSymbol) => (!q || matchRank(s.name, q) < 3) && (!o.kinds || o.kinds.includes(s.kind)) : undefined
  const { lines, hidden, matched } = symbolTree(roots, { ...(match ? { match } : {}), ...(o.locals ? { locals: true } : {}) })
  if (!lines.length) {
    if (match) return `No symbols in ${relPath} match${q ? ` "${q}"` : ''}${o.kinds ? ` (kind filter)` : ''} (${server}).`
    return `${relPath} (${server}): no symbols.`
  }
  const count = match ? `${matched} ${matched === 1 ? 'match' : 'matches'}${q ? ` for "${q}"` : ''} (parents shown for context)` : plural(lines.length, 'symbol')
  const out = [`Symbols in ${relPath} (${server}): ${count}${hidden && !match ? `, ${plural(hidden, 'local')} inside functions hidden` : ''}. Lines are "start-end│ kind name — detail".`]
  for (const { depth, s } of lines.slice(0, SYMBOLS_LIMITS.maxTreeLines)) {
    const a = s.range.start.line + 1
    const b = s.range.end.line + 1
    const range = b > a ? `${a}-${b}` : String(a)
    out.push(`${range.padStart(9)}│ ${'  '.repeat(depth)}${symbolKindName(s.kind).padEnd(11)} ${s.name}${s.detail ? ` — ${oneLine(s.detail)}` : ''}`)
  }
  if (lines.length > SYMBOLS_LIMITS.maxTreeLines) out.push(`… ${lines.length - SYMBOLS_LIMITS.maxTreeLines} more not shown — pass \`query\` or \`kind\` to narrow it.`)
  return out.join('\n')
}

/** the languages of the files under `abs`, most files first, with the newest file of each (the server's anchor) */
async function languagesUnder(ctx: ToolContext, abs: string, specs: (f: string) => LspServerSpec | undefined): Promise<Array<{ spec: LspServerSpec; files: number; anchor: string }>> {
  const listed = (await listWorkspaceFiles(abs, { limit: SYMBOLS_LIMITS.listFiles, signal: ctx.signal })).files
  const by = new Map<string, { spec: LspServerSpec; files: number; anchor: string; t: number }>()
  for (const f of listed) {
    if (/(^|[\\/])node_modules[\\/]/.test(f)) continue
    const full = path.join(abs, f)
    const spec = specs(full)
    if (!spec || ctx.readDenied?.(full, SYMBOLS_TOOL)) continue
    let t = 0
    try { t = fs.statSync(full).mtimeMs } catch { continue }
    const have = by.get(spec.id)
    if (!have) by.set(spec.id, { spec, files: 1, anchor: full, t })
    else {
      have.files++
      if (t > have.t) { have.t = t; have.anchor = full }
    }
  }
  return [...by.values()].sort((a, b) => b.files - a.files)
}

/** no server: declarations from the code index whose names contain the query */
async function indexSearch(ctx: ToolContext, query: string, kind: KindFilter | undefined, under: string | undefined, why: string, limit: number): Promise<string> {
  const root = path.resolve(ctx.cwd)
  const repo = await loadRepo(root, { signal: ctx.signal, ...(ctx.readDenied ? { exclude: (f: string) => ctx.readDenied!(path.join(root, f), SYMBOLS_TOOL) } : {}) })
  const want = kind ? KIND_TO_INDEX[kind] : undefined
  const hits: Array<{ file: string; line: number; kind: string; name: string; parent?: string; rank: number }> = []
  for (const f of repo.files) {
    if (under && !(f.path === under || f.path.startsWith(under.replace(/\/$/, '') + '/'))) continue
    for (const s of f.symbols) {
      if (want && !want.includes(s.kind)) continue
      const short = s.name.split(/::|\./).pop() ?? s.name
      const rank = matchRank(short, query)
      if (rank < 3) hits.push({ file: f.path, line: s.line, kind: s.kind, name: short, ...(s.parent ? { parent: s.parent } : {}), rank })
    }
  }
  if (!hits.length) return `No language server (${why}) and no declaration in the code index whose name contains "${query}" — try Grep.`
  hits.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file) || a.line - b.line)
  const out = [`No language server (${why}) — ${plural(hits.length, 'declaration')} matching "${query}" from the code index (by name; no locals or library code):`]
  for (const h of hits.slice(0, limit)) out.push(`${h.file}:${h.line}  ${h.kind.padEnd(11)} ${h.name}${h.parent ? `  (in ${h.parent})` : ''}`)
  if (hits.length > limit) out.push(`… ${hits.length - limit} more — make the query longer or pass \`kind\`/\`path\`.`)
  return out.join('\n')
}
const KIND_TO_INDEX: Record<KindFilter, string[]> = {
  class: ['class'], interface: ['interface', 'trait'], struct: ['struct'], enum: ['enum'], function: ['function'], method: ['method'],
  property: [], variable: ['const'], constant: ['const'], module: ['module', 'namespace'], type: ['class', 'interface', 'type', 'enum', 'struct', 'trait'],
}

export const symbolsTool = defineTool({
  name: SYMBOLS_TOOL,
  kind: 'read',
  description:
    'Declarations as the language server sees them. A file `path` alone gives its symbol tree (nested, start-end lines, types; locals left out). `query` searches symbols by name across the project (fuzzy; exact and prefix matches first), optionally inside `path` and filtered by `kind`. More precise than CodeOutline/CodeSymbol but starts a server on first use; falls back to the code index.',
  inputSchema: z.object({
    query: z.string().optional().describe('Name (or part of it) to search for, e.g. "applyDiscount" or "Cart"'),
    path: z.string().optional().describe('A file (its symbol tree, or matches in it) or a folder to search in (default: the project)'),
    kind: z.enum(KIND_WORDS).optional().describe('Only this kind of symbol ("type" = class, interface, struct, enum)'),
    limit: z.number().int().min(1).max(SYMBOLS_LIMITS.maxResults).optional().describe(`Most results for a query (default ${SYMBOLS_LIMITS.defaultResults})`),
  }),
  subject: (i, ctx) => ({ tool: SYMBOLS_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const query = i.query?.trim() || undefined
    const kinds: readonly number[] | undefined = i.kind ? SYMBOL_KIND_FILTER[i.kind] : undefined
    const limit = i.limit ?? SYMBOLS_LIMITS.defaultResults
    const abs = resolvePath(ctx.cwd, i.path ?? '.')
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      return { output: `No such file or folder: ${i.path}`, isError: true }
    }
    if (!st.isFile() && !query) return { output: `Give \`query\` to search symbols${i.path ? ` under ${i.path}` : ''}, or \`path\` of one file for its symbol tree.`, isError: true }
    if (ctx.readDenied?.(abs, SYMBOLS_TOOL)) return { output: `${i.path} is hidden by a deny rule.`, isError: true }
    const pool = poolOf(ctx)

    // ---- one file: its symbol tree (filtered by query/kind when given)
    if (st.isFile()) {
      const relPath = rel(ctx.cwd, abs)
      const h = await pool.forFile(abs, ctx.cwd)
      if ('error' in h) {
        const got = await outlineFile(abs)
        if ('error' in got) return { output: `${h.error} ${got.error}`, isError: true }
        return { output: truncate(`No language server (${h.error}) — declarations from the code index instead (no details or members the scanner can't see):\n${renderOutline(relPath, got.src, got.symbols)}`) }
      }
      let roots: LspSymbol[]
      try {
        roots = await h.client.documentSymbols(abs, ctx.signal)
      } catch (e: any) {
        const msg = String(e?.message ?? e)
        if (/unhandled method|not supported|method not found/i.test(msg)) return { output: `${h.spec.name} does not list document symbols — use CodeOutline.`, isError: true }
        return { output: `${h.spec.name}: ${msg}`, isError: true }
      }
      return { output: truncate(renderSymbolTree(relPath, h.spec.name, roots, { ...(query ? { query } : {}), ...(kinds ? { kinds } : {}) })) }
    }

    // ---- a query across the project (or a folder)
    const q = query!
    const under = inside(ctx.cwd, abs) ? path.relative(ctx.cwd, abs).split(path.sep).join('/') || undefined : undefined
    const langs = await languagesUnder(ctx, abs, (f) => pool.specFor(f))
    if (!langs.length) return { output: `No source files a language server knows under ${i.path ?? 'the project'} (TypeScript/JavaScript, Python, Go, Rust, C/C++).`, isError: true }
    const used: string[] = []
    const errors: string[] = []
    const found: Array<LspWorkspaceSymbol & { abs: string; server: string }> = []
    for (const l of langs.slice(0, SYMBOLS_LIMITS.maxServers)) {
      const h = await pool.forSpec(l.spec, ctx.cwd)
      if ('error' in h) { errors.push(h.error); continue }
      try {
        const got = await h.client.workspaceSymbols(q, l.anchor, ctx.signal)
        used.push(h.spec.name)
        for (const s of got) found.push({ ...s, abs: path.resolve(fromUri(s.uri)), server: h.spec.name })
      } catch (e: any) {
        const msg = String(e?.message ?? e)
        errors.push(/unhandled method|not supported|method not found/i.test(msg) ? `${h.spec.name} does not search workspace symbols` : `${h.spec.name}: ${msg}`)
      }
    }
    if (!used.length) return { output: truncate(await indexSearch(ctx, q, i.kind, under, errors.join('; ') || 'none started', limit)) }
    // inside the asked folder, not denied, kind filter; project code before libraries, closest names first
    const seen = new Set<string>()
    const keep = found.filter((s) => {
      const key = `${s.abs}:${s.range?.start.line ?? -1}:${s.name}`
      if (seen.has(key)) return false
      seen.add(key)
      if (kinds && !kinds.includes(s.kind)) return false
      if (!inside(abs, s.abs) && !(isLibrary(ctx.cwd, s.abs) && abs === path.resolve(ctx.cwd))) return false
      return !ctx.readDenied?.(s.abs, SYMBOLS_TOOL)
    })
    const own = keep.filter((s) => !isLibrary(ctx.cwd, s.abs))
    const libs = keep.length - own.length
    own.sort((a, b) => matchRank(a.name, q) - matchRank(b.name, q) || a.abs.localeCompare(b.abs) || (a.range?.start.line ?? 0) - (b.range?.start.line ?? 0))
    const servers = used.join(', ')
    const scopeWord = under ? `in ${under}` : 'in this project'
    const libNote = libs ? ` (+${libs} in libraries, not listed)` : ''
    const warn = errors.length ? `\n(${errors.join('; ')})` : ''
    if (!own.length) return { output: `No symbols matching "${q}"${i.kind ? ` (${i.kind})` : ''} ${scopeWord} (${servers})${libNote}.${warn}` }
    const out = [`Symbols matching "${q}"${i.kind ? ` (${i.kind})` : ''} ${scopeWord}: ${plural(own.length, 'result')} (${servers})${libNote}. Lines are "file:line  kind name (in container)".`]
    for (const s of own.slice(0, limit)) {
      const line = s.range ? `:${s.range.start.line + 1}` : ''
      out.push(`${rel(ctx.cwd, s.abs)}${line}  ${symbolKindName(s.kind).padEnd(11)} ${s.name}${s.container ? `  (in ${s.container})` : ''}`)
    }
    if (own.length > limit) out.push(`… ${own.length - limit} more — make the query longer, or pass \`kind\`, \`path\` or a higher \`limit\`.`)
    return { output: truncate(out.join('\n') + warn) }
  },
})
