/**
 * BL-072: language-server tools — `Diagnostics` (compiler/type errors after edits), `FindReferences` and
 * `RenameSymbol` (semantic, project-wide). Servers are found on PATH / node_modules/.bin and started on demand;
 * without one, Diagnostics says how to install it, FindReferences falls back to a whole-word text search,
 * RenameSymbol refuses (use FindReferences + Edit).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { defineTool, truncate, type ToolContext } from './types'
import { rel, resolvePath, runRg, simpleDiff } from './util'
import { listWorkspaceFiles } from './files'
import { sharedLspPool, type LspPool } from '../lsp/pool'
import { fromUri, type LspDiagnostic, type LspPosition } from '../lsp/client'
import { applyPlannedFiles, plannedPaths, simulateFileOps, workspaceEditOps, type FileReader, type PlannedFile } from '../lsp/edits'
import { langOf, maskCode } from '../codeintel/lang'
import { extractSymbols } from '../codeintel/symbols'

export const DIAGNOSTICS_TOOL = 'Diagnostics'
export const FIND_REFERENCES_TOOL = 'FindReferences'
export const RENAME_SYMBOL_TOOL = 'RenameSymbol'

export const LSP_LIMITS = { maxFiles: 40, maxDiagnosticsPerFile: 30, maxReferences: 200, maxRenameFiles: 200, firstWaitMs: 25_000, waitMs: 12_000 }

export const poolOf = (ctx: ToolContext): LspPool => ctx.lsp ?? sharedLspPool()
export const inside = (root: string, p: string) => {
  const r = path.relative(root, p)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
export const clipLine = (s: string) => {
  const t = s.replace(/\t/g, '  ').trimEnd()
  return t.length > 160 ? `${t.slice(0, 157)}…` : t
}
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_$]/u.test(c)

// ---------- locating the symbol ----------

export const positionSchema = {
  path: z.string().describe('File that contains the symbol'),
  symbol: z.string().optional().describe('Identifier (with `line`: its occurrence there; alone: its declaration in the file)'),
  line: z.number().int().min(1).optional().describe('1-based line of an occurrence'),
  column: z.number().int().min(1).optional().describe('1-based column on `line` (instead of `symbol`)'),
}
export type PositionInput = { path: string; symbol?: string; line?: number; column?: number }

/** find the occurrence of `word` on a line, as a whole word */
function wordAt(line: string, word: string): number {
  for (let i = line.indexOf(word); i >= 0; i = line.indexOf(word, i + 1)) if (!isWordChar(line[i - 1]) && !isWordChar(line[i + word.length])) return i
  return -1
}

/** the identifier under a position (for messages) */
function identifierAt(line: string, ch: number): string {
  let a = ch
  let b = ch
  while (a > 0 && isWordChar(line[a - 1])) a--
  while (b < line.length && isWordChar(line[b])) b++
  return line.slice(a, b)
}

