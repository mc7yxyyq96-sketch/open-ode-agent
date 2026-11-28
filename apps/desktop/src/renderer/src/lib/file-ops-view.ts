// BL-258: the MoveFile / RenameSymbol text (what the model reads) → files grouped into a folder tree for the tool card
// and the approval card: each file says what happens to it (moved / edited / created / replaced / deleted) and carries
// its diff. Pure; anything it can't read returns undefined and the card keeps the plain text.
import { parseDiff, type DiffLine } from '@ode/client'
import { fileCounts, sameFile, type DiagFile } from './auto-diag'

export type FileOp = 'moved' | 'edited' | 'created' | 'replaced' | 'deleted'

export interface FileOpEntry {
  /** where the file is after the change (for a deleted file: where it was) */
  path: string
  /** moved files: where it came from */
  from?: string
  op: FileOp
  edits: number
  /** created / replaced: line count of the new content */
  lines?: number
  /** moved over an existing file */
  replaces?: boolean
  diff: DiffLine[]
  /** "… N more diff lines" (the text was cut) */
  moreDiff: number
}

export interface FileOpsView {
  tool: 'MoveFile' | 'RenameSymbol'
  /** false: an approval preview ("Move …", "Rename …") */
  done: boolean
  /** MoveFile */
  from?: string
  to?: string
  /** MoveFile of a folder: how many files it holds */
  folderFiles?: number
  /** RenameSymbol */
  symbol?: string
  newName?: string
  edits: number
  editedFiles: number
  server?: string
  /** MoveFile: what happened to imports */
  imports?: 'updated' | 'none' | 'not-updated'
  importsWhy?: string
  files: FileOpEntry[]
  /** folder moves list only files that changed; the rest moved along unchanged */
  movedAlong: number
  /** "Not done: …" */
  skipped?: string
  /** characters cut from the middle of a long result */
  truncated?: number
  /** anything else the text said (hints) */
  notes: string[]
}

const num = (s: string | undefined) => (s ? Number(s) : 0)

function parseHead(tool: 'MoveFile' | 'RenameSymbol', head: string): Omit<FileOpsView, 'files' | 'movedAlong' | 'notes'> | undefined {
  if (tool === 'MoveFile') {
    const m = /^(Moved|Move) (.+?) → (.+?)(?: \(folder, (\d+) files?\))?; (.*)$/.exec(head)
    if (!m) return undefined
    const rest = m[5]!
    const base = { tool, done: m[1] === 'Moved', from: m[2]!, to: m[3]!, ...(m[4] ? { folderFiles: Number(m[4]) } : {}) }
    const up = /^(?:updated|updates) (\d+) import edits? in (\d+) files? \((.+)\)$/.exec(rest)
    if (up) return { ...base, edits: num(up[1]), editedFiles: num(up[2]), server: up[3]!, imports: 'updated' }
    const none = /^no imports to update \((.+)\)$/.exec(rest)
    if (none) return { ...base, edits: 0, editedFiles: 0, server: none[1]!, imports: 'none' }
    const not = /^imports not updated: (.*)$/.exec(rest)
    if (not) return { ...base, edits: 0, editedFiles: 0, imports: 'not-updated', importsWhy: not[1]! }
    return undefined
  }
  const m = /^(Renamed|Rename) (\S+) → (\S+): (\d+) edits? in (\d+) files?(?: \(([^)]+)\))?(?:; also .*)?$/.exec(head)
  if (!m) return undefined
  return { tool, done: m[1] === 'Renamed', symbol: m[2]!, newName: m[3]!, edits: num(m[4]), editedFiles: num(m[5]), ...(m[6] ? { server: m[6] } : {}) }
}

