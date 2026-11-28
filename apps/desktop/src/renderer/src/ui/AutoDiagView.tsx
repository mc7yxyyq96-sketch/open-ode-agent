// BL-259: the language-server problems under an edit card (and the MoveFile / RenameSymbol card) as a list: the
// strip folds to its header (with per-file chips), each file folds on its own, and a problem row opens the code peek
// at its line (stepping through that file's problems). The text core wrote for the model is one click away.
import { ChevronRight, CircleAlert, CornerLeftUp, ShieldAlert, TriangleAlert } from 'lucide-react'
import { useContext, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { t as tr, tn } from '../i18n'
import { fileCounts, parseAutoDiag, problemLines, squiggle, startsOpen, type DiagFile, type DiagProblem } from '../lib/auto-diag'
import type { AutoDiagnosticsPart } from '../lib/code-tools'
import { localizeDiagHead } from '../lib/core-text'
import { CopyButton } from './Code'
import { LinkedOutput, PeekCtx } from './FilePeek'

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const dir = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '')
const sevLabel = (s: DiagProblem['sev']) => tr(s === 'error' ? 'Error' : 'Warning')

/** error / warning counts with icons (BL-261: also on the MoveFile / RenameSymbol tree's files) */
export function Counts({ errors, warnings }: { errors: number; warnings: number }) {
  return (
    <span className="ad-counts">
      {errors > 0 && (
        <span className="ad-count err" title={tn(errors, '{n} error', '{n} errors')}>
          <CircleAlert size={10} aria-hidden /> {errors}
        </span>
      )}
      {warnings > 0 && (
        <span className="ad-count warn" title={tn(warnings, '{n} warning', '{n} warnings')}>
          <TriangleAlert size={10} aria-hidden /> {warnings}
        </span>
      )}
    </span>
  )
}

export interface AutoDiagStripProps {
  diag: AutoDiagnosticsPart
  cwd?: string
  className?: string
  clip?: (s: string) => string
  /** BL-260: show only these files (an earlier edit card of a batched step: its own file), under `head` */
  only?: DiagFile[]
  head?: ReactNode
  /** BL-260: extra buttons in the header (e.g. "See all problems") */
  extra?: ReactNode
  /** BL-260: on the step's check card, file → the earlier edit card that changed it ("Go to edit") */
  editLinks?: ReadonlyMap<string, string>
  onEditLink?: (toolId: string) => void
  testId?: string
}