export function locate(text: string, abs: string, i: PositionInput): { pos: LspPosition; name: string } | { error: string } {
  const lines = text.split('\n')
  const word = i.symbol?.split(/::|\.|#/).pop()?.trim()
  if (i.line !== undefined) {
    const l = lines[i.line - 1]
    if (l === undefined) return { error: `${path.basename(abs)} has only ${lines.length} lines.` }
    if (i.column !== undefined) {
      const ch = Math.min(i.column - 1, l.length)
      return { pos: { line: i.line - 1, character: ch }, name: identifierAt(l, ch) || (word ?? '') }
    }
    if (!word) return { error: 'Give `symbol` (or `column`) with `line`.' }
    const ch = wordAt(l, word)
    if (ch < 0) return { error: `"${word}" is not on line ${i.line} of ${path.basename(abs)}: ${clipLine(l).trim()}` }
    return { pos: { line: i.line - 1, character: ch }, name: word }
  }
  if (!word) return { error: 'Give `symbol`, or `line` with `column`.' }
  // no line: the declaration in this file, else the first whole-word occurrence outside comments/strings
  const lang = langOf(abs)
  const masked = lang ? maskCode(text, lang) : text
  if (lang) {
    const decl = extractSymbols(text, lang, { masked, file: abs }).find((s) => s.name === i.symbol || s.name.split(/::|\.|: /).pop() === word)
    if (decl) {
      for (let ln = decl.line - 1; ln < Math.min(lines.length, decl.endLine); ln++) {
        const ch = wordAt(masked.split('\n')[ln] ?? '', word)
        if (ch >= 0) return { pos: { line: ln, character: ch }, name: word }
      }
    }
  }
  const mlines = masked.split('\n')
  for (let ln = 0; ln < mlines.length; ln++) {
    const ch = wordAt(mlines[ln]!, word)
    if (ch >= 0) return { pos: { line: ln, character: ch }, name: word }
  }
  return { error: `"${word}" does not appear in ${path.basename(abs)} (outside comments and strings).` }
}

export async function readSource(ctx: ToolContext, p: string): Promise<{ abs: string; text: string } | { error: string }> {
  const abs = resolvePath(ctx.cwd, p)
  try {
    const st = await fsp.stat(abs)
    if (st.isDirectory()) return { error: `${p} is a folder — give the file that contains the symbol.` }
    return { abs, text: await fsp.readFile(abs, 'utf8') }
  } catch {
    return { error: `No such file: ${p}` }
  }
}

// ---------- Diagnostics ----------

export const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' } as const

async function diagnosticTargets(ctx: ToolContext, pool: LspPool, p: string | undefined): Promise<{ files: string[]; note?: string } | { error: string }> {
  const known = (f: string) => !!pool.specFor(f) && !/[\\/]node_modules[\\/]/.test(f)
  if (p) {
    const abs = resolvePath(ctx.cwd, p)
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      return { error: `No such file or folder: ${p}` }
    }
    if (st.isFile()) return known(abs) ? { files: [abs] } : { error: `No language server is known for ${path.extname(abs) || path.basename(abs)} files (TypeScript/JavaScript, Python, Go, Rust, C/C++).` }
    const listed = (await listWorkspaceFiles(abs, { limit: 5_000, signal: ctx.signal })).files.map((f) => path.join(abs, f)).filter(known)
    const files = listed.filter((f) => !ctx.readDenied?.(f, DIAGNOSTICS_TOOL))
    if (!files.length) return { error: `No source files a language server can check under ${p}.` }
    if (files.length <= LSP_LIMITS.maxFiles) return { files }
    // newest first: the files being worked on
    const mtimeOf = (f: string) => {
      try {
        return fs.statSync(f).mtimeMs
      } catch {
        return 0
      }
    }
    const byMtime = files.map((f) => ({ f, t: mtimeOf(f) })).sort((a, b) => b.t - a.t).slice(0, LSP_LIMITS.maxFiles).map((x) => x.f)
    return { files: byMtime, note: `Checked the ${LSP_LIMITS.maxFiles} most recently changed of ${files.length} files; pass a file or a smaller folder for the rest.` }
  }
  const files = [...ctx.readFiles].filter((f) => inside(ctx.cwd, f) && known(f) && fs.existsSync(f)).slice(-LSP_LIMITS.maxFiles)
  if (!files.length) return { error: 'No files read or edited in this session yet — pass `path` (a file or folder).' }
  return { files }
}

