// BL-106: code peek — click a file:line in a tool card or an answer to read that file here (read-only).
// FE-a: 「编辑」 switches the panel to ui/FileEditor.tsx (diff before saving, conflict check, every save undoable).
import type { AgentClient } from '@ode/client'
import type { FilePeekResponse } from '@ode/server'
import { ArrowLeft, ArrowRight, CaseSensitive, CornerUpLeft, Info, ChevronDown, ChevronUp, CornerDownLeft, EyeOff, FileCode2, FileQuestion, FileSearch, FileX2, FolderOpen, Hash, Lock, PencilLine, Regex, RotateCw, Search, ShieldBan, SquareArrowOutUpRight, TextSearch, WholeWord, X } from 'lucide-react'
import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { checkCustom, editorLabel, EDITOR_PRESETS, type EditorState } from '../../../shared/editor'
import { t as tr } from '../i18n'
import { findCount, findInLines, goToHint, matchFrom, parseGoToLine, PEEK_POLL_MS, railMarks, statChanged, stepFind, type FindMatch, type FindOpts } from '../lib/peek-tools'
import { langFromPath } from '../lib/highlight'
import { chunkLines, fmtSize, linkOutput, markLabelFor, marksFor, parseRefText, rankFiles, refLabel, splitQuery, type FileRef, type PeekFrom, type PeekTarget } from '../lib/file-refs'
import { CopyButton, LANG_LABEL, TokLine } from './Code'
import { modKey, useTokens } from './hooks'
import { Kbd, Menu, type MenuItem } from './Menu'
import { Spinner } from './Tool'
import { splitDirBase } from '../lib/paths'
import { maskOutput } from '../lib/mask' // INV-7i
import { FileEditor } from './FileEditor' // FE-a

/** set by App: opens the peek panel; absent means refs stay plain text */
export const PeekCtx = createContext<{ open(t: PeekTarget): void; cwd?: string; /** FE-a: the open chat (edits are its restore points) */ sessionId?: string } | null>(null)

const HIGHLIGHT_MAX_LINES = 4000
const HIGHLIGHT_MAX_BYTES = 400_000

/** tool output with file:line references turned into links */
export function LinkedOutput({ text: raw, tool, file, cwd, className }: { text: string; tool?: string; file?: string; cwd?: string; className?: string }) {
  const text = useMemo(() => maskOutput(raw), [raw]) // INV-7i: a tool's output masked for display (a Read of .env too)
  const ctx = useContext(PeekCtx)
  const base = cwd ?? ctx?.cwd
  const lines = useMemo(() => (ctx ? linkOutput(text, { cwd: base, file }) : null), [text, base, file, !!ctx])
  if (!ctx || !lines || !lines.some((l) => l.some((s) => s.ref))) return <pre className={className}>{text}</pre>
  const label = markLabelFor(tool)
  return (
    <pre className={className}>
      {lines.map((l, i) => (
        <Fragment key={i}>
          {i > 0 && '\n'}
          {l.map((s, j) =>
            s.ref ? (
              <button key={j} type="button" className="ref-link" title={tr('Peek {ref}', { ref: refLabel(s.ref) })} onClick={() => ctx.open({ ...s.ref!, marks: marksFor(lines, s.ref!.path), markLabel: label })}>
                {s.text}
              </button>
            ) : (
              <Fragment key={j}>{s.text}</Fragment>
            ),
          )}
        </Fragment>
      ))}
    </pre>
  )
}

/** inline `code` in markdown: a file reference becomes a link to the peek panel */
export function RefCode({ children }: { children?: ReactNode }) {
  const ctx = useContext(PeekCtx)
  const raw = typeof children === 'string' ? children : Array.isArray(children) && children.every((c) => typeof c === 'string') ? children.join('') : undefined
  const ref = ctx && raw ? parseRefText(raw, ctx.cwd) : undefined
  if (!ctx || !ref) return <code>{children}</code>
  const go = () => ctx.open({ ...ref, markLabel: 'location' })
  return (
    <code className="ref-code" role="link" tabIndex={0} title={tr('Peek {ref}', { ref: refLabel(ref) })} onClick={go} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go())}>
      {children}
    </code>
  )
}

// titles are English keys, translated where shown (BL-107b(3d))
const REFUSAL: Record<string, { title: string; icon: ReactNode }> = {
  outside: { title: 'Outside this workspace', icon: <ShieldBan size={22} /> },
  secret: { title: 'Hidden: looks like a secrets file', icon: <Lock size={22} /> },
  denied: { title: 'Blocked by a deny rule', icon: <EyeOff size={22} /> },
  missing: { title: 'File not found', icon: <FileQuestion size={22} /> },
  'not-a-file': { title: 'Not a file', icon: <FileX2 size={22} /> },
  binary: { title: 'Binary file', icon: <FileX2 size={22} /> },
}

