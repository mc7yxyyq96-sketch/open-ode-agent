// BL-258: an open MoveFile / RenameSymbol row (and its approval card) — the files it touches as a folder tree, each
// marked moved / edited / new / replaced / deleted with its diff one click away. The plain text (what the model read)
// is one click away too. BL-261: the language-server check's problems sit on the tree's files (counts, marked diff rows,
// peek at the first problem), folders sum them when folded, and the tree can be cut to just the files with problems; an
// earlier MoveFile / RenameSymbol of a batched step takes them from the step's check.
import { ChevronRight, CornerRightDown, Filter, Folder, FolderOpen, ScanSearch, ShieldAlert, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useContext, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { t as tr, tn } from '../i18n'
import { splitAutoDiagnostics } from '../lib/code-tools'
import { diffRowProblems, parseAutoDiag, problemLines, problemsByLine, sameFile, type DiagFile } from '../lib/auto-diag'
import { diffsStartOpen, entryMarks, entryProblems, entryStat, fileOpsTree, folderProblems, onlyProblemFiles, opCounts, sumCounts, treeFiles, type FileOp, type FileOpEntry, type FileOpsView, type FolderNode, type TreeNode } from '../lib/file-ops-view'
import type { StepDiagLink } from '../lib/step-diag'
import type { DiffInteract } from './Diff'
import { CopyButton } from './Code'
import { Diff } from './Diff'
import { LinkedOutput, PeekCtx } from './FilePeek'
import { AutoDiagStrip, Counts } from './AutoDiagView'

const OP_LETTER: Record<FileOp, string> = { moved: 'M', edited: 'E', created: 'A', replaced: 'R', deleted: 'D' }
const opLabel = (op: FileOp) => tr(op === 'moved' ? 'Moved' : op === 'edited' ? 'Edited' : op === 'created' ? 'New file' : op === 'replaced' ? 'Replaced' : 'Deleted')

export function OpBadge({ op }: { op: FileOp }) {
  return (
    <span className={`fo-op op-${op}`} title={opLabel(op)} aria-label={opLabel(op)}>
      {OP_LETTER[op]}
    </span>
  )
}

/** core's English notes (written for the model) → the UI language where we know them */
export function fileOpsNote(n: string): string {
  if (/^Check what imported /.test(n)) return tr('Check what imported it (search for the old path) and fix those imports.')
  return n
}

const toggle = (s: ReadonlySet<string>, k: string) => {
  const n = new Set(s)
  if (n.has(k)) n.delete(k)
  else n.add(k)
  return n
}

interface Row {
  key: string
  depth: number
  node: TreeNode
  parent?: string
}

function visibleRows(nodes: TreeNode[], folded: ReadonlySet<string>, depth = 0, parent?: string): Row[] {
  return nodes.flatMap((n) => {
    const key = n.kind === 'dir' ? `d:${n.path}` : `f:${n.entry.path}`
    const row: Row = { key, depth, node: n, ...(parent ? { parent } : {}) }
    return n.kind === 'dir' && !folded.has(n.path) ? [row, ...visibleRows(n.children, folded, depth + 1, key)] : [row]
  })
}

export interface FileOpsCardProps {
  v: FileOpsView
  raw: string
  cwd?: string
  awaiting?: boolean
  inCard?: boolean
  /** BL-261: an earlier MoveFile / RenameSymbol of a batched step — the step's check (on its last edit) */
  step?: StepDiagLink
  /** BL-261: scroll to another tool card (the step's check, or an earlier edit) */
  onJump?: (toolId: string, part?: 'diag' | 'card') => void
  /** BL-261: this card carries the step's check: file → the earlier edit card that changed it */
  editLinks?: ReadonlyMap<string, string>
}

const countsText = (c: { errors: number; warnings: number }) => [c.errors ? tn(c.errors, '{n} error', '{n} errors') : '', c.warnings ? tn(c.warnings, '{n} warning', '{n} warnings') : ''].filter(Boolean).join(', ')
const fileName = (p?: string) => (p ? p.slice(p.replace(/\\/g, '/').lastIndexOf('/') + 1) : '')

export function FileOpsCard({ v, raw, cwd, awaiting, inCard, step, onJump, editLinks }: FileOpsCardProps) {
  const [asText, setAsText] = useState(false)
  const [onlyProbs, setOnlyProbs] = useState(false)
  const { diag } = splitAutoDiagnostics(raw)
  // BL-261: own check → its files; an earlier op of the step → the step's check, minus files a later edit changed again
  const probs = useMemo(() => {
    if (diag) return entryProblems(v, parseAutoDiag(diag.text), cwd)
    if (step?.all) return entryProblems(v, step.all, cwd, (p) => !!step.laterPaths?.some((l) => sameFile(l, p, cwd) || sameFile(p, l, cwd)))
    return new Map<string, DiagFile>()
  }, [v, diag?.text, step, cwd])
  const filtering = onlyProbs && probs.size > 0
  const shownV = useMemo(() => (filtering ? onlyProblemFiles(v, probs) : v), [v, probs, filtering])
  const tree = useMemo(() => fileOpsTree(shownV), [shownV])
  const files = useMemo(() => treeFiles(tree), [tree])
  const allFiles = v.files.filter((f) => f.op !== 'deleted').length
  const withDiff = files.filter((f) => f.diff.length > 0).map((f) => f.path)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(diffsStartOpen(v) ? v.files.filter((f) => f.diff.length > 0).map((f) => f.path) : []))
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const allOpen = withDiff.length > 0 && withDiff.every((p) => open.has(p))
  const canFilter = probs.size > 0 && probs.size < allFiles
  return (
    <div className={`fo-card${inCard ? ' in-card' : ''}`} data-testid="fileops-card">
      <div className="sym-head fo-head">
        <span className="sym-meta fo-meta">
          <OpsMeta v={v} probs={probs} />
        </span>
        <span className="grow" />
        {!asText && canFilter && (
          <button
            type="button"
            className="sym-btn fo-only"
            aria-pressed={filtering}
            data-testid="fileops-only-problems"
            title={filtering ? tr('Show every file this touched') : tr('Show only the files the language server found problems in')}
            onClick={() => setOnlyProbs(!onlyProbs)}
          >
            <Filter size={11} aria-hidden /> {filtering ? tr('All files') : tr('Only files with problems')}
          </button>
        )}
        {!asText && withDiff.length > 0 && (
          <button type="button" className="sym-btn" data-testid="fileops-diffs-all" onClick={() => setOpen(allOpen ? new Set() : new Set(withDiff))}>
            {allOpen ? tr('Collapse all') : tr('Expand all')}
          </button>
        )}
        <button type="button" className="sym-btn" aria-pressed={asText} data-testid="fileops-as-text" onClick={() => setAsText(!asText)}>
          {asText ? tr('Show as tree') : tr('Show as text')}
        </button>
        <CopyButton text={raw} />
      </div>
      {asText ? (
        <LinkedOutput className="out sym-text" text={raw} tool={v.tool} {...(cwd ? { cwd } : {})} />
      ) : (
        <>
          {tree.length > 0 && (
            <FileTree
              v={shownV}
              nodes={tree}
              open={open}
              folded={folded}
              awaiting={!!awaiting}
              probs={probs}
              onDiff={(p) => setOpen((s) => toggle(s, p))}
              onFold={(p) => setFolded((s) => toggle(s, p))}
            />
          )}
          {filtering && <div className="sym-note fo-note" data-testid="fileops-filter-note">{tn(allFiles - probs.size, '{n} file without problems hidden', '{n} files without problems hidden')}</div>}
          {!filtering && <Notes v={v} />}
        </>
      )}
      {!asText && !diag && step && <StepNote step={step} probs={probs} v={v} cwd={cwd} onJump={onJump} />}
      {!asText && diag && <AutoDiagStrip diag={diag} className="fo-diag" {...(cwd ? { cwd } : {})} {...(editLinks?.size && onJump ? { editLinks, onEditLink: (id: string) => onJump(id) } : {})} />}
    </div>
  )
}

