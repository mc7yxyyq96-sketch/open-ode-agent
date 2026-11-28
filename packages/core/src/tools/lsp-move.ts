/**
 * BL-072d: `MoveFile` — move or rename a file or folder and let the language server fix the imports that point at it
 * (`workspace/willRenameFiles`, e.g. typescript-language-server). The import edits and the move are planned together,
 * shown in the approval prompt, and written in one go (checkpointed, so a rewind puts everything back). Without a
 * server that supports it the file is still moved and the reply says imports were not updated.
 */
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { defineTool, truncate, type ToolContext } from './types'
import { rel, resolvePath } from './util'
import { simulateFileOps, workspaceEditOps, type LspFileOp, type PlannedFile } from '../lsp/edits'
import { applyPlan, checkPlannedPaths, fileOpsSummary, inside, planReader, plural, poolOf, renderPlannedFiles } from './lsp'

export const MOVE_FILE_TOOL = 'MoveFile'
export const MOVE_FILE_LIMITS = { maxFiles: 500 }

interface MovePlan {
  from: string
  to: string
  folder: boolean
  files: PlannedFile[]
  /** import edits made by the server (0 when none or no server) */
  edits: number
  editedFiles: number
  server?: string
  /** why imports were not updated */
  noImports?: string
  skipped: string[]
}

function listSymlinks(dir: string, out: Array<{ from: string; target: string }> = []): Array<{ from: string; target: string }> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isSymbolicLink()) {
      try {
        out.push({ from: p, target: fs.readlinkSync(p) })
      } catch {}
    } else if (e.isDirectory()) listSymlinks(p, out)
  }
  return out
}

function moveFolderSymlinks(fromDir: string, toDir: string): void {
  for (const link of listSymlinks(fromDir)) {
    const relLink = path.relative(fromDir, link.from)
    const dest = path.join(toDir, relLink)
    let target = link.target
    if (!path.isAbsolute(target)) {
      const resolvedOld = path.resolve(path.dirname(link.from), target)
      const movedTarget = inside(fromDir, resolvedOld) ? path.join(toDir, path.relative(fromDir, resolvedOld)) : resolvedOld
      target = path.relative(path.dirname(dest), movedTarget) || '.'
    }
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.symlinkSync(target, dest)
      fs.unlinkSync(link.from)
    } catch {}
  }
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) listFiles(p, out)
    else if (e.isFile()) out.push(p)
    if (out.length > MOVE_FILE_LIMITS.maxFiles) break
  }
  return out
}

/** where `to` lands: into an existing folder (or one written with a trailing slash) keeps the name */
export function moveTarget(cwd: string, from: string, to: string): string {
  const abs = resolvePath(cwd, to)
  const intoDir = /[\\/]$/.test(to) || (fs.existsSync(abs) && fs.statSync(abs).isDirectory() && path.resolve(abs) !== path.resolve(from))
  return intoDir ? path.join(abs, path.basename(from)) : abs
}

async function planMove(i: { from: string; to: string; update_imports?: boolean }, ctx: ToolContext): Promise<MovePlan | { error: string }> {
  const from = resolvePath(ctx.cwd, i.from)
  let st: fs.Stats
  try {
    st = fs.statSync(from)
  } catch {
    return { error: `${i.from} doesn't exist.` }
  }
  if (!st.isFile() && !st.isDirectory()) return { error: `${i.from} is not a file or folder.` }
  const to = moveTarget(ctx.cwd, from, i.to)
  if (path.resolve(to) === path.resolve(from)) return { error: `${i.from} is already there.` }
  if (fs.existsSync(to)) return { error: `${rel(ctx.cwd, to)} already exists — move it away first or pick another name.` }
  const folder = st.isDirectory()
  if (folder && inside(from, to)) return { error: `Can't move a folder into itself (${rel(ctx.cwd, to)}).` }
  if (from === path.resolve(ctx.cwd)) return { error: "Can't move the project folder itself." }
  const sources = folder ? listFiles(from) : [from]
  if (sources.length > MOVE_FILE_LIMITS.maxFiles) return { error: `${i.from} holds more than ${MOVE_FILE_LIMITS.maxFiles} files — move it with a shell command instead.` }
  const moves: LspFileOp[] = sources.map((f) => ({ kind: 'rename', from: f, to: path.join(to, path.relative(from, f)) }))
  if (!folder) (moves[0] as any).to = to
  const bad = checkPlannedPaths(ctx, [from, to, ...moves.flatMap((m) => (m.kind === 'rename' ? [m.from, m.to] : []))], 'moved')
  if (bad) return { error: bad }

  // ask the language server which imports change
  let ops: LspFileOp[] = []
  let skipped: string[] = []
  let server: string | undefined
  let noImports: string | undefined
  if (i.update_imports === false) noImports = 'not asked to (update_imports: false)'
  else {
    const pool = poolOf(ctx)
    const probe = sources.find((f) => pool.specFor(f))
    if (!probe) noImports = 'no language server handles these files'
    else {
      const h = await pool.forFile(probe, ctx.cwd)
      if ('error' in h) noImports = h.error
      else {
        server = h.spec.name
        try {
          const we = await h.client.willRenameFiles([{ from, to }], ctx.signal, probe)
          if (we === false) noImports = `${h.spec.name} can't update imports for moved files`
          else ({ ops, unknown: skipped } = workspaceEditOps(we))
        } catch (e: any) {
          noImports = `${h.spec.name}: ${e?.message ?? e}`
        }
      }
    }
  }
  // edits to files outside the workspace (e.g. a parent package importing this one) are left out, not applied
  const outside = ops.filter((o) => o.kind !== 'edit' || !inside(ctx.cwd, o.file) || /[\\/]node_modules[\\/]/.test(o.file))
  ops = ops.filter((o) => !outside.includes(o))
  if (outside.length) skipped.push(...outside.map((o) => (o.kind === 'edit' ? `edit of ${rel(ctx.cwd, o.file)}` : o.kind)))
  const editBad = checkPlannedPaths(ctx, ops.map((o) => (o as any).file), 'moved')
  if (editBad) return { error: `${editBad} (the import updates would change it)` }
  const sim = simulateFileOps([...ops, ...moves], planReader(), (f) => rel(ctx.cwd, f))
  if ('error' in sim) return { error: `Can't plan the move: ${sim.error}` }
  const files = sim.files.sort((a, b) => Number(!!b.from) - Number(!!a.from) || a.abs.localeCompare(b.abs))
  const edits = files.reduce((n, f) => n + f.edits, 0)
  return { from, to, folder, files, edits, editedFiles: files.filter((f) => f.edits > 0).length, server, noImports, skipped }
}