export function FilePeekPanel({
  client,
  cwd,
  target,
  canBack,
  canForward,
  onBack,
  onForward,
  onTarget,
  onGoTo,
  refreshKey,
  onFrom,
  onSearchAll,
}: {
  client: AgentClient
  cwd: string
  target: PeekTarget
  canBack: boolean
  canForward: boolean
  onBack(): void
  onForward(): void
  /** move within the same entry (prev/next mark, clicking a line number) */
  onTarget(t: PeekTarget): void
  onGoTo(): void
  /** bumps when a turn ends so edits by the agent show up */
  refreshKey?: unknown
  /** BL-106c: return to where the peek was opened from (Git panel, review dialog) */
  onFrom?(from: PeekFrom): void
  /** BL-106d: hand the find bar's query to the workspace Search panel */
  onSearchAll?(q: string, opts: FindOpts): void
}) {
  const [res, setRes] = useState<{ path: string; data?: FilePeekResponse; error?: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  // BL-106b: find in file, go to line, external editor, "updated" note on live refresh
  const [find, setFind] = useState<{ q: string; opts: FindOpts; cur: number; focus: number } | null>(null)
  const [goto, setGoto] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; tone?: 'err' } | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  // FE-a: editing this file (per path; leaving keeps the draft in lib/file-edit)
  const sessionId = useContext(PeekCtx)?.sessionId
  const [editing, setEditing] = useState<string | null>(null)
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(null), 3200)
    return () => clearTimeout(t)
  }, [note])
  useEffect(() => {
    let live = true
    setLoading(true)
    client.file(cwd, target.path).then(
      (data) => live && (setRes({ path: target.path, data }), setLoading(false)),
      (e) => live && (setRes({ path: target.path, error: e instanceof Error ? e.message : String(e) }), setLoading(false)),
    )
    return () => {
      live = false
    }
  }, [client, cwd, target.path, reload, refreshKey])
  const data = res?.path === target.path ? res.data : undefined
  const ok = data?.ok ? data : undefined
  const lang = langFromPath(target.path)
  const big = !!ok && (ok.lines > HIGHLIGHT_MAX_LINES || ok.size > HIGHLIGHT_MAX_BYTES)
  const text = ok?.text ?? ''
  const toks = useTokens(text, lang, !!ok && !big)
  const lines = useMemo(() => text.split('\n'), [text])
  const marks = useMemo(() => new Set(target.marks ?? []), [target.marks])
  const markList = target.marks ?? []
  const markAt = target.line ? markList.indexOf(target.line) : -1
  const from = target.line ?? 0
  const to = target.endLine ?? from

  // centre the target line (again when re-opened: nonce) once the text is there
  useEffect(() => {
    if (!ok || !target.line) {
      if (ok && body.current) body.current.scrollTop = 0
      return
    }
    const el = body.current?.querySelector<HTMLElement>(`[data-line="${target.line}"]`)
    el?.scrollIntoView({ block: 'center' })
  }, [!!ok, ok?.path, target.path, target.line, target.nonce])

  // BL-106c: edits made outside the agent (another editor, git checkout) reload the peek too — a cheap stat poll
  // while the window is visible; a file that was missing reloads once it appears
  const shownStat = data ? (data.ok ? { mtimeMs: data.mtimeMs, size: data.size } : data.code === 'missing' ? ('missing' as const) : undefined) : undefined
  const shownKey = shownStat === 'missing' ? 'missing' : shownStat ? `${shownStat.mtimeMs}:${shownStat.size}` : ''
  useEffect(() => {
    if (!shownKey || !client.fileStat) return
    let live = true
    let busy = false
    const t = setInterval(() => {
      if (busy || document.visibilityState !== 'visible') return
      busy = true
      client.fileStat(cwd, target.path).then(
        (now) => {
          busy = false
          if (live && statChanged(shownStat, now)) setReload((n) => n + 1)
        },
        () => void (busy = false),
      )
    }, PEEK_POLL_MS)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [client, cwd, target.path, shownKey])

  // a reload that changed the file (the agent edited it during the turn) says so for a moment
  const seenMtime = useRef<{ path: string; mtime: number } | null>(null)
  useEffect(() => {
    if (!ok) return
    const prev = seenMtime.current
    seenMtime.current = { path: ok.path, mtime: ok.mtimeMs }
    if (prev && prev.path === ok.path && prev.mtime !== ok.mtimeMs) setNote({ text: tr('File changed on disk — reloaded') })
  }, [ok?.path, ok?.mtimeMs])

  // find: matches over the raw lines; the CSS Highlight API paints them without touching the token spans
  const found = useMemo(() => (find && ok ? findInLines(lines, find.q, find.opts) : { matches: [] as FindMatch[] }), [find?.q, find?.opts, lines, !!ok])
  const cur = find && found.matches.length ? Math.min(find.cur, found.matches.length - 1) : -1
  useLayoutEffect(() => {
    const reg = (globalThis as any).CSS?.highlights
    const H = (globalThis as any).Highlight
    if (!reg || !H) return
    if (!find || !found.matches.length || !body.current) return void (reg.delete('peek-hit'), reg.delete('peek-current'))
    const all: Range[] = []
    let current: Range | undefined
    found.matches.forEach((m, i) => {
      const r = rangeIn(body.current!, m)
      if (!r) return
      if (i === cur) current = r
      else all.push(r)
    })
    reg.set('peek-hit', new H(...all))
    if (current) reg.set('peek-current', new H(current))
    else reg.delete('peek-current')
  }, [find, found, cur, toks])
  useEffect(() => () => void ((globalThis as any).CSS?.highlights?.delete('peek-hit'), (globalThis as any).CSS?.highlights?.delete('peek-current')), [])
  // bring the current match into view (centred only when it is off screen)
  useEffect(() => {
    const m = found.matches[cur]
    const box = body.current
    if (!m || !box) return
    const el = box.querySelector<HTMLElement>(`[data-line="${m.line}"]`)
    if (!el) return
    const top = el.offsetTop - box.scrollTop
    if (top < 24 || top > box.clientHeight - 40) el.scrollIntoView({ block: 'center' })
  }, [cur, found, find?.focus])
  const openFind = useCallback(() => {
    const sel = window.getSelection()?.toString()
    const q = sel && !sel.includes('\n') && sel.length < 200 ? sel : undefined
    setGoto(null)
    setFind((f) => {
      const next = { q: q ?? f?.q ?? '', opts: f?.opts ?? {}, cur: 0, focus: (f?.focus ?? 0) + 1 }
      return next
    })
    requestAnimationFrame(() => (findInput.current?.focus(), findInput.current?.select()))
  }, [])
  // a new query starts at the first match at/after the line the user is looking at
  const setQuery = (q: string, opts?: FindOpts) =>
    setFind((f) => {
      const o = opts ?? f?.opts ?? {}
      const ms = ok ? findInLines(lines, q, o).matches : []
      return { q, opts: o, cur: Math.max(0, matchFrom(ms, target.line ?? topLine(body.current))), focus: (f?.focus ?? 0) + 1 }
    })
  // BL-106d: a Search in files result opens with its query in the find bar, on the match at the target line
  useEffect(() => {
    const tf = target.find
    if (!ok || !tf?.q) return
    const ms = findInLines(lines, tf.q, tf.opts).matches
    const col0 = target.col ? target.col - 1 : 0
    let i = ms.findIndex((m) => m.line === target.line && m.end > col0)
    if (i < 0) i = matchFrom(ms, target.line ?? 0)
    setGoto(null)
    setFind((f) => ({ q: tf.q, opts: tf.opts, cur: Math.max(0, i), focus: (f?.focus ?? 0) + 1 }))
  }, [!!ok, ok?.path, target.path, target.line, target.nonce, target.find?.q])
  const stepMatch = (dir: 1 | -1) => setFind((f) => (f ? { ...f, cur: stepFind(cur, found.matches.length, dir), focus: f.focus + 1 } : f))
  const closeFind = () => (setFind(null), root.current?.focus())
  const goLine = (input: string) => {
    const t = parseGoToLine(input, lines.length, target.line ?? topLine(body.current))
    if (!t) return
    setGoto(null)
    onTarget({ ...target, line: t.line, col: t.col, endLine: undefined, nonce: (target.nonce ?? 0) + 1 })
    root.current?.focus()
  }

  // external editor (Electron only)
  const editorApi = window.agent?.editor
  const [editor, setEditor] = useState<EditorState>()
  const [custom, setCustom] = useState<string | null>(null)
  useEffect(() => {
    editorApi?.state().then(setEditor, () => {})
  }, [editorApi])
  const openExternal = async (mode?: 'reveal') => {
    if (!editorApi) return
    const r = await editorApi.open(cwd, target.path, target.line, target.col, mode).catch((e) => ({ ok: false as const, error: String(e?.message ?? e) }))
    setNote(r.ok ? { text: r.how === 'reveal' ? tr('Shown in the file manager') : target.line ? tr('Opened in {editor} at line {line}', { editor: r.label ?? tr('editor'), line: target.line }) : tr('Opened in {editor}', { editor: r.label ?? tr('editor') }) } : { text: r.error, tone: 'err' })
  }
  const choose = async (id: string) => {
    if (!editorApi) return
    if (id === 'custom') return setCustom(editor?.choice && 'custom' in editor.choice ? editor.choice.custom : 'code -g {file}:{line}:{col}')
    if (id === 'reveal-now') return void openExternal('reveal')
    const next = await editorApi.set(id === 'none' ? null : { preset: id.slice('preset:'.length) })
    setEditor(next)
  }
  const saveCustom = async () => {
    if (!editorApi || custom === null || checkCustom(custom, tr)) return
    const next = await editorApi.set({ custom })
    setEditor(next)
    if (next.choice && 'custom' in next.choice && next.choice.custom === custom.trim()) setCustom(null)
  }
  const editorItems: MenuItem[] = editor
    ? [
        ...(editor.found.length
          ? editor.found.map((f) => ({ id: `preset:${f.id}`, label: f.label, section: tr('Open files with'), checked: !!editor.choice && 'preset' in editor.choice && editor.choice.preset === f.id, hint: <span className="mono">{EDITOR_PRESETS.find((p) => p.id === f.id)?.bins[0]}</span> }))
          : [{ id: 'none-found', label: tr('No editor found on PATH'), section: tr('Open files with'), disabled: true, description: 'VS Code, Cursor, Zed, Sublime, JetBrains…' }]),
        { id: 'custom', label: tr('Custom command…'), section: tr('Open files with'), checked: !!editor.choice && 'custom' in editor.choice, hint: editor.choice && 'custom' in editor.choice ? <span className="mono">{editor.choice.custom.split(' ')[0]}</span> : undefined },
        { id: 'none', label: tr('No editor (reveal in folder)'), section: tr('Open files with'), checked: !editor.choice },
        { id: 'reveal-now', label: tr('Reveal in folder'), section: tr('This file'), icon: <FolderOpen size={14} /> },
      ]
    : []

  const step = (dir: 1 | -1) => {
    if (!markList.length) return
    const cur = target.line ?? 0
    const next = dir === 1 ? (markList.find((m) => m > cur) ?? markList[0]!) : ([...markList].reverse().find((m) => m < cur) ?? markList[markList.length - 1]!)
    onTarget({ ...target, line: next, col: undefined, endLine: undefined })
  }
  const { dir, base } = splitDirBase(target.path)
  const refusal = data && !data.ok ? data : undefined
  if (editing === target.path && sessionId)
    return (
      <div className="peek" ref={root} tabIndex={-1}>
        <div className="peek-head">
          <span className="peek-title mono" title={target.path}>
            <FileCode2 size={14} className="faint" />
            <span className="peek-name">
              <span className="peek-dir faint">{dir}</span>
              <span className="peek-base">{base}</span>
            </span>
          </span>
          <span className="grow" />
          <button className="icon-btn sm" onClick={() => (setEditing(null), setReload((n) => n + 1))} aria-label={tr('Back to read-only')} title={tr('Back to read-only')}>
            <X size={14} />
          </button>
        </div>
        <FileEditor client={client} sessionId={sessionId} cwd={cwd} path={target.path} onDone={() => (setEditing(null), setReload((n) => n + 1))} />
      </div>
    )
  return (
    <div
      className="peek"
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        const mod = e.metaKey || e.ctrlKey
        const k = e.key.toLowerCase()
        if (mod && k === 'f' && !e.shiftKey && !e.altKey && ok) (e.preventDefault(), e.stopPropagation(), openFind())
        else if (mod && k === 'f' && e.shiftKey && !e.altKey && onSearchAll) (e.preventDefault(), e.stopPropagation(), onSearchAll(find?.q || window.getSelection()?.toString() || '', find?.opts ?? {}))
        else if (mod && k === 'g' && !e.shiftKey && !e.altKey && ok) (e.preventDefault(), e.stopPropagation(), setFind(null), setGoto(''))
        else if (e.key === 'F3' && find) (e.preventDefault(), stepMatch(e.shiftKey ? -1 : 1))
        else if (e.key === 'Escape' && (find || goto !== null)) (e.preventDefault(), e.stopPropagation(), setFind(null), setGoto(null))
        else if (e.key === 'F8') (e.preventDefault(), step(e.shiftKey ? -1 : 1))
        else if (e.altKey && e.key === 'ArrowLeft' && canBack) (e.preventDefault(), onBack())
        else if (e.altKey && e.key === 'ArrowRight' && canForward) (e.preventDefault(), onForward())
      }}
    >
      <div className="peek-head">
        {target.from && onFrom && (
          <button className="chip peek-from" onClick={() => onFrom(target.from!)} title={target.from.kind === 'git' ? tr('Back to the Git panel') : target.from.kind === 'search' ? tr('Back to the search results') : tr('Back to the review dialog (your comments are kept)')}>
            <CornerUpLeft size={12} />
            {target.from.kind === 'git' ? 'Git' : target.from.kind === 'search' ? tr('Search') : tr('Review')}
          </button>
        )}
        <button className="icon-btn sm" onClick={onBack} disabled={!canBack} aria-label={tr('Back')} title={tr('Back (Alt+←)')}>
          <ArrowLeft size={14} />
        </button>
        <button className="icon-btn sm" onClick={onForward} disabled={!canForward} aria-label={tr('Forward')} title={tr('Forward (Alt+→)')}>
          <ArrowRight size={14} />
        </button>
        <span className="peek-title mono" title={target.path}>
          <FileCode2 size={14} className="faint" />
          <span className="peek-name">
            <span className="peek-dir faint">{dir}</span>
            <span className="peek-base">{base}</span>
          </span>
          {target.line ? (
            <button className="peek-pos" onClick={() => onTarget({ ...target, nonce: (target.nonce ?? 0) + 1 })} title={tr('Scroll back to this line')}>
              :{target.line}
              {target.endLine ? `–${target.endLine}` : ''}
            </button>
          ) : null}
        </span>
        <span className="grow" />
        {loading && <Spinner />}
        <button className={`icon-btn sm ${find ? 'on' : ''}`} onClick={() => (find ? closeFind() : openFind())} disabled={!ok} aria-label={tr('Find in file')} aria-pressed={!!find} title={tr('Find in file ({keys})', { keys: `${modKey()}F` })}>
          <TextSearch size={14} />
        </button>
        <button className={`icon-btn sm ${goto !== null ? 'on' : ''}`} onClick={() => (setFind(null), setGoto((g) => (g === null ? '' : null)))} disabled={!ok} aria-label={tr('Go to line')} aria-pressed={goto !== null} title={tr('Go to line ({keys})', { keys: `${modKey()}G` })}>
          <Hash size={14} />
        </button>
        <CopyButton text={refLabel(target)} label={tr('Copy path and line')} />
        {editorApi && editor && (
          <span className="peek-editor seg-btn">
            <button className="icon-btn sm" onClick={() => void openExternal()} disabled={!ok} aria-label={editorLabel(editor, tr)} title={target.line ? tr('{action} at line {line}', { action: editorLabel(editor, tr), line: target.line }) : editorLabel(editor, tr)}>
              {editor.choice ? <SquareArrowOutUpRight size={14} /> : <FolderOpen size={14} />}
            </button>
            <Menu
              label={tr('Choose editor')}
              align="end"
              width={250}
              items={editorItems}
              onSelect={(id) => void choose(id)}
              trigger={(p) => (
                <button ref={p.ref} className="icon-btn sm caret" onClick={p.toggle} aria-label={tr('Choose editor')} title={tr('Choose editor')} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} aria-controls={p['aria-controls']}>
                  <ChevronDown size={11} />
                </button>
              )}
            />
          </span>
        )}
        <button className="icon-btn sm" data-testid="peek-edit" onClick={() => setEditing(target.path)} disabled={!sessionId || !!refusal} aria-label={tr('Edit')} title={!sessionId ? tr('Open a chat to edit') : refusal ? tr("This file can't be edited") : tr('Edit this file (diff before saving, undoable)')}>
          <PencilLine size={14} />
        </button>
        <button className="icon-btn sm" onClick={() => setReload((n) => n + 1)} aria-label={tr('Reload file')} title={tr('Reload from disk')}>
          <RotateCw size={14} />
        </button>
        <button className="icon-btn sm" onClick={onGoTo} aria-label={tr('Go to file')} title={tr('Go to file ({keys})', { keys: `${modKey()}P` })}>
          <Search size={14} />
        </button>
      </div>
      {target.note && (
        <div className="peek-info" role="note">
          <Info size={12} />
          <span>{target.note}</span>
        </div>
      )}
      {custom !== null && (
        <form className="peek-custom" onSubmit={(e) => (e.preventDefault(), void saveCustom())}>
          <label className="faint" htmlFor="peek-custom-cmd">{tr('Editor command')}</label>
          <input
            id="peek-custom-cmd"
            className="mono"
            autoFocus
            value={custom}
            spellCheck={false}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setCustom(null))}
            aria-invalid={!!checkCustom(custom, tr)}
            aria-describedby="peek-custom-hint"
          />
          <button type="submit" className="btn sm primary" disabled={!!checkCustom(custom, tr)}>{tr('Use')}</button>
          <button type="button" className="icon-btn sm" onClick={() => setCustom(null)} aria-label={tr('Cancel')}><X size={13} /></button>
          <span id="peek-custom-hint" className={`peek-custom-hint ${checkCustom(custom, tr) ? 'err' : 'faint'}`}>{checkCustom(custom, tr) ?? tr('Runs directly, no shell. {file} {line} {col} are filled in; you confirm once.', { file: '{file}', line: '{line}', col: '{col}' })}</span>
        </form>
      )}
      {find && (
        <div className="peek-find" role="search" aria-label={tr('Find in file')}>
          <Search size={13} className="faint" aria-hidden />
          <input
            ref={findInput}
            value={find.q}
            placeholder={tr('Find in file')}
            aria-label={tr('Find in file')}
            spellCheck={false}
            aria-invalid={!!found.error}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.preventDefault(), stepMatch(e.shiftKey ? -1 : 1))
              else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), closeFind())
              else if (e.altKey && ['c', 'w', 'r'].includes(e.key.toLowerCase())) {
                e.preventDefault()
                const key = ({ c: 'caseSensitive', w: 'wholeWord', r: 'regex' } as const)[e.key.toLowerCase() as 'c' | 'w' | 'r']
                setQuery(find.q, { ...find.opts, [key]: !find.opts[key] })
              }
            }}
          />
          {(
            [
              ['caseSensitive', <CaseSensitive size={14} />, 'Match case (Alt+C)'],
              ['wholeWord', <WholeWord size={14} />, 'Whole word (Alt+W)'],
              ['regex', <Regex size={14} />, 'Regular expression (Alt+R)'],
            ] as const
          ).map(([key, icon, title]) => (
            <button key={key} className={`icon-btn xs toggle ${find.opts[key] ? 'on' : ''}`} aria-pressed={!!find.opts[key]} aria-label={tr(title)} title={tr(title)} onClick={() => (setQuery(find.q, { ...find.opts, [key]: !find.opts[key] }), findInput.current?.focus())}>
              {icon}
            </button>
          ))}
          <span className={`peek-find-count mono ${found.error || (find.q && !found.matches.length) ? 'none' : ''}`} aria-live="polite">
            {found.error ? tr('Bad pattern') : findCount(cur, found.matches.length, found.capped, find.q)}
          </span>
          <button className="icon-btn sm" onClick={() => stepMatch(-1)} disabled={!found.matches.length} aria-label={tr('Previous match')} title={tr('Previous (Shift+Enter)')}>
            <ChevronUp size={14} />
          </button>
          <button className="icon-btn sm" onClick={() => stepMatch(1)} disabled={!found.matches.length} aria-label={tr('Next match')} title={tr('Next (Enter)')}>
            <ChevronDown size={14} />
          </button>
          {onSearchAll && (
            <button className="icon-btn sm" onClick={() => onSearchAll(find.q, find.opts)} aria-label={tr('Find in all files')} title={tr('Find in all files ({keys})', { keys: `${modKey()}Shift+F` })}>
              <FileSearch size={14} />
            </button>
          )}
          <button className="icon-btn sm" onClick={closeFind} aria-label={tr('Close find')} title={tr('Close (Esc)')}>
            <X size={13} />
          </button>
        </div>
      )}
      {goto !== null && ok && (
        <form className="peek-goto" onSubmit={(e) => (e.preventDefault(), goLine(goto))}>
          <Hash size={13} className="faint" aria-hidden />
          <input
            autoFocus
            value={goto}
            inputMode="numeric"
            placeholder={tr('Go to line (1–{total})', { total: lines.length })}
            aria-label={tr('Go to line')}
            aria-describedby="peek-goto-hint"
            onChange={(e) => setGoto(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setGoto(null), root.current?.focus())}
          />
          <span id="peek-goto-hint" className="faint peek-goto-hint">{goToHint(goto, lines.length, target.line ?? 1)}</span>
          <Kbd>↵</Kbd>
        </form>
      )}
      {markList.length > 1 && (
        <div className="peek-marks" role="toolbar" aria-label={markWords(target.markLabel).many}>
          <span className="mono">
            {markAt >= 0 ? markAt + 1 : '–'}/{markList.length}
          </span>
          <span className="faint">
            {tr('{marks} in this file', { marks: markWords(target.markLabel).many })}
          </span>
          <span className="grow" />
          <button className="icon-btn sm" onClick={() => step(-1)} aria-label={tr('Previous {mark}', { mark: markWords(target.markLabel).one })} title={tr('Previous (Shift+F8)')}>
            <ChevronUp size={14} />
          </button>
          <button className="icon-btn sm" onClick={() => step(1)} aria-label={tr('Next {mark}', { mark: markWords(target.markLabel).one })} title={tr('Next (F8)')}>
            <ChevronDown size={14} />
          </button>
        </div>
      )}
      <div className="peek-main">
      {find && found.matches.length > 0 && ok && (
        <div className="peek-rail" aria-hidden>
          {railMarks(found.matches, lines.length, cur).map((m) => (
            <span key={m.line} className={m.current ? 'cur' : ''} style={{ top: `${m.top}%` }} />
          ))}
        </div>
      )}
      <div className="peek-body" ref={body}>
        {!res && <div className="panel-empty"><Spinner /> {tr('Opening {file}…', { file: base })}</div>}
        {res?.error && res.path === target.path && <div className="peek-refusal"><FileX2 size={22} /><b>{tr("Couldn't open the file")}</b><span>{res.error}</span></div>}
        {refusal && (
          <div className={`peek-refusal ${refusal.code}`}>
            {REFUSAL[refusal.code]?.icon}
            <b>{REFUSAL[refusal.code] ? tr(REFUSAL[refusal.code]!.title) : tr('Not shown')}</b>
            <span>{refusal.message}</span>
            {refusal.code === 'missing' && <span className="faint">{tr('It may have been moved or deleted since the agent mentioned it.')}</span>}
          </div>
        )}
        {ok && (
          <pre className="peek-code mono" aria-label={tr('{file}, read-only', { file: ok.rel })}>
            {chunkLines(lines.length).map((c) => (
              <div className="peek-chunk" key={c.from} style={{ containIntrinsicSize: `auto ${(c.to - c.from) * 20}px` }}>
                {lines.slice(c.from, c.to).map((l, k) => {
                  const n = c.from + k + 1
                  const inRange = from > 0 && n >= from && n <= to
                  return (
                    <div key={n} data-line={n} className={`peek-line ${inRange ? 'target' : ''} ${n === from ? 'first' : ''} ${marks.has(n) ? 'mark' : ''}`}>
                      <button className="peek-ln" tabIndex={-1} onClick={() => onTarget({ ...target, line: n, col: undefined, endLine: undefined })} aria-label={tr('Line {n}', { n })}>
                        {n}
                      </button>
                      <span className="peek-src">
                        <TokLine toks={toks?.[n - 1]} fallback={l} />
                      </span>
                    </div>
                  )
                })}
              </div>
            ))}
          </pre>
        )}
      </div>
      </div>
      {note && (
        <div className={`peek-note ${note.tone ?? ''}`} role="status">
          {note.text}
        </div>
      )}
      {ok && (
        <div className="peek-foot">
          <span>{tr('Read-only')}</span>
          {target.line ? <span className="mono">{target.col ? tr('Ln {line}, Col {col}', { line: target.line, col: target.col }) : tr('Ln {line}', { line: target.line })}</span> : null}
          <span>{tr('{n} lines', { n: ok.lines.toLocaleString() })}</span>
          <span>{fmtSize(ok.size)}</span>
          {lang && <span>{LANG_LABEL[lang] ?? lang}</span>}
          {big && <span title={tr('Large files are shown without colours to stay fast')}>{tr('plain text')}</span>}
          {ok.truncated && <span className="warn">{tr('first {size} shown', { size: fmtSize(new TextEncoder().encode(ok.text).length) })}</span>}
        </div>
      )}
    </div>
  )
}