export function renderDiagnostics(cwd: string, results: Map<string, LspDiagnostic[]>, o: { min: number; server: string }): { text: string; errors: number; warnings: number; files: number } {
  let errors = 0
  let warnings = 0
  let withProblems = 0
  const blocks: string[] = []
  for (const [file, all] of [...results].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ds = all.filter((d) => (d.severity ?? 1) <= o.min).sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1) || a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character)
    errors += ds.filter((d) => (d.severity ?? 1) === 1).length
    warnings += ds.filter((d) => d.severity === 2).length
    if (!ds.length) continue
    withProblems++
    let lines: string[] = []
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n')
    } catch {
      lines = []
    }
    const out = [rel(cwd, file)]
    for (const d of ds.slice(0, LSP_LIMITS.maxDiagnosticsPerFile)) {
      const code = d.code !== undefined ? ` ${typeof d.code === 'number' && /typescript/i.test(d.source ?? o.server) ? `TS${d.code}` : d.code}` : ''
      const msg = d.message.split('\n').map((l, k) => (k ? `      ${l.trim()}` : l)).slice(0, 4).join('\n')
      out.push(`  ${d.range.start.line + 1}:${d.range.start.character + 1}  ${SEVERITY[(d.severity ?? 1) as 1]}${code}  ${msg}`)
      const src = lines[d.range.start.line]
      if (src !== undefined && src.trim()) out.push(`  ${String(d.range.start.line + 1).padStart(6)}│ ${clipLine(src)}`)
    }
    if (ds.length > LSP_LIMITS.maxDiagnosticsPerFile) out.push(`  … ${ds.length - LSP_LIMITS.maxDiagnosticsPerFile} more`)
    blocks.push(out.join('\n'))
  }
  return { text: blocks.join('\n\n'), errors, warnings, files: withProblems }
}

export const diagnosticsTool = defineTool({
  name: DIAGNOSTICS_TOOL,
  kind: 'read',
  description:
    'Compiler/type-checker errors and warnings from the installed language server (typescript-language-server, pyright, gopls, rust-analyzer, clangd). Run it after editing code, before tests. `path`: a file or folder; omit it for the files read or edited this session.',
  inputSchema: z.object({
    path: z.string().optional().describe('File or folder to check (default: files read/edited in this session)'),
    severity: z.enum(['errors', 'warnings', 'all']).optional().describe('errors only, errors + warnings (default), or everything incl. hints'),
  }),
  subject: (i, ctx) => ({ tool: DIAGNOSTICS_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path ?? '.')] }),
  async execute(i, ctx) {
    const pool = poolOf(ctx)
    const t = await diagnosticTargets(ctx, pool, i.path)
    if ('error' in t) return { output: t.error, isError: true }
    const min = i.severity === 'errors' ? 1 : i.severity === 'all' ? 4 : 2
    const groups = new Map<string, string[]>()
    for (const f of t.files) {
      const id = pool.specFor(f)!.id
      groups.set(id, [...(groups.get(id) ?? []), f])
    }
    const sections: string[] = []
    const heads: string[] = []
    let total = { errors: 0, warnings: 0, checked: 0, files: 0 }
    for (const files of groups.values()) {
      const h = await pool.forFile(files[0]!, ctx.cwd)
      if ('error' in h) {
        const fb = h.spec?.fallback ? ` Meanwhile check with Bash: \`${h.spec.fallback}\`.` : ''
        sections.push(`${plural(files.length, 'file')} not checked: ${h.error}${fb}`)
        continue
      }
      const first = !files.some((f) => h.client.isOpen(f))
      const { results, missing } = await h.client.diagnostics(files, { timeoutMs: first ? LSP_LIMITS.firstWaitMs : LSP_LIMITS.waitMs, signal: ctx.signal })
      if (ctx.signal?.aborted) return { output: 'Interrupted.', isError: true }
      const r = renderDiagnostics(ctx.cwd, results, { min, server: h.spec.name })
      total = { errors: total.errors + r.errors, warnings: total.warnings + r.warnings, checked: total.checked + results.size, files: total.files + r.files }
      heads.push(h.spec.name)
      if (r.text) sections.push(r.text)
      if (missing.length) sections.push(`${h.spec.name} sent nothing yet for ${missing.map((f) => rel(ctx.cwd, f)).join(', ')} (still loading the project?) — run Diagnostics again in a moment.`)
    }
    const counts = min === 1 ? plural(total.errors, 'error') : `${plural(total.errors, 'error')}, ${plural(total.warnings, 'warning')}`
    const head = total.checked
      ? total.files
        ? `Diagnostics (${heads.join(', ')}): ${counts} in ${total.files} of ${plural(total.checked, 'file')}`
        : `No problems in ${plural(total.checked, 'file')} (${heads.join(', ')}).`
      : 'Diagnostics: nothing checked.'
    const out = [head, ...(sections.length ? ['', sections.join('\n\n')] : []), ...(t.note ? ['', t.note] : [])]
    return { output: truncate(out.join('\n')), isError: !total.checked }
  },
})

