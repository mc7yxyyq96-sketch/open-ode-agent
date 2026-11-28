// FE-a: the editable file panel. Opened from the code peek (BL-106) with 「编辑」. You type in a plain editor with line
// numbers; 「检查改动并保存」 (⌘/Ctrl+S) shows the diff first; the save names the version you opened, so if the agent or
// another editor changed the file meanwhile nothing is written — you get 「比较」 / 「重新载入」 instead. Every save is a
// 时光倒流 restore point: 「撤销这次保存」 puts the file back in one step (and it is in the chat's timeline too). Secrets,
// files outside the project, binaries and big files are refused by the server; this panel only says why.
// Clean-room; ideas from VS Code (dirty-file compare / overwrite), Claude Code / Codex / OpenCode diffs and Yan's undo.
import type { AgentClient } from '@ode/client'
import type { EditableFile, EditRefusal } from '@ode/core'
import { AlertTriangle, Check, CornerUpLeft, FileDiff, GitCompare, Lock, PencilLine, RotateCw, Save, Undo2, X } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { t as tr, tn } from '../i18n'
import { caretPos, diskMoved, draftOf, EDIT_REFUSAL, editCounts, editDiff, gutterText, indentUnit, keepDraft } from '../lib/file-edit'
import { PEEK_POLL_MS } from '../lib/peek-tools'
import { Diff } from './Diff'
import { Spinner } from './Tool'
import './file-editor.css'

type Phase = 'edit' | 'review' | 'conflict' | 'compare'
type Saved = { point?: number; undone?: 'ok' | 'kept'; at: number }

export interface FileEditorProps {
  client: AgentClient
  sessionId: string
  cwd: string
  path: string
  /** back to the read-only peek (it reloads) */
  onDone(): void
}

