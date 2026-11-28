/** BL-072: turn an LSP WorkspaceEdit into new file contents (applied by the tool, never by the server). */
import path from 'node:path'
import { replaceFile } from '../tools/safe-write'
import { fromUri, type LspPosition, type LspTextEdit, type LspWorkspaceEdit } from './client'

/** offsets of each line start; LSP characters are UTF-16 code units, same as JS string indices */
export function lineStarts(text: string): number[] {
  const out = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1)
  return out
}

export function offsetAt(text: string, starts: number[], p: LspPosition): number {
  if (p.line >= starts.length) return text.length
  const lineStart = starts[p.line]!
  const lineEnd = p.line + 1 < starts.length ? starts[p.line + 1]! - 1 : text.length
  return Math.min(lineStart + Math.max(0, p.character), lineEnd)
}

export function applyTextEdits(text: string, edits: LspTextEdit[]): string {
  const starts = lineStarts(text)
  const spans = edits
    .map((e) => ({ from: offsetAt(text, starts, e.range.start), to: offsetAt(text, starts, e.range.end), text: e.newText }))
    .sort((a, b) => b.from - a.from || b.to - a.to)
  let out = text
  let limit = Infinity
  for (const s of spans) {
    if (s.to > limit) throw new Error('overlapping edits')
    out = out.slice(0, s.from) + s.text + out.slice(s.to)
    limit = s.from
  }
  return out
}

/** the text edits per absolute file path, plus file operations we don't perform */
export function editsByFile(we: LspWorkspaceEdit | null | undefined): { files: Map<string, LspTextEdit[]>; skipped: string[] } {
  const files = new Map<string, LspTextEdit[]>()
  const skipped: string[] = []
  const add = (uri: string, edits: LspTextEdit[]) => {
    const f = path.resolve(fromUri(uri))
    files.set(f, [...(files.get(f) ?? []), ...edits])
  }
  if (we?.documentChanges?.length) {
    for (const c of we.documentChanges) {
      if ('textDocument' in c && Array.isArray((c as any).edits)) add((c as any).textDocument.uri, (c as any).edits)
      else skipped.push(String((c as any).kind ?? 'unknown'))
    }
  } else if (we?.changes) for (const [uri, edits] of Object.entries(we.changes)) add(uri, edits)
  for (const [f, e] of files) if (!e.length) files.delete(f)
  return { files, skipped }
}

// ---------- BL-072d: resource operations (create / rename / delete files) ----------

export type LspFileOp =
  | { kind: 'edit'; file: string; edits: LspTextEdit[] }
  | { kind: 'create'; file: string; overwrite?: boolean; ignoreIfExists?: boolean }
  | { kind: 'rename'; from: string; to: string; overwrite?: boolean; ignoreIfExists?: boolean }
  | { kind: 'delete'; file: string; recursive?: boolean; ignoreIfNotExists?: boolean }

/** a WorkspaceEdit as ordered operations (documentChanges run in order; `changes` are text edits only) */
export function workspaceEditOps(we: LspWorkspaceEdit | null | undefined): { ops: LspFileOp[]; unknown: string[] } {
  const ops: LspFileOp[] = []
  const unknown: string[] = []
  const abs = (uri: unknown) => path.resolve(fromUri(String(uri)))
  if (we?.documentChanges?.length) {
    for (const c of we.documentChanges as any[]) {
      const o = c?.options ?? {}
      if (c && 'textDocument' in c && Array.isArray(c.edits)) {
        if (c.edits.length) ops.push({ kind: 'edit', file: abs(c.textDocument.uri), edits: c.edits })
      } else if (c?.kind === 'create' && c.uri) ops.push({ kind: 'create', file: abs(c.uri), overwrite: !!o.overwrite, ignoreIfExists: !!o.ignoreIfExists })
      else if (c?.kind === 'rename' && c.oldUri && c.newUri) ops.push({ kind: 'rename', from: abs(c.oldUri), to: abs(c.newUri), overwrite: !!o.overwrite, ignoreIfExists: !!o.ignoreIfExists })
      else if (c?.kind === 'delete' && c.uri) ops.push({ kind: 'delete', file: abs(c.uri), recursive: !!o.recursive, ignoreIfNotExists: !!o.ignoreIfNotExists })
      else unknown.push(String(c?.kind ?? 'unknown'))
    }
  } else if (we?.changes) for (const [uri, edits] of Object.entries(we.changes)) if (edits?.length) ops.push({ kind: 'edit', file: abs(uri), edits })
  return { ops, unknown }
}