/** one "file (…)" block head of core's renderPlannedFiles */
function parseFileHead(line: string): Omit<FileOpEntry, 'diff' | 'moreDiff'> | undefined {
  let m = /^(\S.*?) \(deleted\)$/.exec(line)
  if (m) return { path: m[1]!, op: 'deleted', edits: 0 }
  m = /^(\S.*?) → (\S.*?) \(moved(?:, (\d+) edits?)?(, replaces the file there)?\)$/.exec(line)
  if (m) return { path: m[2]!, from: m[1]!, op: 'moved', edits: num(m[3]), ...(m[4] ? { replaces: true } : {}) }
  m = /^(\S.*?) \((new file|replaced), (\d+) lines?\)$/.exec(line)
  if (m) return { path: m[1]!, op: m[2] === 'new file' ? 'created' : 'replaced', edits: 0, lines: num(m[3]) }
  m = /^(\S.*?) \((\d+) edits?\)$/.exec(line)
  if (m) return { path: m[1]!, op: 'edited', edits: num(m[2]) }
  return undefined
}

export function parseFileOpsOutput(tool: string, text: string | undefined): FileOpsView | undefined {
  if ((tool !== 'MoveFile' && tool !== 'RenameSymbol') || !text) return undefined
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/)
  const head = parseHead(tool, blocks[0]!.split('\n')[0]!.trim())
  if (!head) return undefined
  const v: FileOpsView = { ...head, files: [], movedAlong: 0, notes: [] }
  for (const b of blocks.slice(1)) {
    const lines = b.split('\n')
    const fh = parseFileHead(lines[0]!)
    if (fh) {
      const more = /^… (\d+) more diff lines?$/.exec(lines[lines.length - 1]!.trim())
      const body = (more ? lines.slice(1, -1) : lines.slice(1)).join('\n')
      v.files.push({ ...fh, diff: body ? parseDiff(body).lines : [], moreDiff: more ? Number(more[1]) : 0 })
      continue
    }
    const t = b.trim()
    // "(2 files move with the folder)" / "(moved 2 files with the folder)" — the folder's unchanged files
    const along = /^\((?:(\d+) files? move|moved (\d+) files?) with the folder\)$/.exec(t)
    if (along) {
      v.movedAlong = Math.max(0, num(along[1] ?? along[2]) - v.files.filter((f) => f.op === 'moved').length)
      continue
    }
    // a long result was cut in the middle: say so, and drop the diff lines left over from a block whose head was cut
    const cut = /^\.\.\. \[(\d+) characters truncated\] \.\.\.$/.exec(t)
    if (cut) {
      v.truncated = Number(cut[1])
      continue
    }
    if (/^\s*\d+ [-+] /.test(lines[0]!)) continue
    if (/^Not done: /.test(t)) v.skipped = t.replace(/^Not done: /, '')
    else if (t) v.notes.push(t)
  }
  return v
}

export interface OpCounts {
  moved: number
  edited: number
  created: number
  deleted: number
}

/** how many files each kind of change touched (replaced files count as created) */
export function opCounts(v: FileOpsView): OpCounts {
  const c: OpCounts = { moved: v.movedAlong, edited: 0, created: 0, deleted: 0 }
  for (const f of v.files) {
    if (f.op === 'moved') c.moved++
    else if (f.op === 'edited') c.edited++
    else if (f.op === 'deleted') c.deleted++
    else c.created++
  }
  return c
}

export interface FolderNode {
  kind: 'dir'
  /** "src/shop" when single-child folders are joined */
  name: string
  path: string
  /** this folder is where a moved folder landed */
  movedFrom?: string
  children: TreeNode[]
}
export interface FileNode {
  kind: 'file'
  name: string
  entry: FileOpEntry
}
export type TreeNode = FolderNode | FileNode

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '')

/**
 * Files by folder (folders first, then files, by name). Chains of folders that only hold one folder are joined
 * ("src/shop"), except the folder a moved folder landed in, which stays its own row.
 */
