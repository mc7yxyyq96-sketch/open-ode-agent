/**
 * BL-072b: language-server navigation — `GoToDefinition` (definition / type definition / implementations, with the
 * code) and `TypeInfo` (the hover: inferred type, signature, docs). Without a server both fall back to the code
 * index (declarations by name), labelled as such.
 */
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { defineTool, truncate, type ToolContext } from './types'
import { rel, resolvePath } from './util'
import { clipLine, inside, locate, plural, poolOf, positionSchema, readSource } from './lsp'
import { fromUri, type LspLocation } from '../lsp/client'
import { langOf, maskCode } from '../codeintel/lang'
import { extractSymbols, type CodeSymbol } from '../codeintel/symbols'
import { findSymbols, symbolSource } from '../codeintel/navigate'
import { loadRepo } from '../codeintel/repo-map'

export const GO_TO_DEFINITION_TOOL = 'GoToDefinition'
export const TYPE_INFO_TOOL = 'TypeInfo'

export const LSP_NAV_LIMITS = { maxLocations: 8, sourceLocations: 3, sourceLines: 60, libraryLines: 12, hoverChars: 4_000 }

const TARGETS = { definition: 'definition', type: 'typeDefinition', implementation: 'implementation' } as const
const TARGET_LABEL = { definition: 'Definition', type: 'Type definition', implementation: 'Implementations' } as const

/** the innermost declaration that starts on (or encloses) a 1-based line */
export function declarationAt(text: string, file: string, line: number): CodeSymbol | undefined {
  const lang = langOf(file)
  if (!lang) return undefined
  const syms = extractSymbols(text, lang, { masked: maskCode(text, lang), file })
  const starts = syms.filter((s) => s.line === line)
  if (starts.length) return starts.sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0]
  const around = syms.filter((s) => s.line <= line && s.endLine >= line && s.endLine > s.line)
  // a declaration that encloses the line counts only when the line is its head (e.g. a multi-line signature)
  return around.sort((a, b) => a.endLine - a.line - (b.endLine - b.line)).find((s) => line - s.line < 4)
}

const numbered = (lines: string[], from: number, to: number) => {
  const width = String(to).length
  return lines.slice(from - 1, to).map((l, k) => `${String(from + k).padStart(width)}│ ${l}`).join('\n')
}

/** one location: header line + (optionally) its code */
function renderLocation(ctx: ToolContext, l: LspLocation, withSource: boolean, tool: string): string {
  const abs = path.resolve(fromUri(l.uri))
  const line = l.range.start.line + 1
  const where = `${rel(ctx.cwd, abs)}:${line}:${l.range.start.character + 1}`
  const library = !inside(ctx.cwd, abs) || /[\\/]node_modules[\\/]/.test(abs)
  if (ctx.readDenied?.(abs, tool)) return `${where} (hidden by a deny rule)`
  let text: string
  try {
    text = fs.readFileSync(abs, 'utf8')
  } catch {
    return `${where}${library ? ' (library)' : ''}`
  }
  const lines = text.split('\n')
  const decl = declarationAt(text, abs, line)
  const head = `${where}${library ? ' (library)' : ''}${decl ? ` · ${decl.kind} · ${decl.parent ? `${decl.parent} › ` : ''}${decl.signature || decl.name}` : ''}`
  if (!withSource) return `${head}\n  ${clipLine(lines[line - 1] ?? '').trim()}`
  const max = library ? LSP_NAV_LIMITS.libraryLines : LSP_NAV_LIMITS.sourceLines
  if (decl && decl.endLine >= decl.line) {
    const body = symbolSource(text, decl, max)
    return `${head}\n${body.text}${body.cut ? `\n… ${decl.endLine - body.to} more lines (Read ${rel(ctx.cwd, abs)} from line ${body.to + 1})` : ''}`
  }
  const from = Math.max(1, line - 2)
  return `${head}\n${numbered(lines, from, Math.min(lines.length, line + 4))}`
}

/** no server: declarations with this name from the code index */
async function indexFallback(ctx: ToolContext, name: string, why: string, tool: string): Promise<string> {
  const repo = await loadRepo(path.resolve(ctx.cwd), { signal: ctx.signal, ...(ctx.readDenied ? { exclude: (f: string) => ctx.readDenied!(path.join(ctx.cwd, f), tool) } : {}) })
  const { matches } = findSymbols(repo, name)
  const exact = matches.filter((m) => m.exact)
  if (!exact.length) return `No language server (${why}) and no declaration named "${name}" in the code index — try Grep.`
  const out = [`No language server (${why}) — ${plural(exact.length, 'declaration')} named "${name}" from the code index (by name, so same-named symbols are included):`]
  for (const [k, m] of exact.slice(0, LSP_NAV_LIMITS.maxLocations).entries()) {
    const s = m.symbol
    out.push('', `${m.file}:${s.line} · ${s.kind} · ${s.parent ? `${s.parent} › ` : ''}${s.signature || s.name}`)
    if (k < LSP_NAV_LIMITS.sourceLocations) {
      try {
        const body = symbolSource(fs.readFileSync(path.join(repo.root, m.file), 'utf8'), s, LSP_NAV_LIMITS.sourceLines)
        out.push(body.text)
      } catch {
        // Skip source snippet if the indexed file was deleted or unreadable since indexing.
      }
    }
  }
  if (exact.length > LSP_NAV_LIMITS.maxLocations) out.push('', `… ${exact.length - LSP_NAV_LIMITS.maxLocations} more.`)
  return out.join('\n')
}

