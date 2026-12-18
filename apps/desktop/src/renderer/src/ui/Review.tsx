import {
  buildFileTree,
  flattenTree,
  foldContext,
  formatRef,
  parseUnifiedDiff,
  reviewMessage,
  selectionRef,
  treeFiles,
  type AgentClient,
  type DiffLine,
  type ReviewComment,
} from '@ode/client'
import type { ReviewDiffResponse, ReviewFile, ReviewListResponse, ReviewScope } from '@ode/server'
import { ChevronDown, ChevronLeft, ChevronRight, Columns2, FileCode2, FileDiff, Folder, FolderOpen, Loader2, MessageSquarePlus, MessageSquareText, RotateCw, Rows3, Send, Trash2, X } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { relTime } from '../lib/dates'
import { splitPath } from '../lib/git'
import { nextSelection, quoteOf, rowsIn } from '../lib/review'
import { Diff, type DiffMode } from './Diff'
import { PeekCtx } from './FilePeek'
import { diffPeekLine, reviewPeekNote } from '../lib/peek-tools'
import { t, tn } from '../i18n'
import { tj } from '../i18n/react'
import { serverError } from '../lib/core-text'

/** A review comment waiting to be sent, with the source-line span it covers in that file's full diff. */
export type DraftComment = ReviewComment & { scope: ReviewScope; index?: number; span: [number, number] }

const SCOPES: (readonly [ReviewScope, string])[] = [
  ['turn', 'This turn'],
  ['session', 'This session'],
  ['tree', 'Working tree'],
]
const KIND: Record<ReviewFile['kind'], string> = { added: 'A', modified: 'M', deleted: 'D' }
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
const SEND_KEY = isMac ? '⌘↵' : 'Ctrl+Enter'

/**
 * review dialog: what the agent changed (this turn / this session / the working tree vs HEAD) as a
 * file tree and folded full-file diffs. Click line numbers (shift-click to extend) to comment; "Send to
 * agent" posts every comment with file:line refs (steering the turn if one is running).
 */