// ---------- FindReferences ----------

async function textReferences(ctx: ToolContext, word: string): Promise<string[]> {
  const r = await runRg(['-n', '-w', '-F', '--no-heading', '--color', 'never', '--max-count', '50', '--glob', '!node_modules/', '--', word, '.'], ctx.cwd, ctx.signal).catch(() => ({ code: 2, stdout: '' }))
  return r.stdout.split('\n').filter(Boolean).map((l) => l.replace(/^\.\//, '')).filter((l) => !ctx.readDenied?.(path.join(ctx.cwd, l.split(':')[0]!), FIND_REFERENCES_TOOL))
}

export const findReferencesTool = defineTool({
  name: FIND_REFERENCES_TOOL,
  kind: 'read',
  description:
    'Every use of a symbol, resolved by the language server (no false hits on same-named things). Point at it with `path` + `symbol`, or `path` + `line` + `symbol`/`column` for one occurrence. Falls back to a text search without a language server.',
  inputSchema: z.object({ ...positionSchema, include_declaration: z.boolean().optional().describe('Include the declaration itself (default true)') }),
  subject: (i, ctx) => ({ tool: FIND_REFERENCES_TOOL, kind: 'read', paths: [resolvePath(ctx.cwd, i.path)] }),
  async execute(i, ctx) {
    const src = await readSource(ctx, i.path)
    if ('error' in src) return { output: src.error, isError: true }
    const at = locate(src.text, src.abs, i)
    if ('error' in at) return { output: at.error, isError: true }
    const pool = poolOf(ctx)
    const h = await pool.forFile(src.abs, ctx.cwd)
    if ('error' in h) {
      const hits = at.name ? await textReferences(ctx, at.name) : []
      const head = `No language server (${h.error}) — whole-word text matches for "${at.name}" instead (may include unrelated names):`
      return { output: truncate([head, ...(hits.length ? hits.slice(0, LSP_LIMITS.maxReferences).map((l) => clipLine(l)) : ['(none)'])].join('\n')) }
    }
    let locs
    try {
      locs = await h.client.references(src.abs, at.pos, i.include_declaration !== false, ctx.signal)
    } catch (e: any) {
      return { output: `${h.spec.name}: ${e?.message ?? e}`, isError: true }
    }
    const where = `${rel(ctx.cwd, src.abs)}:${at.pos.line + 1}:${at.pos.character + 1}`
    if (!locs.length) return { output: `No references to ${at.name || 'the symbol'} (${where}) found by ${h.spec.name}.` }
    const byFile = new Map<string, Array<{ line: number; ch: number }>>()
    for (const l of locs) {
      const f = path.resolve(fromUri(l.uri))
      if (ctx.readDenied?.(f, FIND_REFERENCES_TOOL)) continue
      byFile.set(f, [...(byFile.get(f) ?? []), { line: l.range.start.line, ch: l.range.start.character }])
    }
    const count = [...byFile.values()].reduce((n, v) => n + v.length, 0)
    const out = [`References to ${at.name || 'the symbol'} (${where}): ${plural(count, 'reference')} in ${plural(byFile.size, 'file')} (${h.spec.name})`]
    let shown = 0
    // the file asked about first, then by path
    const order = [...byFile.keys()].sort((a, b) => (a === src.abs ? -1 : b === src.abs ? 1 : a.localeCompare(b)))
    for (const f of order) {
      if (shown >= LSP_LIMITS.maxReferences) break
      let lines: string[] = []
      try {
        lines = (f === src.abs ? src.text : fs.readFileSync(f, 'utf8')).split('\n')
      } catch {
        lines = []
      }
      out.push('', `${rel(ctx.cwd, f)}${inside(ctx.cwd, f) ? '' : ' (outside the workspace)'}`)
      for (const r of byFile.get(f)!.sort((a, b) => a.line - b.line || a.ch - b.ch)) {
        if (shown++ >= LSP_LIMITS.maxReferences) break
        const here = f === src.abs && r.line === at.pos.line ? '   ← here' : ''
        out.push(`  ${String(r.line + 1).padStart(5)}:${String(r.ch + 1).padEnd(3)}│ ${clipLine(lines[r.line] ?? '').trim()}${here}`)
      }
    }
    if (count > LSP_LIMITS.maxReferences) out.push('', `… ${count - LSP_LIMITS.maxReferences} more not shown.`)
    return { output: truncate(out.join('\n')) }
  },
})

// ---------- RenameSymbol ----------

interface RenamePlan { name: string; files: PlannedFile[]; skipped: string[]; server: string }

/** BL-072d: read a file for planning (null: missing; folders flagged) */
export function planReader(known?: { abs: string; text: string }): FileReader {
  return (abs) => {
    if (known && abs === known.abs) return known.text
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      return null
    }
    if (st.isDirectory()) return { dir: true }
    try {
      return fs.readFileSync(abs, 'utf8')
    } catch {
      return null
    }
  }
}

/** BL-072d: refuse plans that touch files outside the workspace, in node_modules, or denied by Edit rules */
export function checkPlannedPaths(ctx: ToolContext, paths: string[], what: string): string | undefined {
  const outside = paths.filter((f) => !inside(ctx.cwd, f) || /[\\/]node_modules[\\/]/.test(f))
  if (outside.length) return `Not ${what}: it would change files outside the workspace or in node_modules (${outside.slice(0, 5).map((f) => rel(ctx.cwd, f)).join(', ')}).`
  const denied = paths.flatMap((f) => {
    const why = ctx.editDenied?.(f)
    return why ? [`${rel(ctx.cwd, f)} (${why})`] : []
  })
  if (denied.length) return `Not ${what}: editing ${denied.slice(0, 5).join(', ')} is not allowed.`
  return undefined
}

async function planRename(i: PositionInput & { new_name: string }, ctx: ToolContext): Promise<RenamePlan | { error: string }> {
  if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(i.new_name)) return { error: `"${i.new_name}" is not a valid identifier.` }
  const src = await readSource(ctx, i.path)
  if ('error' in src) return src
  const at = locate(src.text, src.abs, i)
  if ('error' in at) return at
  if (at.name === i.new_name) return { error: `The symbol is already called ${i.new_name}.` }
  const h = await poolOf(ctx).forFile(src.abs, ctx.cwd)
  if ('error' in h) return { error: `${h.error} Without a language server, use FindReferences (text matches) and Edit each place.` }
  let we
  try {
    we = await h.client.rename(src.abs, at.pos, i.new_name, ctx.signal)
  } catch (e: any) {
    return { error: `${h.spec.name}: ${e?.message ?? e}` }
  }
  const { ops, unknown } = workspaceEditOps(we)
  if (!ops.length) return { error: `${h.spec.name} returned no edits for ${at.name || 'this position'} — is it a symbol (not a keyword, string or comment)?` }
  const touched = new Set(ops.flatMap((o) => (o.kind === 'rename' ? [o.from, o.to] : [o.file])))
  if (touched.size > LSP_LIMITS.maxRenameFiles) return { error: `The rename touches ${touched.size} files (limit ${LSP_LIMITS.maxRenameFiles}).` }
  const bad = checkPlannedPaths(ctx, [...touched], 'renamed')
  if (bad) return { error: /outside the workspace/.test(bad) ? `${bad} The symbol probably comes from a library.` : bad }
  const sim = simulateFileOps(ops, planReader(src), (f) => rel(ctx.cwd, f))
  if ('error' in sim) return { error: `${h.spec.name} sent changes that can't be applied: ${sim.error}` }
  const files = sim.files.sort((a, b) => (a.abs === src.abs ? -1 : b.abs === src.abs ? 1 : a.abs.localeCompare(b.abs)))
  return { name: at.name, files, skipped: unknown, server: h.spec.name }
}