/** BL-107b(3d): the mark noun for the marks bar, singular and plural, in the UI language */
const MARK_WORDS: Record<string, [string, string]> = {
  reference: ['reference', 'references'],
  definition: ['definition', 'definitions'],
  problem: ['problem', 'problems'],
  match: ['match', 'matches'],
  call: ['call', 'calls'],
  declaration: ['declaration', 'declarations'],
  location: ['location', 'locations'],
}
export function markWords(label: string | undefined): { one: string; many: string } {
  const w = MARK_WORDS[label ?? 'location']
  return w ? { one: tr(w[0]), many: tr(w[1]) } : { one: label!, many: `${label}s` }
}

/** the line at the top of the peek's viewport (find starts there when no line is targeted) */
function topLine(box: HTMLElement | null): number {
  if (!box) return 1
  for (const el of box.querySelectorAll<HTMLElement>('[data-line]')) if (el.offsetTop + el.offsetHeight > box.scrollTop) return Number(el.dataset.line)
  return 1
}

/** a DOM Range for one match: walk the text nodes of that line's source span */
function rangeIn(box: HTMLElement, m: FindMatch): Range | undefined {
  const src = box.querySelector(`[data-line="${m.line}"] .peek-src`)
  if (!src) return undefined
  const walk = document.createTreeWalker(src, NodeFilter.SHOW_TEXT)
  let at = 0
  let start: [Node, number] | undefined
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const len = n.nodeValue?.length ?? 0
    if (!start && m.start < at + len) start = [n, m.start - at]
    if (start && m.end <= at + len) {
      const r = document.createRange()
      r.setStart(start[0], start[1])
      r.setEnd(n, m.end - at)
      return r
    }
    at += len
  }
  return undefined
}