/** what one path looks like after a workspace edit */
export interface PlannedFile {
  /** final path */
  abs: string
  /** content on disk now (null: missing) */
  before: string | null
  /** content afterwards (null: deleted) */
  after: string | null
  /** text edits applied to this content (after any move) */
  edits: number
  /** moved here from this path (its old content is the base of `after`) */
  from?: string
  /** the moved file's content before the edits */
  base?: string
  /** a file that already existed here is replaced */
  replaces?: boolean
}

export type FileReader = (abs: string) => string | null | { dir: true }

/**
 * Run the operations against a virtual copy of the files (nothing is written): the end state of every path they touch.
 * Folder operations are refused (we only move, create and delete single files); an operation that would fail per the
 * LSP spec (create over an existing file without overwrite, rename/delete of a missing file) fails the whole plan.
 */
export function simulateFileOps(ops: LspFileOp[], read: FileReader, show: (abs: string) => string = (p) => p): { files: PlannedFile[] } | { error: string } {
  interface S { content: string | null; origin: string | null; edits: number; fresh: boolean }
  const disk = new Map<string, string | null>()
  const state = new Map<string, S>()
  const order: string[] = []
  const load = (p: string): string | null | { dir: true } => {
    if (disk.has(p)) return disk.get(p)!
    const r = read(p)
    if (r && typeof r === 'object') return r
    disk.set(p, r)
    return r
  }
  const get = (p: string): S | { error: string } => {
    const s = state.get(p)
    if (s) return s
    const r = load(p)
    if (r && typeof r === 'object') return { error: `${show(p)} is a folder — only single files can be created, moved or deleted.` }
    const n: S = { content: r, origin: r === null ? null : p, edits: 0, fresh: false }
    state.set(p, n)
    order.push(p)
    return n
  }
  for (const op of ops) {
    if (op.kind === 'edit') {
      const s = get(op.file)
      if ('error' in s) return s
      if (s.content === null) return { error: `the edits change ${show(op.file)}, which doesn't exist.` }
      try {
        s.content = applyTextEdits(s.content, op.edits)
      } catch (e: any) {
        return { error: `the edits for ${show(op.file)} can't be applied (${e?.message ?? e}).` }
      }
      s.edits += op.edits.length
    } else if (op.kind === 'create') {
      const s = get(op.file)
      if ('error' in s) return s
      if (s.content !== null) {
        if (op.ignoreIfExists && !op.overwrite) continue
        if (!op.overwrite) return { error: `it would create ${show(op.file)}, which already exists.` }
      }
      Object.assign(s, { content: '', origin: null, edits: 0, fresh: true })
    } else if (op.kind === 'rename') {
      if (op.from === op.to) continue
      const s = get(op.from)
      if ('error' in s) return s
      if (s.content === null) return { error: `it would move ${show(op.from)}, which doesn't exist.` }
      const t = get(op.to)
      if ('error' in t) return t
      if (t.content !== null) {
        if (op.ignoreIfExists && !op.overwrite) continue
        if (!op.overwrite) return { error: `it would move ${show(op.from)} onto ${show(op.to)}, which already exists.` }
      }
      Object.assign(t, { content: s.content, origin: s.origin, edits: s.edits, fresh: s.fresh })
      Object.assign(s, { content: null, origin: null, edits: 0, fresh: false })
    } else {
      const s = get(op.file)
      if ('error' in s) return s
      if (s.content === null) {
        if (op.ignoreIfNotExists) continue
        return { error: `it would delete ${show(op.file)}, which doesn't exist.` }
      }
      Object.assign(s, { content: null, origin: null, edits: 0, fresh: false })
    }
  }
  const files: PlannedFile[] = []
  const movedAway = new Set<string>()
  for (const p of order) {
    const s = state.get(p)!
    if (s.content !== null && s.origin && s.origin !== p) movedAway.add(s.origin)
  }
  for (const p of order) {
    const s = state.get(p)!
    const before = disk.get(p) ?? null
    const moved = s.content !== null && s.origin !== null && s.origin !== p
    if (!moved && before === s.content && !(s.fresh && before !== null)) continue
    if (s.content === null && before === null) continue
    const f: PlannedFile = { abs: p, before, after: s.content, edits: s.edits }
    if (moved) {
      f.from = s.origin!
      f.base = disk.get(s.origin!) ?? ''
    }
    if (before !== null && s.content !== null && (moved || s.fresh)) f.replaces = true
    // a file moved away is reported once, at its new place
    if (s.content === null && movedAway.has(p)) continue
    files.push(f)
  }
  return { files }
}