/** changed lines only (a rename rarely changes the line count); otherwise the usual diff */
export function renameDiff(before: string, after: string): string[] {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length !== b.length) return simpleDiff(before, after, 0).split('\n')
  const out: string[] = []
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) out.push(`${String(k + 1).padStart(4)} - ${a[k]}`, `${String(k + 1).padStart(4)} + ${b[k]}`)
  return out
}

/** BL-072d: one block per file of a plan — edited, moved, created or deleted */
export function renderPlannedFiles(ctx: ToolContext, files: PlannedFile[], maxDiff = 40): string {
  return files.map((f) => {
    const name = rel(ctx.cwd, f.abs)
    let head: string
    let d: string[] = []
    if (f.after === null) head = `${name} (deleted)`
    else if (f.from) {
      head = `${rel(ctx.cwd, f.from)} → ${name} (moved${f.edits ? `, ${plural(f.edits, 'edit')}` : ''}${f.replaces ? ', replaces the file there' : ''})`
      if (f.edits) d = renameDiff(f.base ?? '', f.after)
    } else if (f.before === null || f.replaces) {
      const lines = f.after === '' ? 0 : f.after.split('\n').length
      head = `${name} (${f.before === null ? 'new file' : 'replaced'}, ${plural(lines, 'line')})`
      d = f.after ? f.after.split('\n').map((l, k) => `${String(k + 1).padStart(4)} + ${l}`) : []
    } else {
      head = `${name} (${plural(f.edits, 'edit')})`
      d = renameDiff(f.before, f.after)
    }
    return d.length ? `${head}\n${d.slice(0, maxDiff).join('\n')}${d.length > maxDiff ? `\n… ${d.length - maxDiff} more diff lines` : ''}` : head
  }).join('\n\n')
}