/** BL-261: an earlier MoveFile / RenameSymbol of a batched step — what the step's check found in its files */
function StepNote({ step, probs, v, cwd, onJump }: { step: StepDiagLink; probs: ReadonlyMap<string, DiagFile>; v: FileOpsView; cwd?: string; onJump?: FileOpsCardProps['onJump'] }) {
  const last = fileName(step.checkPath)
  const later = v.files.some((f) => f.op !== 'deleted' && step.laterPaths?.some((l) => sameFile(l, f.path, cwd) || sameFile(f.path, l, cwd)))
  const c = sumCounts(probs.values())
  const text = !step.parsed
    ? last ? tr("Checked together with the step's last edit ({file}).", { file: last }) : tr("Checked together with the step's last edit.")
    : probs.size
      ? last ? tr("Checked after the step's last edit ({file}): {counts} in these files", { file: last, counts: countsText(c) }) : tr("Checked after the step's last edit: {counts} in these files", { counts: countsText(c) })
      : last ? tr("Checked after the step's last edit ({file}): no new problems in these files.", { file: last }) : tr("Checked after the step's last edit: no new problems in these files.")
  const clean = step.parsed && !probs.size
  return (
    <div className={`step-diag-line fo-step${clean ? ' clean' : ''}${probs.size ? ' has' : ''}`} role="note" data-testid="fileops-step-diag">
      {clean ? <ShieldCheck size={13} aria-hidden /> : <ShieldAlert size={13} aria-hidden />}
      <span className="grow">
        {text}
        {later && <span className="fo-step-later"> {tr('Files changed again later in this step show their problems on that edit.')}</span>}
      </span>
      {onJump && (
        <button type="button" className="sym-btn" data-testid="step-diag-jump" onClick={() => onJump(step.checkId, 'diag')} title={tr("Show the step's check on its last edit")}>
          <CornerRightDown size={11} aria-hidden /> {tr('See all problems')}
        </button>
      )}
    </div>
  )
}