/** the paths a plan writes or removes (moved-away sources included), for checkpoints and permission checks */
export function plannedPaths(files: PlannedFile[]): string[] {
  return [...new Set(files.flatMap((f) => (f.from ? [f.from, f.abs] : [f.abs])))]
}

/**
 * Write a simulated plan to disk: every final content first (folders created, a moved file keeps its mode), then
 * deletes (including the old places of moved files). Refuses when any file changed since planning; on a write
 * error, puts back what it already changed.
 * Each file is replaced whole through `write` (default: the temp-file-and-rename replaceFile of Edit / Write), so a
 * full disk or the app being killed during a rename leaves every file either as it was or fully renamed — never cut
 * off or empty, as the in-place writeFile did (and the put-back itself could then fail on the same full disk).
 */
export async function applyPlannedFiles(
  files: PlannedFile[],
  fsp: typeof import('node:fs/promises'),
  show: (abs: string) => string = (p) => p,
  write: (abs: string, data: string) => Promise<void> = replaceFile,
): Promise<{ error: string } | undefined> {
  const now = async (p: string) => fsp.readFile(p, 'utf8').catch((e: any) => (e?.code === 'ENOENT' ? null : Promise.reject(e)))
  const sources = new Map<string, string | null>()
  for (const f of files) {
    if ((await now(f.abs)) !== f.before) return { error: `${show(f.abs)} changed while planning — try again.` }
    if (f.from && !sources.has(f.from)) sources.set(f.from, await now(f.from))
  }
  for (const [src, text] of sources) if (text === null) return { error: `${show(src)} disappeared while planning — try again.` }
  const removes = new Set<string>()
  for (const f of files) {
    if (f.from) removes.add(f.from)
    if (f.after === null) removes.add(f.abs)
  }
  for (const f of files) if (f.after !== null) removes.delete(f.abs)
  const undo: Array<() => Promise<void>> = []
  try {
    for (const f of files) {
      if (f.after === null) continue
      await fsp.mkdir(path.dirname(f.abs), { recursive: true })
      const prev = f.before
      undo.push(async () => (prev === null ? fsp.rm(f.abs, { force: true }) : write(f.abs, prev)))
      await write(f.abs, f.after)
      if (f.from) await fsp.stat(f.from).then((st) => fsp.chmod(f.abs, st.mode & 0o7777)).catch(() => {})
    }
    for (const p of removes) {
      const prev = sources.get(p) ?? files.find((f) => f.abs === p)?.before ?? null
      await fsp.rm(p, { force: true })
      if (prev !== null) undo.push(async () => write(p, prev))
    }
  } catch (e: any) {
    for (const u of undo.reverse()) await u().catch(() => {})
    return { error: `couldn't write the changes (${e?.message ?? e}); what was already written was put back.` }
  }
  return undefined
}