/** Ctrl/⌘+P: fuzzy-find a workspace file, `name:42` jumps to a line */
export function GoToFile({ files, error, recent, onPick, onClose }: { files?: string[]; error?: string; recent: string[]; onPick(ref: FileRef): void; onClose(): void }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const byPointer = useRef(false)
  const { q: query, line } = splitQuery(q)
  const results = useMemo(() => (files ? rankFiles(files, query, recent, 60) : []), [files, query, recent])
  useEffect(() => {
    byPointer.current = false
    setActive(0)
  }, [q])
  useEffect(() => {
    if (byPointer.current) {
      byPointer.current = false
      return
    }
    list.current?.querySelector('.pal-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const pick = (path?: string) => {
    if (!path) return
    onClose()
    onPick({ path, ...(line ? { line } : {}) })
  }
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette goto pop-in" role="dialog" aria-label={tr('Go to file')} aria-modal="true">
        <div className="pal-input">
          <Search size={16} className="faint" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tr('Go to file… (name:line jumps to a line)')}
            aria-label={tr('Go to file')}
            role="combobox"
            aria-expanded="true"
            aria-controls="goto-list"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => Math.min(results.length - 1, a + 1)))
              else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => Math.max(0, a - 1)))
              else if (e.key === 'Enter') (e.preventDefault(), pick(results[active]?.path))
              else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onClose())
            }}
          />
          <Kbd>Esc</Kbd>
        </div>
        <div className="pal-list" id="goto-list" role="listbox" ref={list}>
          {!files && !error && (
            <div className="pal-empty">
              <Spinner /> {tr('Listing files…')}
            </div>
          )}
          {error && <div className="pal-empty">{error}</div>}
          {files && !query && recent.some((r) => files.includes(r)) && <div className="pal-group">{tr('Recently opened')}</div>}
          {results.map((r, i) => {
            const cut = r.path.lastIndexOf('/') + 1
            const hits = new Set(r.hits)
            const paint = (s: string, off: number) => [...s].map((ch, k) => (hits.has(k + off) ? <b key={k} className="hit">{ch}</b> : ch))
            return (
              <div
                key={r.path}
                role="option"
                aria-selected={i === active}
                className={`pal-item ${i === active ? 'active' : ''}`}
                onPointerMove={() => {
                  if (i === active) return
                  byPointer.current = true
                  setActive(i)
                }}
                onClick={() => pick(r.path)}
              >
                <span className="pal-icon">
                  <FileCode2 size={15} />
                </span>
                <span className="pal-label">{paint(r.path.slice(cut), cut)}</span>
                <span className="pal-hint mono">{paint(r.path.slice(0, cut), 0)}</span>
                <span className="grow" />
                {i === active && line ? <span className="pal-tag">{tr('line {n}', { n: line })}</span> : null}
                {i === active && <CornerDownLeft size={13} className="faint" />}
              </div>
            )
          })}
          {files && query && !results.length && <div className="pal-empty">{tr('No file matches “{query}”.', { query })}</div>}
        </div>
        <div className="pal-foot">
          <span>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> {tr('navigate')}
          </span>
          <span>
            <Kbd>↵</Kbd> {tr('peek')}
          </span>
          <span className="grow" />
          <span>{tr('read-only · secrets and deny rules stay hidden')}</span>
        </div>
      </div>
    </div>
  )
}