function OpsMeta({ v, probs }: { v: FileOpsView; probs: ReadonlyMap<string, DiagFile> }) {
  const c = opCounts(v)
  const parts: ReactNode[] = []
  if (c.moved) parts.push(<span key="m" className="fo-count op-moved"><i />{tn(c.moved, '{n} moved', '{n} moved')}</span>)
  if (c.edited) parts.push(<span key="e" className="fo-count op-edited"><i />{tn(c.edited, '{n} edited', '{n} edited')}</span>)
  if (c.created) parts.push(<span key="c" className="fo-count op-created"><i />{tn(c.created, '{n} created', '{n} created')}</span>)
  if (c.deleted) parts.push(<span key="d" className="fo-count op-deleted"><i />{tn(c.deleted, '{n} deleted', '{n} deleted')}</span>)
  if (v.edits) parts.push(<span key="x">{tn(v.edits, '{n} edit', '{n} edits')}</span>)
  if (v.imports === 'not-updated') parts.push(<span key="i" className="fo-warn" title={v.importsWhy}><TriangleAlert size={11} aria-hidden /> {tr('imports not updated')}</span>)
  else if (v.imports === 'none') parts.push(<span key="i">{tr('no imports to update')}</span>)
  if (probs.size) {
    const n = sumCounts(probs.values())
    parts.push(
      <span key="p" className="fo-probs-total" data-testid="fileops-problems-total" title={tr('{counts} in {files}', { counts: countsText(n), files: tn(probs.size, '{n} file', '{n} files') })}>
        <Counts {...n} /> {tn(probs.size, 'in {n} file', 'in {n} files')}
      </span>,
    )
  }
  if (v.server) parts.push(<span key="s" className="sym-server">{v.server}</span>)
  return <>{parts.flatMap((p, i) => (i ? [<span key={`d${i}`} className="sym-dot">·</span>, p] : [p]))}</>
}

function Notes({ v }: { v: FileOpsView }) {
  return (
    <>
      {v.movedAlong > 0 && <div className="sym-note fo-note">{tn(v.movedAlong, '{n} more file moved with the folder, unchanged', '{n} more files moved with the folder, unchanged')}</div>}
      {v.imports === 'not-updated' && (
        <div className="sym-note fo-note warn" data-testid="fileops-imports-note">
          <TriangleAlert size={12} aria-hidden /> {tr('Imports were not updated: {why}', { why: v.importsWhy ?? '' })}
        </div>
      )}
      {v.truncated ? <div className="sym-note fo-note">{tr('The middle of this result was cut ({n} characters)', { n: v.truncated })}</div> : null}
      {v.skipped && <div className="sym-note fo-note warn">{tr('Not done: {what}', { what: v.skipped })}</div>}
      {v.notes.map((n, i) => (
        <div key={i} className="sym-note fo-note">
          {fileOpsNote(n)}
        </div>
      ))}
    </>
  )
}

