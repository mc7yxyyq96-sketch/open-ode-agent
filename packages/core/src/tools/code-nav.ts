/** BL-071: `CodeOutline`, `CodeSymbol`, `CodeImpact` (+ BL-071b `CodeCalls`) — navigate code by declarations instead of grepping. */
import { z } from 'zod'
import fs from 'node:fs'
import path from 'node:path'
import { defineTool, truncate, type ToolContext } from './types'
import { rel, resolvePath } from './util'
import { loadRepo } from '../codeintel/repo-map'
import { NAV_LIMITS, findSymbols, impactOf, outlineFile, renderImpact, renderOutline, symbolSource, usersOf } from '../codeintel/navigate'
import type { SymbolKind } from '../codeintel/symbols'
import { CALL_LIMITS, calleesOf, callersOf, findCallables, renderCallees, renderCallers } from '../codeintel/calls'

export const CODE_OUTLINE_TOOL = 'CodeOutline'
export const CODE_SYMBOL_TOOL = 'CodeSymbol'
export const CODE_IMPACT_TOOL = 'CodeImpact'
export const CODE_CALLS_TOOL = 'CodeCalls'

const KINDS = ['function', 'method', 'class', 'interface', 'type', 'enum', 'const', 'struct', 'trait', 'impl', 'module', 'namespace', 'macro'] as const

const inside = (root: string, p: string) => {
  const r = path.relative(root, p)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

/** the repo to scan (the workspace, or the folder asked for when it lies outside) and the sub-path to keep */
function scope(ctx: ToolContext, p: string | undefined) {
  const abs = resolvePath(ctx.cwd, p ?? '.')
  const root = inside(ctx.cwd, abs) ? path.resolve(ctx.cwd) : abs
  const under = path.relative(root, abs).split(path.sep).join('/')
  return { abs, root, under: under || undefined }
}

const load = (ctx: ToolContext, root: string, tool: string) =>
  loadRepo(root, { signal: ctx.signal, ...(ctx.readDenied ? { exclude: (f: string) => ctx.readDenied!(path.join(root, f), tool) } : {}) })

export const codeOutlineTool = defineTool({
  name: CODE_OUTLINE_TOOL,
  kind: 'read',
  description:
    'List every declaration in a source file (classes, functions, methods, types, constants), nested, with start-end lines. Cheaper than reading a big file: outline it, then Read or CodeSymbol the part you need.',
  inputSchema: z.object({ path: z.string().describe('Source file to outline') }),
  subject: (i, ctx) => ({ tool: CODE_OUTLINE_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path)] }),
  async execute(i, ctx) {
    const abs = resolvePath(ctx.cwd, i.path)
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      return { output: `No such file: ${i.path}`, isError: true }
    }
    if (st.isDirectory()) return { output: `${i.path} is a folder — use RepoMap for folders, CodeOutline for one file.`, isError: true }
    const got = await outlineFile(abs)
    if ('error' in got) return { output: got.error, isError: true }
    return { output: truncate(renderOutline(rel(ctx.cwd, abs), got.src, got.symbols)) }
  },
})