/** BL-072d: "moved 1 file · created 1 file · deleted 1 file" ('' when the plan only edits text) */
export function fileOpsSummary(files: PlannedFile[]): string {
  const moved = files.filter((f) => f.from).length
  const created = files.filter((f) => !f.from && f.after !== null && f.before === null).length
  const deleted = files.filter((f) => f.after === null).length
  return [moved ? `moved ${plural(moved, 'file')}` : '', created ? `created ${plural(created, 'file')}` : '', deleted ? `deleted ${plural(deleted, 'file')}` : ''].filter(Boolean).join(' · ')
}

/** BL-072d: write a plan, tell the server, mark the files read; undefined on success */
export async function applyPlan(ctx: ToolContext, files: PlannedFile[]): Promise<string | undefined> {
  ctx.editing?.(plannedPaths(files))
  const err = await applyPlannedFiles(files, fsp, (f) => rel(ctx.cwd, f))
  if (err) return err.error
  for (const f of files) if (f.after !== null) ctx.readFiles.add(f.abs)
  const live = files.find((f) => f.after !== null)
  if (live) {
    const h = await poolOf(ctx).forFile(live.abs, ctx.cwd).catch(() => ({ error: '' }))
    if ('client' in h) try {
      h.client.filesMoved({
        renamed: files.filter((f) => f.from).map((f) => ({ from: f.from!, to: f.abs })),
        created: files.filter((f) => !f.from && f.after !== null && f.before === null).map((f) => f.abs),
        deleted: files.filter((f) => f.after === null).map((f) => f.abs),
        changed: files.filter((f) => f.after !== null && (f.from || f.before !== null)).map((f) => f.abs),
      })
    } catch {
      // Best-effort LSP notification: applied disk edits already succeeded.
    }
  }
  return undefined
}

const renderPlan = (ctx: ToolContext, p: RenamePlan, maxDiff = 40) => renderPlannedFiles(ctx, p.files, maxDiff)
const editTotals = (files: PlannedFile[]) => ({ edits: files.reduce((n, f) => n + f.edits, 0), files: files.filter((f) => f.edits > 0).length })