export function fileOpsTree(v: FileOpsView): TreeNode[] {
  const root: FolderNode = { kind: 'dir', name: '', path: '', children: [] }
  const landed = v.tool === 'MoveFile' && v.folderFiles !== undefined && v.to ? norm(v.to) : undefined
  const dirAt = (parts: string[]): FolderNode => {
    let cur = root
    for (let i = 0; i < parts.length; i++) {
      const p = parts.slice(0, i + 1).join('/')
      let next = cur.children.find((c): c is FolderNode => c.kind === 'dir' && c.path === p)
      if (!next) {
        next = { kind: 'dir', name: parts[i]!, path: p, children: [] }
        cur.children.push(next)
      }
      cur = next
    }
    return cur
  }
  if (landed) {
    const d = dirAt(landed.split('/'))
    d.movedFrom = norm(v.from!)
  }
  for (const e of v.files) {
    const parts = norm(e.path).split('/')
    const name = parts.pop()!
    dirAt(parts).children.push({ kind: 'file', name, entry: e })
  }
  const tidy = (d: FolderNode): FolderNode => {
    d.children = d.children.map((c) => (c.kind === 'dir' ? tidy(c) : c))
    d.children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
    // join "src" + "shop" into "src/shop" while a folder holds just one folder and isn't the landed one
    while (d.path && !d.movedFrom && d.children.length === 1 && d.children[0]!.kind === 'dir' && !d.children[0]!.movedFrom) {
      const only = d.children[0] as FolderNode
      d.name = `${d.name}/${only.name}`
      d.path = only.path
      d.children = only.children
    }
    return d
  }
  tidy(root)
  return root.children
}

/** every file entry in tree order (what keyboard / "expand all" walks) */
export function treeFiles(nodes: TreeNode[]): FileOpEntry[] {
  return nodes.flatMap((n) => (n.kind === 'file' ? [n.entry] : treeFiles(n.children)))
}

/** +adds −dels of one file's diff */
export function entryStat(e: FileOpEntry): { adds: number; dels: number } {
  let adds = 0
  let dels = 0
  for (const l of e.diff) {
    if (l.sign === '+') adds++
    else if (l.sign === '-') dels++
  }
  return { adds, dels }
}

/** BL-258 decision: open every diff when they are short together (≤ 40 lines), otherwise none */
export const OPEN_DIFFS_MAX_LINES = 40
export function diffsStartOpen(v: FileOpsView): boolean {
  const n = v.files.reduce((s, f) => s + f.diff.length, 0)
  return n > 0 && n <= OPEN_DIFFS_MAX_LINES
}

/** lines a peek should mark in this file: the new side of its diff */
export function entryMarks(e: FileOpEntry): number[] {
  return [...new Set(e.diff.filter((l) => l.sign === '+' && l.n).map((l) => Number(l.n)))]
}

// ── BL-261: language-server problems on the tree's files ──────────────────────────────────────────────────────────────

export interface ProblemCounts {
  errors: number
  warnings: number
}

/**
 * Each file of the card that the check lists → its problems. A deleted file has none (it's gone); `skip` leaves out
 * files a later edit of the step changed again (their problems belong to that edit, and line numbers moved).
 */
export function entryProblems(v: FileOpsView, diag: readonly DiagFile[] | undefined, cwd?: string, skip?: (path: string) => boolean): Map<string, DiagFile> {
  const out = new Map<string, DiagFile>()
  if (!diag?.length) return out
  for (const e of v.files) {
    if (e.op === 'deleted' || skip?.(e.path)) continue
    const f = diag.find((d) => sameFile(d.path, e.path, cwd))
    if (f) out.set(e.path, f)
  }
  return out
}

/** errors / warnings of a set of files (one file, a folder's files, the whole card) */
export function sumCounts(files: Iterable<DiagFile | undefined>): ProblemCounts {
  const c = { errors: 0, warnings: 0 }
  for (const f of files) {
    if (!f) continue
    const n = fileCounts(f)
    c.errors += n.errors
    c.warnings += n.warnings
  }
  return c
}

/** a folder row: the problems of every file under it */
export function folderProblems(d: FolderNode, probs: ReadonlyMap<string, DiagFile>): ProblemCounts & { files: number } {
  const files = treeFiles(d.children).map((e) => probs.get(e.path)).filter((f): f is DiagFile => !!f)
  return { ...sumCounts(files), files: files.length }
}

/** "Only files with problems": the same view, keeping just the files the check lists (folder moves: no along-count) */
export function onlyProblemFiles(v: FileOpsView, probs: ReadonlyMap<string, DiagFile>): FileOpsView {
  return { ...v, files: v.files.filter((f) => probs.has(f.path)), movedAlong: 0 }
}