export function FileEditor({ client, sessionId, cwd, path, onDone }: FileEditorProps) {
  const [file, setFile] = useState<EditableFile>()
  const [refused, setRefused] = useState<{ code: EditRefusal | 'no-chat'; message: string }>()
  const [error, setError] = useState<string>()
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<Phase>('edit')
  const [disk, setDisk] = useState<EditableFile>()
  const [moved, setMoved] = useState(false)
  const [saved, setSaved] = useState<Saved>()
  const [busy, setBusy] = useState(false)
  const [restored, setRestored] = useState(false)
  const [discarded, setDiscarded] = useState<string>()
  const [caret, setCaret] = useState({ line: 1, col: 1 })
  const area = useRef<HTMLTextAreaElement>(null)
  const gutter = useRef<HTMLPreElement>(null)

  const load = async (o: { fresh?: boolean } = {}) => {
    setBusy(true)
    try {
      const r = await client.fileForEdit(sessionId, path)
      if (!r.ok) return void setRefused({ code: r.code, message: r.message })
      const draft = o.fresh ? undefined : draftOf(sessionId, path)
      setRefused(undefined)
      setDisk(undefined)
      setPhase('edit')
      if (draft) {
        // an unsaved draft from earlier: it keeps the version it started from, so a change on disk since shows up
        setFile({ ...r, text: draft.base, hash: draft.baseHash })
        setText(draft.text)
        setMoved(draft.baseHash !== r.hash)
        setRestored(true)
      } else {
        setFile(r)
        setText(r.text)
        setMoved(false)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    setFile(undefined)
    setSaved(undefined)
    setRestored(false)
    void load()
  }, [client, sessionId, path])
  useEffect(() => {
    if (file && phase === 'edit') requestAnimationFrame(() => area.current?.focus())
  }, [!!file])

  const dirty = !!file && text !== file.text
  useEffect(() => {
    if (file) keepDraft(sessionId, path, { base: file.text, baseHash: file.hash, text })
  }, [text, file?.hash])

  // the file moving on disk while you type (the agent, another editor): say so before you try to save
  useEffect(() => {
    if (!file || !client.fileStat) return
    let live = true
    let inflight = false
    const t = setInterval(() => {
      if (inflight || moved || document.visibilityState !== 'visible') return
      inflight = true
      client.fileStat(cwd, path).then(
        (now) => {
          inflight = false
          if (live && diskMoved(file, now)) setMoved(true)
        },
        () => void (inflight = false),
      )
    }, PEEK_POLL_MS)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [client, cwd, path, file?.hash, file?.mtimeMs, moved])

  const typed = useDeferredValue(text) // the +/− counts never hold up a keystroke on a big file
  const counts = useMemo(() => (file ? editCounts(file.text, typed) : { added: 0, removed: 0 }), [file?.text, typed])
  const review = useMemo(() => (file && phase === 'review' ? editDiff(file.text, text) : undefined), [phase, file?.text, text])
  const compare = useMemo(() => (disk && phase === 'compare' ? editDiff(disk.text, text) : undefined), [phase, disk?.text, text])
  const lineCount = useMemo(() => text.split('\n').length, [text])
  const gutterStr = useMemo(() => gutterText(lineCount), [lineCount])
  const indent = useMemo(() => indentUnit(file?.text ?? ''), [file?.text])

  const save = async (overwrite?: string) => {
    if (!file || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const r = await client.saveFile(sessionId, { path, text, baseHash: file.hash, ...(overwrite ? { overwrite } : {}) })
      if (r.ok) {
        setFile(r.file)
        setText(r.file.text)
        setMoved(false)
        setDisk(undefined)
        setPhase('edit')
        setRestored(false)
        keepDraft(sessionId, path, undefined)
        setSaved(r.unchanged ? undefined : { point: r.restorePoint, at: Date.now() })
      } else if (r.code === 'conflict') {
        setDisk(r.current)
        setPhase('conflict')
      } else setRefused({ code: r.code, message: r.message })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const openCompare = async () => {
    setBusy(true)
    try {
      const r = await client.fileForEdit(sessionId, path)
      if (!r.ok) return void setRefused({ code: r.code, message: r.message })
      if (file && r.hash === file.hash) return void (setMoved(false), setFile(r))
      setDisk(r)
      setPhase('compare')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const reloadFromDisk = () => {
    if (dirty) setDiscarded(text)
    keepDraft(sessionId, path, undefined)
    void load({ fresh: true })
  }
  const undoSave = async () => {
    if (saved?.point === undefined || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const u = await client.undoRewind(sessionId, saved.point)
      setSaved({ undone: u.restored.length ? 'ok' : 'kept', at: Date.now() })
      if (u.restored.length) {
        const r = await client.fileForEdit(sessionId, path)
        if (r.ok) (setFile(r), setText(r.text), setMoved(false))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation() // the peek's and the app's shortcuts (Alt+←, F8, ⌘F…) must not act on a draft
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (phase === 'edit' && dirty) setPhase('review')
      else if (phase === 'review') void save()
    } else if (e.key === 'Escape' && (phase === 'review' || phase === 'compare')) {
      e.preventDefault()
      setPhase(phase === 'compare' ? 'conflict' : 'edit')
      requestAnimationFrame(() => area.current?.focus())
    }
  }
  const onAreaKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      // execCommand keeps the textarea's own undo (⌘/Ctrl+Z) working
      if (!document.execCommand?.('insertText', false, indent)) {
        const ta = e.currentTarget
        const { selectionStart: a, selectionEnd: b } = ta
        setText(ta.value.slice(0, a) + indent + ta.value.slice(b))
        requestAnimationFrame(() => ta.setSelectionRange(a + indent.length, a + indent.length))
      }
    }
  }
  const track = () => {
    const ta = area.current
    if (ta) setCaret(caretPos(ta.value, ta.selectionStart))
  }

  if (refused) {
    const r = EDIT_REFUSAL[refused.code] ?? EDIT_REFUSAL.missing
    return (
      <div className="fe" onKeyDown={(e) => e.stopPropagation()}>
        <div className="fe-refused" role="alert" data-testid="fe-refused" data-code={refused.code}>
          <Lock size={22} />
          <b>{tr(r.title)}</b>
          <span>{tr(r.why)}</span>
          <span className="faint mono fe-path">{path}</span>
          <button className="btn sm" onClick={onDone}>
            <CornerUpLeft size={13} /> {tr('Back to read-only')}
          </button>
        </div>
      </div>
    )
  }
  if (!file)
    return (
      <div className="fe">
        <div className="panel-empty">
          {error ? <span className="fe-err">{error}</span> : <><Spinner /> {tr('Opening for editing…')}</>}
        </div>
      </div>
    )

  const head = (
    <div className="fe-bar">
      <span className="fe-mode">
        <PencilLine size={13} /> {tr('Editing')}
      </span>
      {dirty ? (
        <span className="fe-counts mono" title={tr('Unsaved changes')}>
          <span className="add">+{counts.added}</span> <span className="del">−{counts.removed}</span>
        </span>
      ) : (
        <span className="faint">{tr('No changes')}</span>
      )}
      <span className="grow" />
      {busy && <Spinner />}
      {phase === 'edit' && (
        <>
          <button className="btn sm primary" disabled={!dirty || busy} onClick={() => setPhase('review')} title={tr('Review the changes, then save ({keys})', { keys: 'Ctrl+S' })} data-testid="fe-review">
            <FileDiff size={13} /> {tr('Review and save')}
          </button>
          <button className="btn sm ghost" onClick={onDone} title={dirty ? tr('Your unsaved changes stay here until you come back') : tr('Back to read-only')}>
            {tr('Done')}
          </button>
        </>
      )}
      {phase === 'review' && (
        <>
          <button className="btn sm primary" disabled={busy} onClick={() => void save()} data-testid="fe-save">
            <Save size={13} /> {tr('Save')}
          </button>
          <button className="btn sm ghost" onClick={() => setPhase('edit')}>
            {tr('Keep editing')}
          </button>
        </>
      )}
    </div>
  )

  return (
    <div className="fe" onKeyDown={onKey} data-testid="fe" data-phase={phase}>
      {head}
      {restored && dirty && phase === 'edit' && (
        <div className="fe-note" role="status">
          {tr('Your unsaved changes from before are back.')}
          <button className="btn xs ghost" onClick={() => (setText(file.text), setRestored(false))}>
            {tr('Discard them')}
          </button>
        </div>
      )}
      {discarded !== undefined && phase === 'edit' && (
        <div className="fe-note" role="status">
          {tr('Reloaded from disk. Your edits were set aside.')}
          <button className="btn xs ghost" onClick={() => (setText(discarded), setDiscarded(undefined))}>
            {tr('Bring them back')}
          </button>
          <button className="icon-btn xs" aria-label={tr('Close')} onClick={() => setDiscarded(undefined)}>
            <X size={12} />
          </button>
        </div>
      )}
      {moved && phase === 'edit' && (
        <div className="fe-warn" role="alert" data-testid="fe-moved">
          <AlertTriangle size={14} />
          <span>{tr('This file changed on disk after you opened it (the agent or another editor). Saving will not overwrite it without asking.')}</span>
          <button className="btn xs" onClick={() => void openCompare()}>
            <GitCompare size={12} /> {tr('Compare')}
          </button>
          <button className="btn xs ghost" onClick={reloadFromDisk}>
            <RotateCw size={12} /> {tr('Reload')}
          </button>
        </div>
      )}
      {(phase === 'conflict' || phase === 'compare') && disk && (
        <div className="fe-warn strong" role="alert" data-testid="fe-conflict">
          <AlertTriangle size={14} />
          <span>
            <b>{tr('Not saved: the file changed on disk after you opened it.')}</b> {tr('Your edits are still here. Compare the two, take the version on disk, or keep yours.')}
          </span>
          {phase === 'conflict' ? (
            <button className="btn xs" onClick={() => setPhase('compare')} data-testid="fe-compare">
              <GitCompare size={12} /> {tr('Compare')}
            </button>
          ) : (
            <button className="btn xs primary" disabled={busy} onClick={() => void save(disk.hash)} data-testid="fe-overwrite" title={tr('Writes your version over the one on disk; it can be undone like any save')}>
              <Save size={12} /> {tr('Save mine anyway')}
            </button>
          )}
          <button className="btn xs ghost" onClick={reloadFromDisk}>
            <RotateCw size={12} /> {tr('Take the disk version')}
          </button>
          <button className="btn xs ghost" onClick={() => setPhase('edit')}>
            {tr('Keep editing')}
          </button>
        </div>
      )}
      {phase === 'review' && review && (
        <div className="fe-diff" data-testid="fe-diff" data-added={review.added} data-removed={review.removed}>
          <div className="fe-diff-h">
            <span>{tr('Check before saving')}</span>
            <span className="faint">{tn(review.blocks, '{n} change', '{n} changes')}</span>
            <span className="grow" />
            <span className="faint">{tr('Saved as a restore point — one click undoes it')}</span>
          </div>
          <Diff lines={review.lines} file={path} mode="unified" max={1_000_000} className="fe-fill" navKeys="global" />
        </div>
      )}
      {phase === 'compare' && compare && (
        <div className="fe-diff" data-testid="fe-compare-diff">
          <div className="fe-diff-h">
            <span>{tr('On disk now → your version')}</span>
            <span className="faint">
              +{compare.added} −{compare.removed}
            </span>
          </div>
          <Diff lines={compare.lines} file={path} mode="unified" max={1_000_000} className="fe-fill" navKeys="global" />
        </div>
      )}
      <div className={`fe-main ${phase === 'edit' || phase === 'conflict' ? '' : 'hidden'}`}>
        <pre className="fe-gutter mono" ref={gutter} aria-hidden>
          {gutterStr}
        </pre>
        <textarea
          ref={area}
          className="fe-area mono"
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          aria-label={tr('Edit {file}', { file: file.rel })}
          onChange={(e) => (setText(e.target.value), track())}
          onKeyDown={onAreaKey}
          onKeyUp={track}
          onClick={track}
          onScroll={(e) => gutter.current && (gutter.current.scrollTop = e.currentTarget.scrollTop)}
        />
      </div>
      {saved && phase === 'edit' && (!dirty || saved.undone) && (
        <div className={`fe-saved ${saved.undone ? 'undone' : ''}`} role="status" data-testid="fe-saved">
          {saved.undone === 'ok' ? (
            <>
              <Undo2 size={13} /> {tr('Undone: the file is back to how it was before the save.')}
            </>
          ) : saved.undone === 'kept' ? (
            <>
              <AlertTriangle size={13} /> {tr('Not undone: the file changed again after the save, so it was left alone. The restore point stays in the timeline.')}
            </>
          ) : (
            <>
              <Check size={13} /> {tr('Saved. A 时光倒流 restore point was kept.')}
              {saved.point !== undefined && (
                <button className="btn xs" disabled={busy} onClick={() => void undoSave()} data-testid="fe-undo">
                  <Undo2 size={12} /> {tr('Undo this save')}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {error && (
        <div className="fe-warn" role="alert">
          <AlertTriangle size={14} /> <span>{error}</span>
        </div>
      )}
      <div className="fe-foot">
        <span>{tr('Ln {line}, Col {col}', caret)}</span>
        <span>{tn(lineCount, '{n} line', '{n} lines')}</span>
        <span>{file.eol === 'crlf' ? 'CRLF' : file.eol === 'mixed' ? tr('Mixed line ends (saved as the more common one)') : 'LF'}</span>
        {file.bom && <span>UTF-8 BOM</span>}
        <span className="grow" />
        <span className="faint">{tr('Tab indents · Ctrl+S reviews and saves')}</span>
      </div>
    </div>
  )
}