export const renameSymbolTool = defineTool({
  name: RENAME_SYMBOL_TOOL,
  kind: 'edit',
  description:
    'Rename a variable, function, class, method, type or field everywhere through the language server (follows imports and re-exports, skips unrelated same names, leaves comments and strings). Point at it like FindReferences. Needs a language server; otherwise use FindReferences + Edit.',
  inputSchema: z.object({ ...positionSchema, new_name: z.string().min(1).describe('The new identifier') }),
  subject: (i, ctx) => ({ tool: RENAME_SYMBOL_TOOL, kind: 'edit', paths: [resolvePath(ctx.cwd, i.path)] }),
  async preview(i, ctx) {
    const p = await planRename(i, ctx).catch((e) => ({ error: String(e?.message ?? e) }))
    if ('error' in p) return `${i.path}: rename ${i.symbol ?? ''} → ${i.new_name}\n(${p.error})`
    const t = editTotals(p.files)
    const ops = fileOpsSummary(p.files)
    return `Rename ${p.name} → ${i.new_name}: ${plural(t.edits, 'edit')} in ${plural(t.files, 'file')}${ops ? `; also ${ops}` : ''}\n\n${renderPlan(ctx, p, 12)}`
  },
  async execute(i, ctx) {
    const p = await planRename(i, ctx)
    if ('error' in p) return { output: p.error, isError: true }
    if (!p.files.length) return { output: 'Nothing to change.', isError: true }
    const err = await applyPlan(ctx, p.files)
    if (err) return { output: err, isError: true }
    const t = editTotals(p.files)
    const ops = fileOpsSummary(p.files)
    const skipped = p.skipped.length ? `\n\nNot done: ${plural(p.skipped.length, 'unknown change')} (${[...new Set(p.skipped)].join(', ')}) the server suggested.` : ''
    return { output: truncate(`Renamed ${p.name} → ${i.new_name}: ${plural(t.edits, 'edit')} in ${plural(t.files, 'file')} (${p.server})${ops ? `; also ${ops}` : ''}\n\n${renderPlan(ctx, p)}${skipped}`) }
  },
})

// ---------- BL-072b: diagnostics after edits ----------

export const AUTO_DIAGNOSTICS_LIMITS = { firstWaitMs: 15_000, waitMs: 5_000, maxErrors: 12, maxWarnings: 6 }

/** BL-072e: which problems auto-diagnostics reports: errors only (default) or errors and warnings */
export type AutoDiagnosticsLevel = 'errors' | 'warnings'

export interface DiagnosticsAfterEditOptions {
  /** 'warnings' also lists new warnings (after the errors, at most AUTO_DIAGNOSTICS_LIMITS.maxWarnings per file) */
  level?: AutoDiagnosticsLevel
  /** BL-072e: how many earlier edits of the same step are checked together with this one (per-step batching) */
  earlier?: number
  /** the step's last edit failed: only the `earlier` edits are checked ("after the 2 earlier edits in this step") */
  earlierOnly?: boolean
}

const diagKey = (d: LspDiagnostic) => `${d.code ?? ''}\u0000${d.message}`
const sevOf = (d: LspDiagnostic) => d.severity ?? 1

/**
 * After an edit tool changed `files`: ask their language servers for errors (and warnings with level 'warnings') and
 * describe them for the model — the ones the edit introduced ("new") apart from those that were there before (when
 * the server had looked at the file earlier). Undefined when there is nothing to say (clean, no server, not a source file).
 */