/** Up/Down move between rows; on a folder Left/Right fold; on a file Right opens its diff, Left closes it (or steps up) */
function treeKeys(e: KeyboardEvent<HTMLDivElement>, rows: Row[], open: ReadonlySet<string>, folded: ReadonlySet<string>, onDiff: (p: string) => void, onFold: (p: string) => void) {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-fo-key]')
  if (!el) return
  const i = rows.findIndex((r) => r.key === el.dataset.foKey)
  const r = rows[i]
  if (!r) return
  const focus = (k?: string) => k && e.currentTarget.querySelector<HTMLElement>(`[data-fo-key="${CSS.escape(k)}"] .fo-open`)?.focus()
  const n = r.node
  if (e.key === 'ArrowDown') focus(rows[i + 1]?.key)
  else if (e.key === 'ArrowUp') focus(rows[i - 1]?.key)
  else if (e.key === 'ArrowRight') {
    if (n.kind === 'dir') {
      if (folded.has(n.path)) onFold(n.path)
      else focus(rows[i + 1]?.key)
    } else if (n.entry.diff.length && !open.has(n.entry.path)) onDiff(n.entry.path)
    else return
  } else if (e.key === 'ArrowLeft') {
    if (n.kind === 'dir' && !folded.has(n.path)) onFold(n.path)
    else if (n.kind === 'file' && open.has(n.entry.path)) onDiff(n.entry.path)
    else focus(r.parent)
  } else return
  e.preventDefault()
}

function FileTree({ v, nodes, open, folded, awaiting, probs, onDiff, onFold }: { v: FileOpsView; nodes: TreeNode[]; open: ReadonlySet<string>; folded: ReadonlySet<string>; awaiting: boolean; probs: ReadonlyMap<string, DiagFile>; onDiff(p: string): void; onFold(p: string): void }) {
  const rows = useMemo(() => visibleRows(nodes, folded), [nodes, folded])
  return (
    <div
      className="fo-tree"
      role="tree"
      aria-label={v.tool === 'MoveFile' ? tr('Files this move touches') : tr('Files this rename touches')}
      onKeyDown={(e) => treeKeys(e, rows, open, folded, onDiff, onFold)}
    >
      {rows.map((r) => (r.node.kind === 'dir' ? <DirRow key={r.key} r={r} d={r.node} folded={folded.has(r.node.path)} probs={probs} onFold={onFold} /> : <FileRow key={r.key} r={r} e={r.node.entry} name={r.node.name} open={open.has(r.node.entry.path)} awaiting={awaiting} diag={probs.get(r.node.entry.path)} onDiff={onDiff} />))}
    </div>
  )
}

function DirRow({ r, d, folded, probs, onFold }: { r: Row; d: FolderNode; folded: boolean; probs: ReadonlyMap<string, DiagFile>; onFold(p: string): void }) {
  // BL-261: a folded folder sums its files' problems (open, they're on the files themselves)
  const fp = folded && probs.size ? folderProblems(d, probs) : undefined
  return (
    <div className={`fo-row dir${d.movedFrom ? ' landed' : ''}`} role="treeitem" aria-level={r.depth + 1} aria-expanded={!folded} data-fo-key={r.key} style={{ ['--d' as string]: r.depth }}>
      <button type="button" className="fo-open" aria-label={tr(folded ? 'Expand {name}' : 'Collapse {name}', { name: d.name })} onClick={() => onFold(d.path)}>
        {d.children.length ? (
          <span className={`sym-twisty${folded ? '' : ' open'}`}>
            <ChevronRight size={12} />
          </span>
        ) : (
          <span className="sym-twisty none" />
        )}
        {folded ? <Folder size={13} className="fo-ico" aria-hidden /> : <FolderOpen size={13} className="fo-ico" aria-hidden />}
        {d.movedFrom && <OpBadge op="moved" />}
        <span className="fo-name">{d.name}/</span>
        {d.movedFrom && <span className="fo-from">{tr('from {path}', { path: `${d.movedFrom}/` })}</span>}
        {fp?.files ? (
          <>
            <span className="grow" />
            <span className="fo-dir-probs" data-testid="fileops-dir-problems" title={tr('{counts} in {files}', { counts: countsText(fp), files: tn(fp.files, '{n} file', '{n} files') })}>
              <Counts {...fp} />
            </span>
          </>
        ) : null}
      </button>
    </div>
  )
}