function headline(ctx: ToolContext, p: MovePlan, done: boolean): string {
  const what = `${rel(ctx.cwd, p.from)} → ${rel(ctx.cwd, p.to)}${p.folder ? ` (folder, ${plural(p.files.filter((f) => f.from).length, 'file')})` : ''}`
  const imports = p.noImports
    ? `imports not updated: ${p.noImports}`
    : p.edits
      ? `${done ? 'updated' : 'updates'} ${plural(p.edits, 'import edit')} in ${plural(p.editedFiles, 'file')} (${p.server})`
      : `no imports to update (${p.server})`
  return `${done ? 'Moved' : 'Move'} ${what}; ${imports}`
}

export const moveFileTool = defineTool({
  name: MOVE_FILE_TOOL,
  kind: 'edit',
  description:
    'Move or rename a file or folder in the project and update the imports that point at it, through the language server. `to` is a new path or an existing folder. Refuses to overwrite. Without a language server the file is still moved and the result says imports were not updated; then fix them with Grep + Edit. Prefer it over `mv` for source files.',
  inputSchema: z.object({
    from: z.string().describe('File or folder to move'),
    to: z.string().describe('New path, or an existing folder to move it into'),
    update_imports: z.boolean().optional().describe('Ask the language server to fix imports (default true)'),
  }),
  subject: (i, ctx) => ({ tool: MOVE_FILE_TOOL, kind: 'edit', paths: [resolvePath(ctx.cwd, i.from), moveTarget(ctx.cwd, resolvePath(ctx.cwd, i.from), i.to)] }),
  async preview(i, ctx) {
    const p = await planMove(i, ctx).catch((e) => ({ error: String(e?.message ?? e) }))
    if ('error' in p) return `Move ${i.from} → ${i.to}\n(${p.error})`
    const blocks = renderPlannedFiles(ctx, p.files.filter((f) => !p.folder || f.edits || !f.from), 12)
    return `${headline(ctx, p, false)}${blocks ? `\n\n${blocks}` : ''}${p.folder ? `\n\n(${plural(p.files.filter((f) => f.from).length, 'file')} move with the folder)` : ''}`
  },
  async execute(i, ctx) {
    const p = await planMove(i, ctx)
    if ('error' in p) return { output: p.error, isError: true }
    const err = await applyPlan(ctx, p.files)
    if (err) return { output: err, isError: true }
    if (p.folder) {
      moveFolderSymlinks(p.from, p.to)
      removeEmptyDirs(p.from, (d) => fs.mkdirSync(path.join(p.to, path.relative(p.from, d)), { recursive: true }))
    }
    const shown = p.folder ? p.files.filter((f) => f.edits || !f.from) : p.files
    const ops = fileOpsSummary(p.files)
    const hint = p.noImports ? `\n\nCheck what imported ${path.basename(p.from).replace(/\.[^.]+$/, '')} (Grep for the old path) and fix those imports with Edit.` : ''
    const skipped = p.skipped.length ? `\n\nNot done: ${[...new Set(p.skipped)].slice(0, 5).join(', ')}${p.skipped.length > 5 ? ` and ${p.skipped.length - 5} more` : ''} (outside the workspace or unknown).` : ''
    const moved = p.folder ? `\n\n(${ops} with the folder)` : ''
    const blocks = renderPlannedFiles(ctx, shown)
    return { output: truncate(`${headline(ctx, p, true)}${blocks ? `\n\n${blocks}` : ''}${moved}${hint}${skipped}`) }
  },
})

/** after a folder move: drop the folders left empty (never a folder that still has anything in it) */
function removeEmptyDirs(dir: string, keep: (emptyDir: string) => void): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) if (e.isDirectory()) removeEmptyDirs(path.join(dir, e.name), keep)
  try {
    if (fs.readdirSync(dir).length) return
    // an empty folder inside the moved one still exists at the new place
    keep(dir)
    fs.rmdirSync(dir)
  } catch {}
}