export function AutoDiagStrip({ diag, cwd, className = '', clip = (s: string) => s, only, head, extra, editLinks, onEditLink, testId = 'auto-diag' }: AutoDiagStripProps) {
  const parsed = useMemo(() => parseAutoDiag(diag.text), [diag.text])
  const files = only ?? parsed
  const [folded, setFolded] = useState(false)
  const [asText, setAsText] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => (files ? startsOpen(files) : new Set()))
  const peek = useContext(PeekCtx)
  const list = useRef<HTMLDivElement>(null)
  const warnOnly = !(diag.count || !diag.warnings)
  const structured = !!files && !asText
  const jump = (f: DiagFile, p?: DiagProblem) => {
    if (!peek) return
    const first = p ?? f.problems[0]
    peek.open({ path: f.path, ...(first ? { line: first.line, col: first.col } : {}), marks: problemLines(f), markLabel: tr('problem') })
  }
  const toggleFile = (path: string) =>
    setOpen((s) => {
      const n = new Set(s)
      if (n.has(path)) n.delete(path)
      else n.add(path)
      return n
    })
  // ↑/↓ (and Home/End) move between the visible rows of the list; → / ← open / fold a file row
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-ad-row]') ?? [])]
    const i = rows.indexOf(document.activeElement as HTMLElement)
    if (i < 0) return
    const go = (k: number) => (e.preventDefault(), rows[Math.max(0, Math.min(rows.length - 1, k))]?.focus())
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(rows.length - 1)
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && rows[i]!.dataset.adFile) {
      const p = rows[i]!.dataset.adFile!
      if (open.has(p) !== (e.key === 'ArrowRight')) (e.preventDefault(), toggleFile(p))
    }
  }
  return (
    <div className={`auto-diag ${warnOnly ? 'warn-only' : ''} ${folded ? 'folded' : ''} ${className}`} role="note" aria-label={only ? tr('Problems in this file after the step was checked') : tr('Problems after this edit')} data-testid={testId}>
      <div className="auto-diag-head">
        <button type="button" className="ad-toggle" aria-expanded={!folded} data-testid="ad-toggle" onClick={() => setFolded(!folded)} title={folded ? tr('Show the problems') : tr('Hide the problems')}>
          <ChevronRight size={12} className="ad-chev" aria-hidden />
          <ShieldAlert size={13} aria-hidden />
          <span className="ad-head-text">{head ?? localizeDiagHead(diag.head)}</span>
        </button>
        {folded && files && (
          <span className="ad-chips">
            {files.map((f) => (
              <button key={f.path} type="button" className="ad-chip mono" title={tr('Open {file} at the first problem', { file: f.path })} onClick={() => jump(f)} disabled={!peek}>
                {base(f.path)} <Counts {...fileCounts(f)} />
              </button>
            ))}
          </span>
        )}
        {!folded && (
          <span className="ad-tools">
            {extra}
            {files && !only && (
              <button type="button" className="sym-btn" aria-pressed={asText} data-testid="ad-as-text" onClick={() => setAsText(!asText)}>
                {asText ? tr('Show as list') : tr('Show as text')}
              </button>
            )}
            <CopyButton text={`[${diag.head}]\n${diag.text}`} />
          </span>
        )}
      </div>
      {!folded &&
        (structured ? (
          <div className="ad-list" ref={list} onKeyDown={onKey} role="tree" aria-label={tr('Problems')}>
            {files!.map((f) => {
              const isOpen = open.has(f.path)
              const c = fileCounts(f)
              const editId = onEditLink ? editLinks?.get(f.path) : undefined
              return (
                <div key={f.path} className="ad-file" role="treeitem" aria-expanded={isOpen}>
                  <div className="ad-file-line">
                    <button type="button" className="ad-file-row" data-ad-row data-ad-file={f.path} data-testid="ad-file-toggle" onClick={() => toggleFile(f.path)}>
                      <ChevronRight size={12} className="ad-chev" aria-hidden />
                      <span className="mono ad-path">
                        <span className="faint">{dir(f.path)}</span>
                        {base(f.path)}
                      </span>
                      <Counts {...c} />
                    </button>
                    {editId && (
                      <button type="button" className="ad-edit-link" data-testid="ad-edit-link" onClick={() => onEditLink!(editId)} title={tr('Go to the earlier edit of {file} in this step', { file: f.path })}>
                        <CornerLeftUp size={11} aria-hidden /> {tr('Go to edit')}
                      </button>
                    )}
                  </div>
                  {isOpen && (
                    <div role="group">
                      {f.problems.map((p, k) => {
                        const sq = p.src !== undefined ? squiggle(p.src, p.col) : undefined
                        return (
                          <button
                            key={k}
                            type="button"
                            className={`ad-problem sev-${p.sev}`}
                            role="treeitem"
                            data-ad-row
                            data-testid="ad-problem"
                            disabled={!peek}
                            onClick={() => jump(f, p)}
                            title={peek ? tr('Open {file} at line {line}', { file: f.path, line: p.line }) : undefined}
                            aria-label={`${sevLabel(p.sev)} ${p.line}:${p.col} ${p.message}`}
                          >
                            <span className="ad-sev" aria-hidden>
                              {p.sev === 'error' ? <CircleAlert size={12} /> : <TriangleAlert size={12} />}
                            </span>
                            <span className="ad-msg">{p.message}</span>
                            {p.code && <span className="ad-code mono">{p.code}</span>}
                            <span className="ad-pos mono">
                              {p.line}:{p.col}
                            </span>
                            {sq && (
                              <span className="ad-src mono">
                                <span className="ad-src-n">{p.line}</span>
                                <span className="ad-src-tx">
                                  {sq.before}
                                  <span className="ad-squiggle">{sq.mark}</span>
                                  {sq.after}
                                </span>
                              </span>
                            )}
                          </button>
                        )
                      })}
                      {(f.moreErrors > 0 || f.moreWarnings > 0) && (
                        <div className="ad-more">
                          {[f.moreErrors ? tn(f.moreErrors, '{n} more error not listed', '{n} more errors not listed') : '', f.moreWarnings ? tn(f.moreWarnings, '{n} more warning not listed', '{n} more warnings not listed') : '']
                            .filter(Boolean)
                            .join(' · ')}{' '}
                          <span className="faint">{tr('(run Diagnostics for all of them)')}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          diag.text && <LinkedOutput className="out auto-diag-body" text={clip(diag.text)} tool="Diagnostics" {...(cwd ? { cwd } : {})} />
        ))}
    </div>
  )
}