export const codeSymbolTool = defineTool({
  name: CODE_SYMBOL_TOOL,
  kind: 'read',
  description:
    'Find where a symbol is declared (`name`, `Class.method` or `Type::fn`) and get its source: file, line range, signature, doc comment, numbered code, and the files that use it. Offers looser matches when nothing matches exactly.',
  inputSchema: z.object({
    name: z.string().min(1).describe('Symbol name, e.g. "buildRepoMap", "Session.send", "Engine::run"'),
    path: z.string().optional().describe('Only look in this file or folder (default: the workspace)'),
    kind: z.enum(KINDS).optional().describe('Only this kind of declaration'),
    include_source: z.boolean().optional().describe('Include the code (default true)'),
    max_lines: z.number().int().min(5).max(NAV_LIMITS.maxSourceLines).optional().describe(`Lines of code per declaration (default ${NAV_LIMITS.defaultSourceLines})`),
  }),
  subject: (i, ctx) => ({ tool: CODE_SYMBOL_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const { abs, root, under } = scope(ctx, i.path)
    if (!fs.existsSync(abs)) return { output: `No such file or folder: ${i.path}`, isError: true }
    const repo = await load(ctx, root, CODE_SYMBOL_TOOL)
    const { matches, suggestions } = findSymbols(repo, i.name, { kind: i.kind as SymbolKind | undefined, under })
    const where = under ? ` in ${under}` : ''
    if (!matches.length) {
      const hint = suggestions.length ? ` Similar: ${suggestions.join(', ')}.` : ''
      return { output: `No declaration named "${i.name}"${i.kind ? ` (${i.kind})` : ''}${where}.${hint} Local variables and nested functions are not indexed — try Grep.` }
    }
    const shown = matches.slice(0, NAV_LIMITS.maxMatches)
    const withSource = i.include_source !== false ? NAV_LIMITS.sourceMatches : 0
    const maxLines = i.max_lines ?? NAV_LIMITS.defaultSourceLines
    const exact = matches[0]!.exact
    const out = [`${matches.length} declaration${matches.length === 1 ? '' : 's'} of "${i.name}"${i.kind ? ` (${i.kind})` : ''}${where}${exact ? '' : ' (case-insensitive match)'}:`]
    for (const [k, m] of shown.entries()) {
      const s = m.symbol
      const range = s.endLine > s.line ? `${s.line}-${s.endLine}` : `${s.line}`
      const head = `${m.file}:${range} · ${s.kind}${s.exported ? ' (exported)' : ''} · ${s.parent ? `${s.parent} › ` : ''}${s.signature || s.name}`
      out.push('', head)
      const name = s.name.split(/::|\.|: /).pop()!.replace(/^~/, '')
      const users = usersOf(repo, m.file, name)
      if (users.length) out.push(`Used in ${users.length} file${users.length === 1 ? '' : 's'}: ${users.slice(0, 8).join(', ')}${users.length > 8 ? `, … (+${users.length - 8}; CodeImpact for the full list)` : ''}`)
      if (k < withSource) {
        try {
          const src = fs.readFileSync(path.join(repo.root, m.file), 'utf8')
          const body = symbolSource(src, s, maxLines)
          out.push(body.text)
          if (body.cut) out.push(`… ${s.endLine - body.to} more lines (Read ${m.file} from line ${body.to + 1}, or raise max_lines)`)
        } catch {
          out.push('(file could not be read)')
        }
      }
    }
    if (matches.length > shown.length) out.push('', `${matches.length - shown.length} more not shown — narrow with path or kind.`)
    else if (shown.length > withSource && withSource) out.push('', `Source shown for the first ${withSource}; narrow with path or kind for the others.`)
    return { output: truncate(out.join('\n')) }
  },
})

export const codeImpactTool = defineTool({
  name: CODE_IMPACT_TOOL,
  kind: 'read',
  description:
    'Before changing a file or exported symbol, see what depends on it: importing files (direct and transitive, by level), users of its names, and the tests that cover them. `target` is a file path or symbol name. Static analysis only (no dynamic imports or reflection).',
  inputSchema: z.object({
    target: z.string().min(1).describe('File path, or symbol name ("buildRepoMap", "Session.send")'),
    depth: z.number().int().min(1).max(NAV_LIMITS.maxDepth).optional().describe(`Levels of dependents to follow (default ${NAV_LIMITS.defaultDepth})`),
    path: z.string().optional().describe('Repo folder to analyse (default: the workspace)'),
  }),
  subject: (i, ctx) => ({ tool: CODE_IMPACT_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const base = resolvePath(ctx.cwd, i.path ?? '.')
    if (!fs.existsSync(base)) return { output: `No such folder: ${i.path}`, isError: true }
    const root = base
    const repo = await load(ctx, root, CODE_IMPACT_TOOL)
    const depth = i.depth ?? NAV_LIMITS.defaultDepth
    const asFile = path.relative(root, resolvePath(ctx.cwd, i.target)).split(path.sep).join('/')
    if (repo.byPath.has(asFile)) {
      const imp = impactOf(repo, [asFile], { depth })
      return { output: truncate(renderImpact(imp, { label: asFile, depth })) }
    }
    if (/[\\/]/.test(i.target) || /\.\w{1,5}$/.test(i.target)) {
      if (fs.existsSync(resolvePath(ctx.cwd, i.target))) return { output: `${i.target} is not a source file this analysis covers (TypeScript/JavaScript, Python, Go, Rust, Java, C/C++), or it is excluded.`, isError: true }
      if (/[\\/]/.test(i.target)) return { output: `No such file: ${i.target}`, isError: true }
    }
    const { matches, suggestions } = findSymbols(repo, i.target)
    const defs = matches.filter((m) => m.exact)
    if (!defs.length) return { output: `"${i.target}" is neither a file nor a declared symbol here.${suggestions.length ? ` Similar: ${suggestions.join(', ')}.` : ''}`, isError: true }
    const name = defs[0]!.symbol.name.split(/::|\.|: /).pop()!.replace(/^~/, '')
    const files = [...new Set(defs.map((d) => d.file))]
    const imp = impactOf(repo, files, { depth, symbol: name })
    const label = `${i.target} (declared in ${files.slice(0, 4).join(', ')}${files.length > 4 ? ` +${files.length - 4}` : ''})`
    return { output: truncate(renderImpact(imp, { label, depth })) }
  },
})

export const codeCallsTool = defineTool({
  name: CODE_CALLS_TOOL,
  kind: 'read',
  description:
    'Call tree of a function, method or class: callers (call-site lines, the enclosing function, then their callers) and/or callees (resolved to declarations). `name` is "fn", "Class.method" or "Type::fn". Method calls are certain when the receiver type is obvious (this, new X(), a typed variable), including inherited methods; calls through a base/interface type come first among the possible ones. Callers also lists functions passed as values (callbacks, bind). Possible calls from files that do not import the declaration are hidden for common names; include_possible: true lists all, false hides them.',
  inputSchema: z.object({
    name: z.string().min(1).describe('Function, "Class.method" or "Type::fn" (a class lists its constructor calls)'),
    direction: z.enum(['callers', 'callees', 'both']).optional().describe('callers (default), callees, or both'),
    depth: z.number().int().min(1).max(CALL_LIMITS.maxDepth).optional().describe(`Levels to follow (default ${CALL_LIMITS.defaultDepth} for callers, 1 for callees)`),
    path: z.string().optional().describe('File or folder of the declaration, to pick one of several same-named'),
    include_possible: z.boolean().optional().describe('Calls with unknown receiver type: true lists all, false only counts; default lists the likely ones'),
  }),
  subject: (i, ctx) => ({ tool: CODE_CALLS_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const { abs, root, under } = scope(ctx, i.path)
    if (!fs.existsSync(abs)) return { output: `No such file or folder: ${i.path}`, isError: true }
    const repo = await load(ctx, root, CODE_CALLS_TOOL)
    const found = findCallables(repo, i.name, under)
    if (!found.length) {
      const { suggestions } = findSymbols(repo, i.name, under ? { under } : {})
      return { output: `No function, method or class named "${i.name}"${under ? ` in ${under}` : ''}.${suggestions.length ? ` Similar: ${suggestions.join(', ')}.` : ''} Local and nested functions are not indexed — try Grep.` }
    }
    const [target, ...others] = found
    const dir = i.direction ?? 'callers'
    const parts: string[] = []
    if (dir !== 'callees') {
      const depth = i.depth ?? CALL_LIMITS.defaultDepth
      const possible = i.include_possible === true ? 'all' : i.include_possible === false ? 'none' : 'auto'
      parts.push(renderCallers(callersOf(repo, target!, { depth, possible }), { depth, others }))
    }
    if (dir !== 'callers') {
      const depth = i.depth ?? 1
      if (target!.symbol.kind === 'class' || target!.symbol.kind === 'struct') parts.push(`${i.name} is a ${target!.symbol.kind} — ask for the callees of one of its methods ("${target!.name}.method").`)
      else parts.push(renderCallees(calleesOf(repo, target!, { depth }), { depth, ...(dir === 'callees' ? { others } : {}) }))
    }
    return { output: truncate(parts.join('\n\n')) }
  },
})