export const goToDefinitionTool = defineTool({
  name: GO_TO_DEFINITION_TOOL,
  kind: 'read',
  description:
    'Jump from a use of a symbol to its definition through the language server and return that code. `target`: "definition" (default), "type" (declaration of its type) or "implementation". Point at it like FindReferences: `path` + `line` + `symbol`/`column`, or `path` + `symbol`. Falls back to declarations with that name.',
  inputSchema: z.object({ ...positionSchema, target: z.enum(['definition', 'type', 'implementation']).optional().describe('What to find (default definition)') }),
  subject: (i, ctx) => ({ tool: GO_TO_DEFINITION_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path)] }),
  async execute(i, ctx) {
    const src = await readSource(ctx, i.path)
    if ('error' in src) return { output: src.error, isError: true }
    const at = locate(src.text, src.abs, i)
    if ('error' in at) return { output: at.error, isError: true }
    const target = i.target ?? 'definition'
    const h = await poolOf(ctx).forFile(src.abs, ctx.cwd)
    if ('error' in h) {
      if (!at.name) return { output: `${h.error} Give \`symbol\` to search the code index instead.`, isError: true }
      return { output: truncate(await indexFallback(ctx, at.name, h.error, GO_TO_DEFINITION_TOOL)) }
    }
    const where = `${rel(ctx.cwd, src.abs)}:${at.pos.line + 1}:${at.pos.character + 1}`
    let locs: LspLocation[]
    try {
      locs = await h.client.definition(src.abs, at.pos, TARGETS[target], ctx.signal)
    } catch (e: any) {
      const msg = String(e?.message ?? e)
      if (/unhandled method|not supported|method not found/i.test(msg)) return { output: `${h.spec.name} does not support ${target === 'type' ? 'type definitions' : `${target}s`}.`, isError: true }
      return { output: `${h.spec.name}: ${msg}`, isError: true }
    }
    // drop duplicates (some servers answer with both a Location and its link)
    const uniq = [...new Map(locs.map((l) => [`${l.uri}:${l.range.start.line}:${l.range.start.character}`, l])).values()]
    const label = TARGET_LABEL[target]
    if (!uniq.length) return { output: `${label} of ${at.name || 'the symbol'} (${where}): none found by ${h.spec.name}${target === 'definition' ? ' — is it a keyword, a literal, or a name the server cannot resolve?' : '.'}` }
    const self = uniq.length === 1 && path.resolve(fromUri(uniq[0]!.uri)) === src.abs && uniq[0]!.range.start.line === at.pos.line
    const out = [`${label} of ${at.name || 'the symbol'} (${where}): ${plural(uniq.length, 'location')} (${h.spec.name})${self ? ' — this is the declaration itself; use FindReferences for its uses' : ''}`]
    // workspace code first, then libraries
    const ordered = uniq.sort((a, b) => {
      const la = !inside(ctx.cwd, fromUri(a.uri)) || /node_modules/.test(a.uri) ? 1 : 0
      const lb = !inside(ctx.cwd, fromUri(b.uri)) || /node_modules/.test(b.uri) ? 1 : 0
      return la - lb || a.uri.localeCompare(b.uri) || a.range.start.line - b.range.start.line
    })
    for (const [k, l] of ordered.slice(0, LSP_NAV_LIMITS.maxLocations).entries()) out.push('', renderLocation(ctx, l, k < LSP_NAV_LIMITS.sourceLocations, GO_TO_DEFINITION_TOOL))
    if (ordered.length > LSP_NAV_LIMITS.maxLocations) out.push('', `… ${ordered.length - LSP_NAV_LIMITS.maxLocations} more not shown.`)
    return { output: truncate(out.join('\n')) }
  },
})

export const typeInfoTool = defineTool({
  name: TYPE_INFO_TOOL,
  kind: 'read',
  description:
    'The type of an expression or symbol as the language server shows it (editor hover): inferred types, signatures with overloads, doc comments. Cheaper than reading the declaration chain. Point at it like FindReferences. Falls back to the declared signature from the code index.',
  inputSchema: z.object(positionSchema),
  subject: (i, ctx) => ({ tool: TYPE_INFO_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path)] }),
  async execute(i, ctx) {
    const src = await readSource(ctx, i.path)
    if ('error' in src) return { output: src.error, isError: true }
    const at = locate(src.text, src.abs, i)
    if ('error' in at) return { output: at.error, isError: true }
    const where = `${rel(ctx.cwd, src.abs)}:${at.pos.line + 1}:${at.pos.character + 1}`
    const h = await poolOf(ctx).forFile(src.abs, ctx.cwd)
    if ('error' in h) {
      const decl = at.name ? findDecl(src.text, src.abs, at.name) : undefined
      if (decl) return { output: `No language server (${h.error}) — declared signature of ${at.name} in ${rel(ctx.cwd, src.abs)}:${decl.line} (no inferred types):\n${decl.signature || decl.name}` }
      return { output: `No language server (${h.error}). Without one, Read the declaration (CodeSymbol "${at.name}").`, isError: true }
    }
    let text: string
    try {
      text = await h.client.hover(src.abs, at.pos, ctx.signal)
    } catch (e: any) {
      return { output: `${h.spec.name}: ${e?.message ?? e}`, isError: true }
    }
    if (!text) return { output: `No type information for ${at.name || 'this position'} (${where}) from ${h.spec.name} — point at an identifier (not a keyword, comment or string).` }
    const body = text.length > LSP_NAV_LIMITS.hoverChars ? `${text.slice(0, LSP_NAV_LIMITS.hoverChars)}\n… (cut)` : text
    return { output: `${at.name || 'Type'} at ${where} (${h.spec.name}):\n${body}` }
  },
})

function findDecl(text: string, file: string, name: string): CodeSymbol | undefined {
  const lang = langOf(file)
  if (!lang) return undefined
  return extractSymbols(text, lang, { masked: maskCode(text, lang), file }).find((s) => s.name === name || s.name.split(/::|\.|: /).pop() === name)
}