function FileRow({ r, e, name, open, awaiting, diag, onDiff }: { r: Row; e: FileOpEntry; name: string; open: boolean; awaiting: boolean; diag?: DiagFile; onDiff(p: string): void }) {
  const ctx = useContext(PeekCtx)
  const { adds, dels } = entryStat(e)
  const hasDiff = e.diff.length > 0
  // a deleted file is gone; before approval a moved / new file isn't there yet
  const canPeek = !!ctx && e.op !== 'deleted' && (!awaiting || e.op === 'edited')
  const marks = entryMarks(e)
  const peek = () => ctx?.open({ path: awaiting && e.from ? e.from : e.path, ...(marks[0] ? { line: marks[0] } : {}), marks, markLabel: tr('changed line') })
  // BL-261: the check's problems in this file — a count that opens the file at the first one, and marks on the diff rows
  const counts = diag ? sumCounts([diag]) : undefined
  const first = diag?.problems[0]
  const peekProblem = () => diag && ctx?.open({ path: e.path, ...(first ? { line: first.line, col: first.col } : {}), marks: problemLines(diag), markLabel: tr('problem') })
  const byLine = useMemo(() => problemsByLine(diag), [diag])
  const interact = useMemo((): DiffInteract | undefined => {
    if (!byLine.size) return undefined
    return {
      problem: (l) => {
        const p = diffRowProblems(l, byLine)
        return p && { sev: p.sev, title: p.problems.map((x) => `${x.sev === 'error' ? tr('Error') : tr('Warning')}${x.code ? ` ${x.code}` : ''}: ${x.message}`).join('\n') }
      },
    }
  }, [byLine])
  const body = (
    <>
      {hasDiff ? (
        <span className={`sym-twisty${open ? ' open' : ''}`}>
          <ChevronRight size={12} />
        </span>
      ) : (
        <span className="sym-twisty none" />
      )}
      <OpBadge op={e.op} />
      <span className={`fo-name${e.op === 'deleted' ? ' gone' : ''}`}>{name}</span>
      {e.from && <span className="fo-from">{tr('from {path}', { path: e.from })}</span>}
      {e.replaces && <span className="fo-warn">{tr('replaces the file there')}</span>}
      <span className="grow" />
      {e.lines !== undefined && <span className="fo-lines">{tn(e.lines, '{n} line', '{n} lines')}</span>}
      {hasDiff && (
        <span className="fo-stat">
          {adds > 0 && <span className="add">+{adds}</span>}
          {dels > 0 && <span className="del">−{dels}</span>}
        </span>
      )}
    </>
  )
  return (
    <div className={`fo-file${open ? ' open' : ''}${counts ? (counts.errors ? ' has-err' : ' has-warn') : ''}`} data-testid="fileops-file" data-op={e.op}>
      <div className={`fo-row file op-${e.op}`} role="treeitem" aria-level={r.depth + 1} aria-expanded={hasDiff ? open : undefined} data-fo-key={r.key} style={{ ['--d' as string]: r.depth }}>
        {hasDiff ? (
          <button
            type="button"
            className="fo-open"
            data-testid="fileops-toggle"
            aria-label={tr(open ? 'Hide the changes in {file}' : 'Show the changes in {file}', { file: e.path })}
            onClick={() => onDiff(e.path)}
          >
            {body}
          </button>
        ) : (
          <span className="fo-open" tabIndex={0}>
            {body}
          </span>
        )}
        {counts && (
          <button
            type="button"
            className={`fo-probs${counts.errors ? ' err' : ' warn'}`}
            data-testid="fileops-problems"
            disabled={!ctx || awaiting}
            title={first ? tr('{counts} — open {file} at the first one (line {line})', { counts: countsText(counts), file: e.path, line: first.line }) : countsText(counts)}
            aria-label={tr('{counts} in {file}', { counts: countsText(counts), file: e.path })}
            onClick={peekProblem}
          >
            <Counts {...counts} />
          </button>
        )}
        {canPeek && (
          <button type="button" className="fo-peek" data-testid="fileops-peek" title={tr('Peek {ref}', { ref: e.path })} aria-label={tr('Peek {ref}', { ref: e.path })} onClick={peek}>
            <ScanSearch size={13} />
          </button>
        )}
      </div>
      {hasDiff && open && (
        <div className="fo-diff" style={{ ['--d' as string]: r.depth }}>
          <Diff lines={e.diff} file={e.path} mode="unified" {...(interact ? { interact } : {})} />
          {e.moreDiff > 0 && <div className="fo-more">{tn(e.moreDiff, '{n} more diff line not shown', '{n} more diff lines not shown')}</div>}
        </div>
      )}
    </div>
  )
}
