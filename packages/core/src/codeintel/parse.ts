/**
 * BL-070b: one file → its RepoMap record (declarations, imports, identifiers). Kept free of the rest of core so
 * the parse worker (`parse-worker.ts`) only loads the scanner.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { identifiers, maskCode, type CodeLang } from './lang'
import { extractSymbols, type CodeSymbol } from './symbols'
import { extractImports } from './imports'
import { prepareTreeSitter, treeSitterSymbols, type RepoMapParser } from './treesitter'

export interface RepoFile {
  path: string
  lang: CodeLang
  mtimeMs: number
  size: number
  symbols: CodeSymbol[]
  imports: string[]
  /** distinct identifiers used in the file (code only) */
  idents: string[]
  /**
   * BL-070c: parsed with tree-sitter turned on (`'tree-sitter'`; absent = scanner). Set even when that file fell back
   * to the scanner, so a cache entry is reused only by a load with the same parser setting.
   */
  parser?: 'tree-sitter'
  /** BL-070c: tree-sitter was on but this file's declarations came from the scanner (syntax errors / no grammar) */
  fallback?: true
}

/**
 * Declarations of one file. With `parser: 'tree-sitter'` (and the runtime + grammar loaded via `prepareTreeSitter`)
 * the tree-sitter answer is used, unless the tree had syntax errors and the scanner found more; `fallback` says the
 * scanner's list was used.
 */
export function declarationsOf(src: string, lang: CodeLang, o: { masked?: string; file?: string; parser?: RepoMapParser } = {}): { symbols: CodeSymbol[]; fallback: boolean } {
  if (o.parser === 'tree-sitter') {
    const ts = treeSitterSymbols(src, lang, o.file)
    if (ts) {
      if (!ts.hasError) return { symbols: ts.symbols, fallback: false }
      const scan = extractSymbols(src, lang, { masked: o.masked, file: o.file })
      return scan.length > ts.symbols.length ? { symbols: scan, fallback: true } : { symbols: ts.symbols, fallback: false }
    }
    return { symbols: extractSymbols(src, lang, { masked: o.masked, file: o.file }), fallback: true }
  }
  return { symbols: extractSymbols(src, lang, { masked: o.masked, file: o.file }), fallback: false }
}

/**
 * Bump when the scanner output changes (symbols, imports, identifiers), so on-disk caches written by an older
 * build are ignored instead of serving stale declarations.
 */
export const PARSER_VERSION = 1

export function parseSource(rel: string, lang: CodeLang, src: string, st: { mtimeMs: number; size: number }, parser: RepoMapParser = 'scanner'): RepoFile {
  const masked = maskCode(src, lang)
  const d = declarationsOf(src, lang, { masked, file: rel, parser })
  return {
    path: rel,
    lang,
    mtimeMs: st.mtimeMs,
    size: st.size,
    symbols: d.symbols,
    imports: extractImports(src, masked, lang),
    idents: [...new Set(identifiers(masked))],
    ...(parser === 'tree-sitter' ? { parser } : {}),
    ...(d.fallback ? { fallback: true as const } : {}),
  }
}

export async function parseFile(root: string, rel: string, lang: CodeLang, st: { mtimeMs: number; size: number }, parser: RepoMapParser = 'scanner'): Promise<RepoFile> {
  return parseSource(rel, lang, await fsp.readFile(path.join(root, rel), 'utf8'), st, parser)
}

/** a batch sent to a parse worker */
export interface ParseJob {
  id: number
  root: string
  items: Array<{ rel: string; lang: CodeLang; mtimeMs: number; size: number }>
  /** BL-070c: parse with tree-sitter (the worker loads the runtime + grammars first; scanner if that fails) */
  parser?: RepoMapParser
}

/** the reply: one entry per item, `null` when the file could not be read */
export interface ParseReply {
  id: number
  files: Array<RepoFile | null>
  ms: number
}

export async function runParseJob(job: ParseJob): Promise<ParseReply> {
  const t0 = performance.now()
  const files: Array<RepoFile | null> = []
  // tree-sitter that cannot start in this thread still tags the files, so they are re-parsed once it works
  if (job.parser === 'tree-sitter') await prepareTreeSitter(job.items)
  for (const it of job.items) {
    try {
      files.push(await parseFile(job.root, it.rel, it.lang, it, job.parser))
    } catch {
      files.push(null)
    }
  }
  return { id: job.id, files, ms: Math.round(performance.now() - t0) }
}
