// BL-260: in a step with several edits core checks the files once, after the last edit (BL-072e), and the problems are
// appended to that last edit's result only. This links each earlier edit of the step to that check, so its card can
// mark its own diff rows and list its own file's problems (or say the file came out clean). Pure (no React).
import type { ChatItem } from '@ode/client'
import { parseAutoDiag, sameFile, type DiagFile } from './auto-diag'
import { splitAutoDiagnostics, type AutoDiagnosticsPart } from './code-tools'
import { parseFileOpsOutput } from './file-ops-view'

/** tools core counts as edits of a step (registry kind 'edit') */
export const STEP_EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MoveFile', 'RenameSymbol'])
/** of those, the ones whose card is an edit card with a diff (one file) */
const ONE_FILE = new Set(['Edit', 'Write'])

type ItemLike = ChatItem
type ToolLike = Extract<ChatItem, { kind: 'tool' }>

export interface StepDiagLink {
  /** the tool call whose result carries the step's check */
  checkId: string
  /** that call's file (Edit/Write) for the label, if any */
  checkPath?: string
  diag: AutoDiagnosticsPart
  /** this card's file in the check; undefined → not listed (clean, when `parsed`) */
  file?: DiagFile
  /** the check text could be read as a list (otherwise only a link is shown) */
  parsed: boolean
  /** a later edit of the step changed the same file: line numbers no longer match this card's diff */
  later: boolean
  /** BL-261: a MoveFile / RenameSymbol (many files): every file of the check, and the files later edits of the step changed */
  all?: DiagFile[]
  laterPaths?: string[]
  /** the files that MoveFile / RenameSymbol touched (normalized) */
  touched?: string[]
}

/** BL-261: the files a MoveFile / RenameSymbol result touched (where they are now, and where moved ones were) */
function opsPaths(it: ToolLike): string[] {
  const v = parseFileOpsOutput(it.name, splitAutoDiagnostics(it.output).body)
  return v ? v.files.flatMap((f) => [f.path, ...(f.from ? [f.from] : [])]) : []
}

const norm = (p: string, cwd?: string) => {
  let s = p.replace(/\\/g, '/').replace(/^\.\//, '')
  const root = cwd ? cwd.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : undefined
  if (root && s.startsWith(root)) s = s.slice(root.length)
  return s
}
const filePath = (it: ToolLike): string | undefined => (typeof it.input?.file_path === 'string' ? it.input.file_path : undefined)

/**
 * For each earlier edit (Edit/Write) of a batched step: the check it was part of. Walks back from every result that
 * says "after this edit and the N before it in this step" (or "the N earlier edits in this step") over the same run of
 * tool calls, taking the N most recent successful edits; stops at anything that is not a tool call (or hook note) and at
 * an edit that carries its own check (an earlier step).
 */
export function stepDiagLinks(items: readonly ItemLike[], cwd?: string): Map<string, StepDiagLink> {
  const out = new Map<string, StepDiagLink>()
  items.forEach((it, i) => {
    if (it.kind !== 'tool' || !STEP_EDIT_TOOLS.has(it.name) || (it.status !== 'done' && it.status !== 'error')) return
    const { diag } = splitAutoDiagnostics(it.output)
    if (!diag?.earlier) return
    const files = parseAutoDiag(diag.text)
    const checkPath = ONE_FILE.has(it.name) ? filePath(it) : undefined
    // files changed after the one being looked at (newest first): the check card's own file when it succeeded
    const ok = !it.isError && it.status === 'done'
    const laterFiles = new Set<string>(checkPath && ok ? [norm(checkPath, cwd)] : [])
    // BL-261: the check is itself a MoveFile / RenameSymbol: every file it touched counts as changed later
    if (!checkPath && ok) for (const t of opsPaths(it)) laterFiles.add(norm(t, cwd))
    let need = diag.earlier
    for (let j = i - 1; j >= 0 && need > 0; j--) {
      const e = items[j]!
      if (e.kind === 'hook') continue
      if (e.kind !== 'tool') break
      if (!STEP_EDIT_TOOLS.has(e.name) || e.status !== 'done' || e.isError) continue
      if (splitAutoDiagnostics(e.output).diag) break
      need--
      const p = ONE_FILE.has(e.name) ? filePath(e) : undefined
      if (!p) {
        // BL-261: a MoveFile / RenameSymbol card marks the files of its tree itself
        const touched = opsPaths(e).map((t) => norm(t, cwd))
        out.set(e.id, { checkId: it.id, ...(checkPath ? { checkPath } : {}), diag, parsed: !!files, later: false, ...(files ? { all: files } : {}), laterPaths: [...laterFiles], touched })
        for (const t of touched) laterFiles.add(t)
        continue
      }
      const key = norm(p, cwd)
      const file = files?.find((f) => sameFile(f.path, p, cwd))
      out.set(e.id, { checkId: it.id, ...(checkPath ? { checkPath } : {}), diag, ...(file ? { file } : {}), parsed: !!files, later: laterFiles.has(key) })
      laterFiles.add(key)
    }
  })
  return out
}

/** the other way round: on the check card, which earlier edit card changed a listed file (latest edit of it wins) */
export function editsByFile(links: ReadonlyMap<string, StepDiagLink>, checkId: string): Map<string, string> {
  const out = new Map<string, string>()
  // links were added newest first per check, so the first one seen for a file is its latest edit
  for (const [id, l] of links) {
    if (l.checkId !== checkId) continue
    if (l.file && !out.has(l.file.path)) out.set(l.file.path, id)
    // BL-261: a MoveFile / RenameSymbol: the listed files of its tree no later edit changed again
    if (l.all) for (const f of l.all) if (!out.has(f.path) && l.touched?.some((t) => sameFile(f.path, t)) && !l.laterPaths?.some((t) => sameFile(f.path, t))) out.set(f.path, id)
  }
  return out
}