export function ReviewDialog({
  client,
  sessionId,
  busy,
  initial,
  mode,
  setMode,
  comments,
  setComments,
  onSend,
  onClose,
}: {
  client: AgentClient
  sessionId: string
  busy: boolean
  initial: { scope: ReviewScope; index?: number; path?: string }
  mode: DiffMode
  setMode(m: DiffMode): void
  comments: DraftComment[]
  setComments(f: (c: DraftComment[]) => DraftComment[]): void
  onSend(text: string): void
  onClose(): void
}) {
  const [scope, setScope] = useState<ReviewScope>(initial.scope)
  const [index, setIndex] = useState<number | undefined>(initial.index)
  const [path, setPath] = useState<string | undefined>(initial.path)
  const [diff, setDiff] = useState<{ key: string; res?: ReviewDiffResponse; lines: DiffLine[]; err?: string } | null>(null)
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null)
  const [text, setText] = useState('')
  const [tick, setTick] = useState(0)
  const note = useRef<HTMLTextAreaElement>(null)

  // A scope change invalidates the previous list immediately. Its selected
  // file may not even exist in the new review (e.g. tree → session).
  const target = useMemo(() => ({ client, sessionId, scope, index, tick }), [client, sessionId, scope, index, tick])
  const [result, setResult] = useState<{ target: typeof target; list?: ReviewListResponse; error?: string }>()
  const loading = result?.target !== target
  const list = loading ? undefined : result?.list
  const listErr = loading ? undefined : result?.error
  useEffect(() => {
    let live = true
    client
      .review(sessionId, scope, scope === 'turn' ? index : undefined)
      .then((l) => {
        if (!live) return
        setResult({ target, list: l })
        const files = treeFiles(buildFileTree(l.files))
        setPath((p) => (p && files.some((f) => f.path === p) ? p : files[0]?.path))
      })
      .catch((e: Error) => live && (setResult({ target, error: serverError(e.message) }), setPath(undefined)))
    return () => {
      live = false
    }
  }, [client, sessionId, scope, index, target])

  const shownIndex = scope === 'turn' ? (list?.index ?? index) : undefined
  const key = JSON.stringify([sessionId, scope, shownIndex, path, tick])
  // the selected file's full-context diff
  useEffect(() => {
    setExpanded(new Set())
    setSel(null)
    if (!path || !list || !list.files.some((f) => f.path === path)) return setDiff(null)
    let live = true
    client
      .reviewDiff(sessionId, scope, path, shownIndex)
      .then((res) => live && setDiff({ key, res, lines: res.binary ? [] : parseUnifiedDiff(res.diff) }))
      .catch((e: Error) => live && setDiff({ key, lines: [], err: e.message }))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, list])

  const tree = useMemo(() => buildFileTree(list?.files ?? []), [list])
  const rows = useMemo(() => flattenTree(tree, collapsed), [tree, collapsed])
  const order = useMemo(() => treeFiles(tree), [tree])
  const file = list?.files.find((f) => f.path === path)
  const lines = diff?.key === key && list ? diff.lines : []
  const shown = useMemo(() => foldContext(lines, { expanded }), [lines, expanded])
  const selected = useMemo(() => (sel ? rowsIn(shown, sel.a, sel.b) : undefined), [shown, sel])
  const mine = useCallback((c: DraftComment) => c.path === path && c.scope === scope && (scope !== 'turn' || c.index === shownIndex), [path, scope, shownIndex])
  const commented = useMemo(() => {
    const out = new Set<number>()
    for (const c of comments) if (mine(c)) for (const i of rowsIn(shown, c.span[0], c.span[1])) out.add(i)
    return out
  }, [comments, mine, shown])
  const ref = sel && path ? selectionRef(quoteOf(lines, sel.a, sel.b)) : undefined

  const pick = useCallback(
    (i: number, e: React.MouseEvent) => {
      const src = shown[i]?.src
      if (src === undefined) return
      setSel((cur) => nextSelection(cur, src, e.shiftKey))
      requestAnimationFrame(() => note.current?.focus())
    },
    [shown],
  )
  // Alt-click a line number (or "Peek file") closes the dialog and opens the file in the code peek;
  // comments stay with the session and the peek head offers "Back to review"
  const peekCtx = useContext(PeekCtx)
  const canPeek = !!peekCtx && !!path && !!file && file.kind !== 'deleted' && !file.binary
  const peekAt = useCallback(
    (line?: number) => {
      if (!peekCtx || !path) return
      const marks = lines.flatMap((l) => (l.sign === '+' && l.n ? [Number(l.n)] : []))
      const note = reviewPeekNote(scope, shownIndex, list?.turns[0]?.index)
      const at = line ?? marks[0]
      onClose()
      peekCtx.open({ path, ...(at ? { line: at } : {}), ...(marks.length ? { marks, markLabel: t('changed line') } : {}), ...(note ? { note } : {}), from: { kind: 'review', scope, index: shownIndex, path } })
    },
    [peekCtx, path, lines, scope, shownIndex, list, onClose],
  )
  const interact = useMemo(
    () => ({
      onExpand: (id: number) => setExpanded((s) => new Set(s).add(id)),
      onPick: pick,
      ...(canPeek ? { onPeek: (i: number) => peekAt(diffPeekLine(shown, i)) } : {}),
      selected,
      commented,
    }),
    [pick, selected, commented, canPeek, peekAt, shown],
  )

  const addComment = () => {
    if (!sel || !path || !ref || !text.trim()) return
    const c: DraftComment = { id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, path, ref, quote: quoteOf(lines, sel.a, sel.b), text: text.trim(), scope, index: shownIndex, span: [Math.min(sel.a, sel.b), Math.max(sel.a, sel.b)] }
    setComments((cs) => [...cs, c])
    setText('')
    setSel(null)
  }
  const send = () => {
    if (!comments.length) return
    const scopes = new Set(comments.map((c) => c.scope))
    onSend(reviewMessage(comments, scopes.size === 1 ? [...scopes][0] : undefined))
  }
  const step = (d: 1 | -1) => {
    if (!order.length) return
    const i = order.findIndex((f) => f.path === path)
    setPath(order[(i + d + order.length) % order.length]!.path)
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement
      if (e.key === 'Escape') {
        e.preventDefault()
        if (sel) return setSel(null), setText('')
        return onClose()
      }
      if (typing) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') return e.preventDefault(), send()
      if (e.key === 'j' || (e.altKey && e.key === 'ArrowDown')) return e.preventDefault(), step(1)
      if (e.key === 'k' || (e.altKey && e.key === 'ArrowUp')) return e.preventDefault(), step(-1)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  const turns = list?.turns ?? []
  const empty = list && !list.files.length
  const { name, dir } = splitPath(path ?? '')

  return (
    <div className="overlay rv-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="review-dialog pop-in" role="dialog" aria-modal="true" aria-label={t('Review changes')}>
        <header className="rv-head">
          <div className="rv-title">
            <FileDiff size={16} />
            <h2>{t('Review changes')}</h2>
          </div>
          <div className="ud-seg rv-scope" role="radiogroup" aria-label={t('Review scope')}>
            {SCOPES.map(([v, l]) => (
              <button key={v} data-v={v} role="radio" aria-checked={scope === v} className={scope === v ? 'on' : ''} onClick={() => (setScope(v), v !== 'turn' && setIndex(undefined))}>
                {t(l)}
              </button>
            ))}
          </div>
          {scope === 'turn' && turns.length > 0 && (
            <label className="rv-turn" title={t('Which turn to review')}>
              <select value={shownIndex ?? ''} onChange={(e) => setIndex(Number(e.target.value))} aria-label={t('Turn')}>
                {turns.map((tu, k) => (
                  <option key={tu.index} value={tu.index}>
                    {k === 0 ? t('Latest · ') : ''}“{clip(tu.prompt || t('message'), 44)}” · {tn(tu.files, '{n} file', '{n} files')}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} aria-hidden />
            </label>
          )}
          <span className="grow" />
          {list && list.files.length > 0 && (
            <span className="rv-total stat mono">
              {tn(list.files.length, '{n} file', '{n} files')} <span className="add">+{list.adds}</span> <span className="del">−{list.dels}</span>
            </span>
          )}
          <div className="seg" role="radiogroup" aria-label={t('Diff layout')}>
            <button role="radio" aria-checked={mode === 'unified'} className={mode === 'unified' ? 'on' : ''} onClick={() => setMode('unified')} title={t('Unified')}>
              <Rows3 size={13} />
            </button>
            <button role="radio" aria-checked={mode === 'split'} className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')} title={t('Side by side')}>
              <Columns2 size={13} />
            </button>
          </div>
          <button className="icon-btn sm" onClick={() => setTick((n) => n + 1)} title={t('Reload')} aria-label={t('Reload changes')} disabled={loading}>
            {loading ? <Loader2 size={14} className="spin" /> : <RotateCw size={14} />}
          </button>
          <button className="icon-btn sm" onClick={onClose} aria-label={t('Close review')}>
            <X size={15} />
          </button>
        </header>

        <div className="rv-body">
          <aside className="rv-side">
            <div className="rv-side-label">
              <span>{t('Files')}</span>
              {list?.prompt && scope === 'turn' && (
                <span className="faint rv-when" title={list.prompt}>
                  {turns.find((tu) => tu.index === shownIndex)?.at ? relTime(turns.find((tu) => tu.index === shownIndex)!.at) : ''}
                </span>
              )}
            </div>
            <div className="rv-tree" role="tree" aria-label={t('Changed files')}>
              {rows.map(({ node, depth, folder, open }) =>
                folder ? (
                  <button
                    key={`d:${node.path}`}
                    className="rv-row rv-dir"
                    role="treeitem"
                    aria-expanded={open}
                    style={{ paddingLeft: 10 + depth * 14 }}
                    onClick={() => setCollapsed((s) => (s.has(node.path) ? new Set([...s].filter((x) => x !== node.path)) : new Set(s).add(node.path)))}
                  >
                    <ChevronRight size={12} className={`rv-caret ${open ? 'open' : ''}`} />
                    {open ? <FolderOpen size={13} /> : <Folder size={13} />}
                    <span className="rv-name">{node.name}</span>
                  </button>
                ) : (
                  <button
                    key={`f:${node.path}`}
                    className={`rv-row rv-file ${node.path === path ? 'on' : ''}`}
                    data-path={node.path}
                    role="treeitem"
                    aria-selected={node.path === path}
                    style={{ paddingLeft: 24 + depth * 14 }}
                    onClick={() => setPath(node.path)}
                    title={node.path}
                  >
                    <span className={`git-kind ${node.file!.kind}`}>{KIND[node.file!.kind]}</span>
                    <span className={`rv-name ${node.file!.kind === 'deleted' ? 'gone' : ''}`}>{node.name}</span>
                    {comments.some((c) => c.path === node.path) && <MessageSquareText size={11} className="rv-has-note" aria-label={t('has comments')} />}
                    <span className="stat mono rv-count">
                      {node.file!.binary ? (
                        <span className="faint">{t('bin')}</span>
                      ) : (
                        <>
                          {!!node.file!.adds && <span className="add">+{node.file!.adds}</span>} {!!node.file!.dels && <span className="del">−{node.file!.dels}</span>}
                        </>
                      )}
                    </span>
                  </button>
                ),
              )}
              {empty && <div className="rv-none faint">{t('No changed files')}</div>}
            </div>
            {comments.length > 0 && (
              <div className="rv-notes">
                <div className="rv-side-label">
                  <span>{t('Comments')}</span>
                  <span className="rv-badge">{comments.length}</span>
                </div>
                <ol>
                  {comments.map((c) => (
                    <li key={c.id} className="rv-note">
                      <button className="rv-note-main" onClick={() => (setScope(c.scope), setIndex(c.index), setPath(c.path))} title={t('Show in diff')}>
                        <span className="mono rv-note-ref">{formatRef(c.path, c.ref)}</span>
                        <span className="rv-note-text">{c.text}</span>
                      </button>
                      <button className="icon-btn xs" onClick={() => setComments((cs) => cs.filter((x) => x.id !== c.id))} aria-label={t('Delete comment')} title={t('Delete comment')}>
                        <Trash2 size={12} />
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </aside>

          <section className="rv-main">
            {path && file ? (
              <div className="rv-file-head">
                <span className={`git-kind ${file.kind}`}>{KIND[file.kind]}</span>
                <span className="rv-path mono" title={path}>
                  {dir && <span className="faint">{dir}/</span>}
                  {name}
                </span>
                {(file.adds || file.dels) && (
                  <span className="stat mono">
                    <span className="add">+{file.adds ?? 0}</span> <span className="del">−{file.dels ?? 0}</span>
                  </span>
                )}
                <span className="grow" />
                <span className="faint rv-hint">
                  <MessageSquarePlus size={12} /> {t('Click line numbers to comment')}{canPeek ? ` · ${t('{alt}-click to peek', { alt: isMac ? '⌥' : 'Alt' })}` : ''}
                </span>
                {canPeek && (
                  <button className="icon-btn sm rv-peek" onClick={() => peekAt(sel ? diffPeekLine(lines, Math.min(sel.a, sel.b)) : undefined)} title={t('Open the file read-only in the code peek')} aria-label={t('Peek file')}>
                    <FileCode2 size={14} />
                  </button>
                )}
                <button className="icon-btn sm" onClick={() => step(-1)} title={t('Previous file (k)')} aria-label={t('Previous file')} disabled={order.length < 2}>
                  <ChevronLeft size={14} />
                </button>
                <span className="faint mono rv-pos">
                  {order.findIndex((f) => f.path === path) + 1}/{order.length}
                </span>
                <button className="icon-btn sm" onClick={() => step(1)} title={t('Next file (j)')} aria-label={t('Next file')} disabled={order.length < 2}>
                  <ChevronRight size={14} />
                </button>
              </div>
            ) : null}
            <div className="rv-diff">
              {loading ? (
                <div className="rv-loading faint" role="status"><Loader2 size={15} className="spin" /> {t('Loading…')}</div>
              ) : listErr ? (
                <Empty title={t("Couldn't load changes")} sub={listErr} />
              ) : empty ? (
                list?.notRepo ? (
                  <Empty title={t('Not a git repository')} sub={t('Working-tree review compares against git HEAD. Try This turn or This session.')} />
                ) : (
                  <Empty
                    title={scope === 'tree' ? t('Working tree is clean') : scope === 'turn' ? t('No file changes in this turn') : t('The agent hasn’t changed any files yet')}
                    sub={scope === 'tree' ? t('Nothing differs from HEAD.') : t('Edits the agent makes show up here, ready to review and comment on.')}
                  />
                )
              ) : !diff || diff.key !== key ? (
                <div className="rv-loading faint">
                  <Loader2 size={15} className="spin" /> {t('Loading diff…')}
                </div>
              ) : diff.err ? (
                <Empty title={t("Couldn't load this file")} sub={diff.err} />
              ) : diff.res?.binary ? (
                <Empty title={t('Binary file')} sub={t('No text diff to show.')} />
              ) : diff.res?.tooLarge ? (
                <Empty title={t('File too large')} sub={t('The checkpoint skipped this file (over 5 MB).')} />
              ) : !lines.length ? (
                <Empty title={t('No textual changes')} sub={t('Only metadata (such as the file mode) changed.')} />
              ) : (
                <Diff key={key} lines={shown} file={path} mode={mode} max={1_000_000} interact={interact} className="rv-fill" navKeys="global" />
              )}
            </div>
            {sel && ref && path && (
              <div className="rv-composer">
                <div className="rv-composer-head">
                  <MessageSquarePlus size={13} />
                  <span>
                    {tj('Comment on {ref}', { ref: <span className="mono rv-ref">{formatRef(path, ref)}</span> })}
                  </span>
                  <span className="grow" />
                  <span className="faint">{t('Shift-click a line number to extend')}</span>
                </div>
                <textarea
                  ref={note}
                  className="field rv-note-input"
                  rows={2}
                  placeholder={t('What should the agent change here?')}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') e.preventDefault(), addComment()
                  }}
                />
                <div className="rv-composer-actions">
                  <button className="btn ghost sm" onClick={() => (setSel(null), setText(''))}>
                    {t('Cancel')}
                  </button>
                  <button className="btn primary sm rv-add" disabled={!text.trim()} onClick={addComment}>
                    {t('Add comment')} <span className="kbd">{SEND_KEY}</span>
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        <footer className="rv-foot">
          <span className="faint rv-keys">
            <span className="kbd">j</span>
            <span className="kbd">k</span> {t('files')} · <span className="kbd">n</span> <span className="kbd">p</span> {t('changes')} · <span className="kbd">Esc</span> {t('close')}
          </span>
          <span className="grow" />
          {comments.length > 0 && (
            <button className="btn ghost sm" onClick={() => setComments(() => [])}>
              {t('Discard comments')}
            </button>
          )}
          <button className="btn primary rv-send" disabled={!comments.length} onClick={send} title={busy ? t('Steers the running turn') : t('Starts a new turn')}>
            <Send size={13} />
            {busy ? t('Steer agent') : t('Send to agent')}
            {comments.length > 0 && <span className="rv-send-n">{comments.length}</span>}
            <span className="kbd">{SEND_KEY}</span>
          </button>
        </footer>
      </div>
    </div>
  )
}

function Empty({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="rv-empty">
      <FileDiff size={22} />
      <div className="rv-empty-title">{title}</div>
      <div className="faint">{sub}</div>
    </div>
  )
}