export async function diagnosticsAfterEdit(ctx: ToolContext, files: string[], opts: DiagnosticsAfterEditOptions = {}): Promise<string | undefined> {
  const pool = poolOf(ctx)
  const warnings = opts.level === 'warnings'
  const targets = [...new Set(files.map((f) => path.resolve(f)))].filter((f) => pool.specFor(f) && !/[\\/]node_modules[\\/]/.test(f) && fs.existsSync(f) && inside(ctx.cwd, f) && !ctx.readDenied?.(f, DIAGNOSTICS_TOOL))
  if (!targets.length) return undefined
  const groups = new Map<string, string[]>()
  for (const f of targets) {
    const id = pool.specFor(f)!.id
    groups.set(id, [...(groups.get(id) ?? []), f])
  }
  const blocks: string[] = []
  // [error, warning] counts: new (server had seen the file), unknown (first look), already there before
  const fresh = [0, 0]
  const unknown = [0, 0]
  let old = 0
  const servers: string[] = []
  for (const group of groups.values()) {
    const h = await pool.forFile(group[0]!, ctx.cwd)
    if ('error' in h) continue
    const before = new Map(group.map((f) => [f, h.client.cachedDiagnostics(f)]))
    const first = !group.some((f) => h.client.isOpen(f))
    const wait = h.spec.diagnosticsWaitMs ?? { first: AUTO_DIAGNOSTICS_LIMITS.firstWaitMs, next: AUTO_DIAGNOSTICS_LIMITS.waitMs }
    let results: Map<string, LspDiagnostic[]>
    try {
      results = (await h.client.diagnostics(group, { timeoutMs: first ? wait.first : wait.next, signal: ctx.signal })).results
    } catch {
      continue
    }
    servers.push(h.spec.name)
    for (const [f, all] of [...results].sort((a, b) => a[0].localeCompare(b[0]))) {
      const prev = before.get(f)
      const out = [rel(ctx.cwd, f)]
      let lines: string[] | undefined
      const src = (ln: number) => {
        if (!lines) {
          try {
            lines = fs.readFileSync(f, 'utf8').split('\n')
          } catch {
            lines = []
          }
        }
        return lines[ln]
      }
      for (const sev of warnings ? [1, 2] : [1]) {
        const k = sev - 1
        const probs = all.filter((d) => sevOf(d) === sev).sort((a, b) => a.range.start.line - b.range.start.line)
        if (!probs.length) continue
        // multiset of problems seen before the edit: the same message + code again is not new
        const seen = new Map<string, number>()
        for (const d of prev ?? []) if (sevOf(d) === sev) seen.set(diagKey(d), (seen.get(diagKey(d)) ?? 0) + 1)
        const isNew = probs.map((d) => {
          const n = seen.get(diagKey(d)) ?? 0
          if (n > 0) { seen.set(diagKey(d), n - 1); return false }
          return true
        })
        const nNew = prev ? isNew.filter(Boolean).length : probs.length
        if (prev) fresh[k]! += nNew
        else unknown[k]! += nNew
        old += probs.length - nNew
        if (!nNew) continue
        const word = sev === 1 ? 'error' : 'warning'
        const max = sev === 1 ? AUTO_DIAGNOSTICS_LIMITS.maxErrors : AUTO_DIAGNOSTICS_LIMITS.maxWarnings
        const shown = probs.filter((_, j) => !prev || isNew[j])
        for (const d of shown.slice(0, max)) {
          const code = d.code !== undefined ? ` ${typeof d.code === 'number' && /typescript/i.test(d.source ?? h.spec.name) ? `TS${d.code}` : d.code}` : ''
          out.push(`  ${d.range.start.line + 1}:${d.range.start.character + 1}  ${word}${code}  ${d.message.split('\n')[0]}`)
          const line = src(d.range.start.line)
          if (line !== undefined && line.trim()) out.push(`  ${String(d.range.start.line + 1).padStart(6)}│ ${clipLine(line)}`)
        }
        if (shown.length > max) out.push(`  … ${shown.length - max} more ${word}s (run Diagnostics)`)
      }
      if (out.length > 1) blocks.push(out.join('\n'))
    }
  }
  if (!fresh[0] && !unknown[0] && !fresh[1] && !unknown[1]) return undefined
  const part = (k: number, word: string) => [fresh[k] ? plural(fresh[k]!, `new ${word}`) : '', unknown[k] ? plural(unknown[k]!, word) : ''].filter(Boolean).join(' + ')
  const counts = [part(0, 'error'), part(1, 'warning')].filter(Boolean).join(', ')
  const already = old ? ` (${old} more ${old === 1 ? 'was' : 'were'} already there before)` : ''
  const n = opts.earlier ?? 0
  const what = opts.earlierOnly
    ? `the ${n === 1 ? 'earlier edit' : `${n} earlier edits`} in this step`
    : n > 0 ? `this edit and the ${n === 1 ? 'one' : n} before it in this step` : 'this edit'
  return `[Diagnostics after ${what} (${servers.join(', ')}): ${counts}${already}]\n${blocks.join('\n')}`
}
