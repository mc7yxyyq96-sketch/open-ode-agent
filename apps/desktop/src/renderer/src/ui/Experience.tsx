// Settings → Memory → Experience (lessons the agent learned from chats that went well: approve, edit, undo,
// retire, delete, restore) and the end-of-turn chip in the chat ("New lesson · 1/2 runs", "Ready to approve").
// Export ▾ (in use / in use here / everything) and Import (dry-run preview with ready and skipped lines,
// "Approve the ready ones" choice, a folder switch for project lessons) plus an "Imported" badge on rows.
// evidence of harm — "3 of 4 chats got stuck" on in-use lessons, why retired ones were retired, the
// "Retire lessons that keep going wrong" switch, a reason box on Retire, and the chat row when a turn retires one.
// a reason box on Delete, why each deleted lesson was deleted (+ "Add a reason" / edit / remove), and the chat
// row when lessons change while the agent works ("Lessons changed while the agent worked", Undo for retires).
import type { AgentClient, ExperienceRecordedItem, ExperienceRefreshedItem, ExperienceRetiredItem } from '@ode/client'
import type { ExperienceEntry, ExperienceImportResponse, ExperienceResponse } from '@ode/server'
import { BookOpenCheck, Check, MessageSquareQuote, RefreshCw, CircleSlash, MessageSquareWarning, ShieldAlert, ChevronDown, ChevronRight, CircleAlert, Download, FolderGit2, FolderInput, Globe, GraduationCap, History, Inbox, PencilLine, RotateCcw, Search, Sparkles, Trash2, Undo2, Upload, Wand2, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { relTime } from '../lib/dates'
import {
  EXPERIENCE_IMPORT_ACCEPT,
  EXPERIENCE_IMPORT_MAX_BYTES,
  experienceExportChoices,
  experienceExportName,
  experienceExportQuery,
  experienceImportFormatLabel,
  experienceImportNote,
  experienceImportSummary,
  experienceSkipReason,
  filterExperience,
  groupExperience,
  historyLabel,
  importedBadge,
  importedRunsLabel,
  noFolderCount,
  readyCount,
  recordedLines,
  runsLabel,
  scopeLabel,
  undoHint,
  usesLabel,
  experienceSwitchNote,
  chatLessons,
  lessonsSwitchValue,
  autoRetireNote,
  harmInfo,
  retiredLines,
  retiredWhy,
  retireReason,
  RETIRE_REASON_MAX,
  deleteReasonHint,
  deletedNote,
  tombstoneWhy,
  tombstoneReasonNote,
  refreshedLines,
  refreshedHead,
  type ChatLessonsDetail,
  type ExperienceExportChoice,
  type ExperienceExportPick,
  type ExperienceGroupKey,
} from '../lib/experience'
import { folderName } from '../lib/memory'
import { switchTimingNote } from '../lib/learning-switch'
import { workspacePath } from '../lib/sandbox'
import { Switch } from './Memory'
import { Spinner } from './Tool'
import { t, tn } from '../i18n'
import { tj } from '../i18n/react'
import { serverError } from '../lib/core-text'
import { REFINE_KIND_LABEL } from '../lib/refine'

const GROUP_ICON: Record<ExperienceGroupKey, React.ReactNode> = {
  ready: <Sparkles size={13} />,
  active: <BookOpenCheck size={13} />,
  candidate: <GraduationCap size={13} />,
  retired: <History size={13} />,
}

function RunDots({ runs, min }: { runs: number; min: number }) {
  return (
    <span className="exp-dots" aria-hidden>
      {Array.from({ length: min }, (_, k) => (
        <span key={k} className={k < runs ? 'on' : ''} />
      ))}
    </span>
  )
}

type Props = {
  client: AgentClient
  cwd: string
  home?: string
  /** the page loaded or changed something: keep the chat chips, palette and composer badge in step */
  onChange?: (r: ExperienceResponse) => void
  /** where the parent shows short confirmations */
  onNote(text: string): void
  /** the Memories tab (memory must be on for experience to work) */
  onMemoryTab(): void
  /** the open chat's lessons (unset = no chat open) and its switch (null = follow the setting) */
  session?: ChatLessonsDetail & { busy: boolean; learningPending?: boolean }
  onSessionLessons?: (v: boolean | null) => Promise<void>
}

export function ExperiencePanel({ client, cwd, home, onChange, onNote, onMemoryTab, session, onSessionLessons }: Props) {
  const [data, setData] = useState<ExperienceResponse>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<{ id: string; title: string; text: string; error?: string }>()
  const [confirm, setConfirm] = useState<{ id: string; what: 'delete' | 'force' | 'retire' }>()
  const [reason, setReason] = useState('')
  /** the reason box on a deleted lesson */
  const [tombEdit, setTombEdit] = useState<{ id: string; text: string }>()
  const [exportOpen, setExportOpen] = useState(false)
  const [imp, setImp] = useState<ImportState>()
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const r = await client.experience(cwd || undefined)
      setData(r)
      onChange?.(r)
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, cwd, onChange])
  useEffect(() => void load(), [load])

  async function run(f: () => Promise<unknown>, done?: string | ((r: any) => string)) {
    setBusy(true)
    setError(undefined)
    try {
      const r = await f()
      if (done) onNote(typeof done === 'function' ? done(r) : done)
      setConfirm(undefined)
      await load()
      return true
    } catch (e: any) {
      setError(serverError(e.message))
      return false
    } finally {
      setBusy(false)
    }
  }
  async function saveEdit() {
    if (!editing) return
    setBusy(true)
    try {
      await client.editExperience(editing.id, { title: editing.title, text: editing.text })
      setEditing(undefined)
      onNote(t('Saved. Undo brings the old text back.'))
      await load()
    } catch (e: any) {
      setEditing({ ...editing, error: e.message })
    } finally {
      setBusy(false)
    }
  }

  /** save the chosen lessons as a 0600 JSON file */
  async function exportLessons(pick: ExperienceExportPick) {
    setExportOpen(false)
    setError(undefined)
    try {
      const r = await client.exportExperience(experienceExportQuery(pick, cwd || undefined))
      const saved = await window.agent.saveFile?.({ name: experienceExportName(), content: JSON.stringify(r, null, 2) + '\n', kind: 'json', private: true })
      if (saved) onNote(tn(r.lessons.length, 'Exported {n} lesson to {file}. Evidence notes and chat ids stayed here.', 'Exported {n} lessons to {file}. Evidence notes and chat ids stayed here.', { file: saved }))
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }

  /** dry run first; the switches re-run the preview */
  async function previewImport(next: ImportState) {
    setImp({ ...next, report: undefined, error: undefined })
    try {
      const report = await client.importExperience({ text: next.text, dryRun: true, ...(cwd ? { cwd } : {}), ...(next.into && cwd ? { into: cwd } : {}) })
      setImp({ ...next, report, error: undefined })
    } catch (e: any) {
      setImp({ ...next, report: undefined, error: serverError(e.message) })
    }
  }

  async function pickImport(f: File | undefined) {
    if (!f) return
    setError(undefined)
    if (f.size > EXPERIENCE_IMPORT_MAX_BYTES) return setImp({ name: f.name, text: '', into: false, approve: false, error: t('That file is too big (1 MB at most).') })
    await previewImport({ name: f.name, text: await f.text(), into: false, approve: false })
  }

  async function doImport() {
    if (!imp?.report) return
    setBusy(true)
    try {
      const r = await client.importExperience({ text: imp.text, ...(cwd ? { cwd } : {}), ...(imp.into && cwd ? { into: cwd } : {}), ...(imp.approve && imp.report.ready ? { approve: true } : {}) })
      setImp(undefined)
      onNote(experienceImportNote(r))
      await load()
    } catch (e: any) {
      setImp({ ...imp, error: serverError(e.message) })
    } finally {
      setBusy(false)
    }
  }

  if (!data)
    return error ? (
      <div className="ag-error" role="alert">
        <CircleAlert size={13} /> {error}
      </div>
    ) : (
      <div className="panel-empty">
        <Spinner /> {t('Loading…')}
      </div>
    )

  const list = filterExperience(data.items, q)
  const groups = groupExperience(list)
  const file = workspacePath(data.file, undefined, home)
  const on = data.enabled && data.memoryEnabled
  const autoCount = data.items.filter((i) => i.status === 'retired' && i.retired?.auto).length
  const toggle = (id: string) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])))

  const row = (e: ExperienceEntry) => {
    const ed = editing?.id === e.id ? editing : undefined
    const expanded = open.has(e.id)
    const max = e.kind === 'skill' ? 4000 : e.kind === 'role' ? 1200 : 600
    const conf = confirm?.id === e.id ? confirm.what : undefined
    const undo = undoHint(e)
    const harm = harmInfo(e, data.harm, data.autoRetire)
    const why = retiredWhy(e)
    return (
      <li key={e.id} className={`exp-item ${e.status} ${e.ready && e.status === 'candidate' ? 'ready' : ''} ${e.applies === false ? 'elsewhere' : ''}`} data-id={e.id}>
        <button className="exp-expand" aria-expanded={expanded} aria-label={expanded ? t('Hide details') : t('Show details')} onClick={() => toggle(e.id)}>
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        <div className="exp-main">
          {ed ? (
            <div className="exp-edit">
              <input value={ed.title} maxLength={100} onChange={(x) => setEditing({ ...ed, title: x.target.value, error: undefined })} aria-label={t('Lesson title')} autoFocus />
              <textarea
                className={e.kind === 'skill' ? 'mono' : ''}
                value={ed.text}
                rows={e.kind === 'skill' ? 5 : 2}
                onChange={(x) => setEditing({ ...ed, text: x.target.value, error: undefined })}
                onKeyDown={(x) => {
                  if (x.key === 'Enter' && (x.metaKey || x.ctrlKey)) void saveEdit()
                }}
                aria-label={t('Lesson text')}
              />
              {ed.error && (
                <div className="ag-error" role="alert">
                  <CircleAlert size={13} /> {ed.error}
                </div>
              )}
              <div className="mem-edit-actions">
                <span className={`faint xsmall ${ed.text.trim().length > max ? 'mem-over' : ''}`}>
                  {ed.text.trim().length} / {max}
                </span>
                <span className="grow" />
                <button className="btn sm" onClick={() => setEditing(undefined)}>
                  {t('Cancel')}
                </button>
                <button className="btn sm primary" disabled={busy || !ed.title.trim() || !ed.text.trim() || ed.text.trim().length > max} onClick={() => void saveEdit()}>
                  {t('Save')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="exp-title-row">
                <span className={`exp-kind ${e.kind}`}>{t(REFINE_KIND_LABEL[e.kind])}</span>
                <span className="exp-title">{e.title}</span>
                {e.skillName && <span className="mono faint xsmall">/{e.skillName}</span>}
                {e.target && <span className="mono faint xsmall">{e.target}</span>}
                {e.origin === 'refine' && (
                  <span className="exp-imported" title={t('Suggested by a /refine review you asked for')}>
                    <Sparkles size={10} /> {t('/refine')}
                  </span>
                )}
                {importedBadge(e) && (
                  <span className={`exp-imported ${e.status === 'candidate' && e.ready ? 'ready' : ''}`} title={t('Brought in from a lesson export on {when}. It was {status} there.', { when: new Date(e.imported!.at).toLocaleDateString(), status: statusWord(e.imported!.status) })}>
                    <FolderInput size={10} /> {importedBadge(e)}
                  </span>
                )}
              </div>
              <div className={`exp-text ${e.kind === 'skill' ? 'skill' : ''} ${expanded ? 'full' : ''}`}>{e.text}</div>
              <div className="exp-meta faint xsmall">
                <span className="exp-runs" title={t('Separate chats that ended well with this lesson')}>
                  {e.status === 'candidate' && <RunDots runs={e.runs} min={data.minRuns} />}
                  {runsLabel(e, data.minRuns)}
                </span>
                <span aria-hidden>·</span>
                <span className="exp-scope">
                  {e.scope === 'user' ? <Globe size={11} /> : <FolderGit2 size={11} />} {scopeLabel(e)}
                </span>
                {usesLabel(e) && (
                  <>
                    <span aria-hidden>·</span>
                    <span>{usesLabel(e)}</span>
                  </>
                )}
                <span aria-hidden>·</span>
                <span title={new Date(e.updatedAt).toLocaleString()}>{relTime(e.updatedAt)}</span>
                {e.applies === false && (
                  <>
                    <span aria-hidden>·</span>
                    <span>{t('not used in this folder')}</span>
                  </>
                )}
                {harm && (
                  <span className={`exp-harm ${harm.tone}`} title={harm.title} data-tone={harm.tone}>
                    {harm.tone === 'ok' ? <Check size={10} /> : <ShieldAlert size={10} />} {harm.label}
                  </span>
                )}
              </div>
              {why && (
                <div className={`exp-why ${why.by}`} data-by={why.by}>
                  {why.by === 'auto' ? <ShieldAlert size={11} /> : <History size={11} />}
                  <span className="exp-why-text">{why.text}</span>
                  {why.toldAgent && (
                    <span className="exp-why-told" title={t('Listed in the agent’s instructions as a lesson not to follow, so it doesn’t bring it back.')}>
                      <CircleSlash size={10} /> {t('The agent is told not to follow it')}
                    </span>
                  )}
                </div>
              )}
            </>
          )}
          {expanded && !ed && (
            <div className="exp-details">
              <div className="exp-col">
                <div className="exp-col-head">{t('Evidence')}</div>
                <ol className="exp-evidence">
                  {e.evidence.map((v, k) => (
                    <li key={k}>
                      <Check size={11} /> <span>{v.note || t('a chat that ended well')}</span>
                      <span className="faint mono" title={v.sessionId}>
                        {relTime(v.at)}
                      </span>
                    </li>
                  ))}
                </ol>
                {e.skillFile && (
                  <div className="faint xsmall">
                    {t('Skill file')}{' '}<span className="mono">{workspacePath(e.skillFile, undefined, home)}</span>
                  </div>
                )}
              </div>
              <div className="exp-col">
                <div className="exp-col-head">{t('History')}</div>
                <ol className="exp-history">
                  {[...e.history].reverse().map((h, k) => (
                    <li key={k} className={`${h.by} ${h.auto ? 'auto' : ''}`}>
                      <span className="exp-hdot" />
                      <span>
                        {historyLabel(h)}
                        {h.reason && !h.auto && <span className="exp-hreason faint"> — “{h.reason}”</span>}
                        {h.auto && <span className="exp-hreason faint"> — {t('{failed} of {total} chats got stuck', { failed: h.auto.failed, total: h.auto.failed + h.auto.ok })}</span>}
                      </span>
                      <span className="faint">{relTime(h.at)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}
          {conf && (
            <div className="exp-confirm xsmall" role="alert">
              {conf === 'retire' ? (
                <form
                  className="exp-reason"
                  onSubmit={(x) => {
                    x.preventDefault()
                    const why = retireReason(reason)
                    void run(() => client.retireExperience(e.id, why), (r) => (r.skillKept ? t('Retired. Its skill file was changed by hand, so it was kept.') : why ? t('Retired. The agent is told why, so it won’t bring it back.') : t('Retired.')))
                  }}
                >
                  <label className="exp-reason-label" htmlFor={`exp-reason-${e.id}`}>
                    {t('Why retire it? (optional)')}
                  </label>
                  <input
                    id={`exp-reason-${e.id}`}
                    value={reason}
                    maxLength={RETIRE_REASON_MAX}
                    placeholder={t('e.g. we moved CI to pnpm')}
                    autoFocus
                    onChange={(x) => setReason(x.target.value)}
                    onKeyDown={(x) => {
                      if (x.key === 'Escape') {
                        x.preventDefault()
                        x.stopPropagation()
                        setConfirm(undefined)
                      }
                    }}
                  />
                  <span className="faint xsmall exp-reason-hint">{e.kind === 'rule' ? t('A reason is shown to the agent so it doesn’t propose this again.') : t('Kept in the lesson’s history.')}</span>
                  <span className="grow" />
                  <button type="button" className="btn sm" onClick={() => setConfirm(undefined)}>
                    {t('Keep using it')}
                  </button>
                  <button type="submit" className="btn sm primary" disabled={busy}>
                    <History size={12} /> {t('Retire')}
                  </button>
                </form>
              ) : conf === 'delete' ? (
                <form
                  className="exp-reason exp-delete-reason"
                  onSubmit={(x) => {
                    x.preventDefault()
                    const why = retireReason(reason)
                    void run(() => client.deleteExperience(e.id, why), (r) => deletedNote(r, !!why))
                  }}
                >
                  <label className="exp-reason-label" htmlFor={`exp-dreason-${e.id}`}>
                    {t('Delete “{title}”? The agent won’t propose it again unless you restore it.', { title: e.title })}
                  </label>
                  <input
                    id={`exp-dreason-${e.id}`}
                    value={reason}
                    maxLength={RETIRE_REASON_MAX}
                    placeholder={deleteReasonHint(e).placeholder}
                    aria-label={t('Why delete it? (optional)')}
                    autoFocus
                    onChange={(x) => setReason(x.target.value)}
                    onKeyDown={(x) => {
                      if (x.key === 'Escape') {
                        x.preventDefault()
                        x.stopPropagation()
                        setConfirm(undefined)
                      }
                    }}
                  />
                  <span className="faint xsmall exp-reason-hint">
                    <MessageSquareQuote size={11} /> {t('Why delete it? (optional)')} · {deleteReasonHint(e).hint}
                  </span>
                  <span className="grow" />
                  <button type="button" className="btn sm" onClick={() => setConfirm(undefined)}>
                    {t('Keep')}
                  </button>
                  <button type="submit" className="btn sm danger" disabled={busy}>
                    <Trash2 size={12} /> {t('Delete')}
                  </button>
                </form>
              ) : (
                <>
                  <span>
                    {t('It held in {runs} of {min} chats so far. Approve anyway?', { runs: e.runs, min: data.minRuns })}
                  </span>
                  <span className="grow" />
                  <button className="btn sm" onClick={() => setConfirm(undefined)}>
                    {t('Wait')}
                  </button>
                  <button className="btn sm primary" disabled={busy} onClick={() => void run(() => client.promoteExperience(e.id, { force: true }), t('Approved early. Chats follow it from their next step, even mid-task.'))}>
                    {t('Approve now')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {!ed && (
          <span className="exp-actions">
            {e.status === 'candidate' && e.ready && (
              <button className="btn sm primary exp-approve" disabled={busy} onClick={() => void run(() => client.promoteExperience(e.id), t('Approved. Chats follow it from their next step, even mid-task.'))}>
                <Check size={12} /> {t('Approve')}
              </button>
            )}
            {e.status === 'candidate' && !e.ready && (
              <button className="btn sm ghost" disabled={busy} title={t('Approve before it has enough evidence')} onClick={() => setConfirm({ id: e.id, what: 'force' })}>
                <Wand2 size={12} /> {t('Approve early')}
              </button>
            )}
            {e.status === 'retired' && (
              <button className="btn sm" disabled={busy} onClick={() => void run(() => client.promoteExperience(e.id), t('Back in use.'))}>
                <RotateCcw size={12} /> {t('Use again')}
              </button>
            )}
            {e.status === 'active' && (
              <button
                className={`btn sm ghost exp-retire ${conf === 'retire' ? 'on' : ''}`}
                disabled={busy}
                aria-expanded={conf === 'retire'}
                title={t('Stop using it (kept, can be used again)')}
                onClick={() => {
                  setReason('')
                  setConfirm(conf === 'retire' ? undefined : { id: e.id, what: 'retire' })
                }}
              >
                <History size={12} /> {t('Retire')}
              </button>
            )}
            {undo && (
              <button className="icon-btn sm" title={undo} aria-label={undo} disabled={busy} onClick={() => void run(() => client.rollbackExperience(e.id), (r) => t('Undone ({what}).', { what: r.undid }))}>
                <Undo2 size={13} />
              </button>
            )}
            <button className="icon-btn sm" title={t('Edit')} aria-label={t('Edit lesson')} disabled={busy} onClick={() => setEditing({ id: e.id, title: e.title, text: e.text })}>
              <PencilLine size={13} />
            </button>
            <button
              className="icon-btn sm danger"
              title={t('Delete')}
              aria-label={t('Delete lesson')}
              aria-expanded={conf === 'delete'}
              disabled={busy}
              onClick={() => {
                setReason('')
                setConfirm(conf === 'delete' ? undefined : { id: e.id, what: 'delete' })
              }}
            >
              <Trash2 size={13} />
            </button>
          </span>
        )}
      </li>
    )
  }

  return (
    <div className="exp-panel">
      {error && (
        <div className="ag-error" role="alert">
          <CircleAlert size={13} /> {error}
        </div>
      )}
      <div className="mem-switches">
        <div className="mem-switch-row">
          <div className="mem-switch-text">
            <div className="mem-switch-title">{t('Learn from experience')}</div>
            <div className="faint xsmall">
              {experienceSwitchNote(data)}
              {!data.memoryEnabled && (
                <>
                  {' '}
                  <button className="link-btn" onClick={onMemoryTab}>
                    {t('Open Memories')}
                  </button>
                </>
              )}
            </div>
          </div>
          <span className="grow" />
          <Switch checked={on} disabled={busy || !data.memoryEnabled} label={t('Learn from experience')} onChange={(v) => void run(() => client.setExperienceEnabled(v), v ? 'Experience is on for new chats.' : 'Experience is off for new chats.')} />
        </div>
        <div className={`mem-switch-row sub exp-auto-row ${data.autoRetire ? 'on' : 'off'}`} data-testid="exp-auto-retire">
          <div className="mem-switch-text">
            <div className="mem-switch-title">
              <ShieldAlert size={13} className="exp-auto-icon" /> {t('Retire lessons that keep going wrong')}
              {!!autoCount && <span className="exp-session-badge">{tn(autoCount, '{n} retired automatically', '{n} retired automatically')}</span>}
            </div>
            <div className="faint xsmall">{autoRetireNote(data)}</div>
          </div>
          <span className="grow" />
          <Switch checked={data.autoRetire} disabled={busy} label={t('Retire lessons that keep going wrong')} onChange={(v) => void run(() => client.setExperienceAutoRetire(v), v ? t('Lessons whose chats keep getting stuck will be retired automatically.') : t('Lessons stay in use however their chats end.'))} />
        </div>
        {session &&
          onSessionLessons &&
          (() => {
            const l = chatLessons(session, data.enabled, data.memoryEnabled)
            const blocked = l.why === 'memory-off'
            return (
              <div className={`mem-switch-row sub exp-session-row ${l.why}`} data-testid="exp-session" data-why={l.why}>
                <div className="mem-switch-text">
                  <div className="mem-switch-title">
                    {t('This chat')}
                    {l.override !== undefined && !blocked && <span className="exp-session-badge">{l.on ? t('on here') : t('off here')}</span>}
                  </div>
                  <div className="faint xsmall">
                    {l.note}
                    {blocked && (
                      <>
                        {' '}
                        <button className="link-btn" onClick={onMemoryTab}>
                          {t('Open Memories')}
                        </button>
                      </>
                    )}
                    {!blocked && l.override !== undefined && (
                      <>
                        {' '}
                        <button className="link-btn" disabled={busy} onClick={() => void run(() => onSessionLessons(null), t('This chat follows the setting again.'))}>
                          {t('Follow the setting')}
                        </button>
                      </>
                    )}
                  </div>
                  {!blocked && switchTimingNote(session) && (
                    <div className={`learn-timing faint xsmall${session.learningPending ? ' pending' : ''}`} data-testid="exp-session-timing" role="status">
                      {session.learningPending ? <Spinner /> : <RefreshCw size={11} aria-hidden="true" />} {switchTimingNote(session)}
                    </div>
                  )}
                </div>
                <span className="grow" />
                <Switch
                  checked={l.on}
                  disabled={busy || blocked}
                  label={t('Use lessons in this chat')}
                  onChange={(v) => void run(() => onSessionLessons(lessonsSwitchValue(v, data.enabled)), v ? t('Lessons are on for this chat.') : t('Lessons are off for this chat.'))}
                />
              </div>
            )
          })()}
      </div>

      <div className="mem-toolbar">
        {!!data.items.length && (
          <div className="mem-search">
            <Search size={13} />
            <input value={q} onChange={(x) => setQ(x.target.value)} placeholder={t('Search lessons')} aria-label={t('Search lessons')} />
          </div>
        )}
        <span className="grow" />
        {!!data.items.length && (
          <span className="faint xsmall">
            {readyCount(data) ? t('{n} ready · ', { n: readyCount(data) }) : ''}
            {t('{n} in use · {total} total', { n: data.items.filter((i) => i.status === 'active').length, total: data.items.length })}
          </span>
        )}
        <span className="mem-export-wrap">
          <button className={`btn sm exp-export ${exportOpen ? 'on' : ''}`} disabled={!data.items.length} aria-haspopup="menu" aria-expanded={exportOpen} onClick={() => setExportOpen((v) => !v)} title={t('Save lessons as a file for another computer or a teammate')}>
            <Download size={13} /> {t('Export')} <ChevronDown size={12} className="mem-export-caret" />
          </button>
          {exportOpen && <ExportMenu choices={experienceExportChoices(data.items, cwd || undefined)} onPick={(p) => void exportLessons(p)} onClose={() => setExportOpen(false)} />}
        </span>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept={EXPERIENCE_IMPORT_ACCEPT}
          data-testid="exp-import-file"
          onChange={(x) => {
            const f = x.target.files?.[0]
            x.target.value = ''
            void pickImport(f)
          }}
        />
        <button className="btn sm exp-import-open" disabled={busy || !!imp} onClick={() => fileRef.current?.click()} title={t('Add lessons from an Open Ode Agent lesson export, an experience.json or a JSON list')}>
          <Upload size={13} /> {t('Import')}
        </button>
      </div>

      {imp && <ImportPreview imp={imp} busy={busy} minRuns={data.minRuns} project={cwd ? folderName(cwd) || t('this project') : ''} onChange={(n) => void previewImport(n)} onApprove={(v) => setImp({ ...imp, approve: v })} onCancel={() => setImp(undefined)} onImport={() => void doImport()} />}

      {!data.items.length && (
        <div className="mem-empty">
          <span className="mem-empty-icon">
            <GraduationCap size={20} />
          </span>
          <div className="mem-empty-title">{t('No lessons yet')}</div>
          <div className="faint small">
            {t('When a chat goes well, the agent may note something worth repeating, like “typecheck before running the tests here”. It shows up here and is used only after it held in {n} separate chats and you approve it.', { n: data.minRuns })}
          </div>
        </div>
      )}
      {!!data.items.length && !list.length && <div className="panel-empty">{t('No lessons match “{q}”.', { q })}</div>}

      {groups.map((g) => (
        <section key={g.key} className={`mem-group exp-group ${g.key}`} data-group={g.key}>
          <h3 className="mem-group-head">
            {GROUP_ICON[g.key]}
            <span>{t(g.title)}</span>
            <span className="mem-count">{g.items.length}</span>
            <span className="faint xsmall mem-group-hint">{t(g.hint)}</span>
          </h3>
          <ul className="mem-list">{g.items.map(row)}</ul>
        </section>
      ))}

      {!!data.tombstones.length && (
        <section className="mem-group exp-tombs" data-group="deleted">
          <h3 className="mem-group-head">
            <Trash2 size={13} />
            <span>{t('Deleted')}</span>
            <span className="mem-count">{data.tombstones.length}</span>
            <span className="faint xsmall mem-group-hint">{t('The agent won’t propose these again.')}</span>
          </h3>
          <ul className="mem-list">
            {data.tombstones.map((tb) => {
              const why = tombstoneWhy(tb)
              const ed = tombEdit?.id === tb.id ? tombEdit : undefined
              const save = (text: string | undefined) => {
                void run(() => client.setExperienceTombstoneReason(tb.id, text ?? null), tombstoneReasonNote(tb.kind, text)).then((ok) => ok && setTombEdit(undefined))
              }
              return (
                <li key={tb.id} className={`exp-item tomb ${ed ? 'editing' : ''}`} data-id={tb.id}>
                  <span className={`exp-kind ${tb.kind}`}>{t(REFINE_KIND_LABEL[tb.kind])}</span>
                  <div className="exp-main">
                    <span className="exp-title">{tb.title}</span>
                    <div className="exp-meta faint xsmall">
                      <span>{scopeLabel(tb)}</span>
                      <span aria-hidden>·</span>
                      <span title={new Date(tb.deletedAt).toLocaleString()}>{t('deleted {when}', { when: relTime(tb.deletedAt) })}</span>
                    </div>
                    {!ed && (
                      <div className={`exp-why exp-tomb-why ${why.by}`} data-by={why.by}>
                        {why.by === 'agent' ? <ShieldAlert size={11} /> : <MessageSquareQuote size={11} />}
                        <span className="exp-why-text">{why.text}</span>
                        {why.toldAgent && (
                          <span className="exp-why-told" title={t('Listed in the agent’s instructions as a lesson not to follow, so it doesn’t bring it back.')}>
                            <CircleSlash size={10} /> {t('The agent is told not to follow it')}
                          </span>
                        )}
                        <button
                          className="link-btn xsmall exp-tomb-reason-btn"
                          disabled={busy}
                          onClick={() => {
                            setError(undefined)
                            setTombEdit({ id: tb.id, text: why.by === 'user' ? (tb.reason ?? '') : '' })
                          }}
                        >
                          {why.by === 'none' ? <MessageSquareQuote size={11} /> : <PencilLine size={11} />} {why.action}
                        </button>
                      </div>
                    )}
                    {ed && (
                      <form
                        className="exp-reason exp-tomb-reason"
                        onSubmit={(x) => {
                          x.preventDefault()
                          save(retireReason(ed.text))
                        }}
                      >
                        <label className="exp-reason-label" htmlFor={`exp-treason-${tb.id}`}>
                          {t('Why was it deleted?')}
                        </label>
                        <input
                          id={`exp-treason-${tb.id}`}
                          value={ed.text}
                          maxLength={RETIRE_REASON_MAX}
                          placeholder={t('e.g. our API returns snake_case now')}
                          autoFocus
                          onChange={(x) => setTombEdit({ id: tb.id, text: x.target.value })}
                          onKeyDown={(x) => {
                            if (x.key === 'Escape') {
                              x.preventDefault()
                              x.stopPropagation()
                              setTombEdit(undefined)
                            }
                          }}
                        />
                        <span className="faint xsmall exp-reason-hint">{tb.kind === 'rule' ? t('Up to 5 deleted or retired rules with a reason are listed for the agent as “do not follow”.') : t('Kept with the deleted lesson.')}</span>
                        <span className="grow" />
                        {tb.reason && (
                          <button type="button" className="btn sm ghost exp-tomb-clear" disabled={busy} onClick={() => save(undefined)}>
                            <X size={12} /> {t('Remove reason')}
                          </button>
                        )}
                        <button type="button" className="btn sm" onClick={() => setTombEdit(undefined)}>
                          {t('Cancel')}
                        </button>
                        <button type="submit" className="btn sm primary" disabled={busy || !retireReason(ed.text)}>
                          <Check size={12} /> {t('Save reason')}
                        </button>
                      </form>
                    )}
                  </div>
                  <span className="exp-actions">
                    <button className="btn sm" disabled={busy} onClick={() => void run(() => client.restoreExperience(tb.id), t('Restored (not in use until you approve it again).'))}>
                      <RotateCcw size={12} /> {t('Restore')}
                    </button>
                    <button className="icon-btn sm danger" title={t('Forget: the agent may propose it again')} aria-label={t('Forget deleted lesson')} disabled={busy} onClick={() => void run(() => client.forgetExperienceTombstone(tb.id), t('Forgotten. The agent may propose it again.'))}>
                      <Trash2 size={13} />
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <div className="rm-foot faint xsmall">
        {tj('Stored in {file}. Every change is in a lesson’s history and Undo reverts your last one. Lessons that look like secrets are refused; sub-agents never get them.', { file: <span className="mono">{file}</span> })}
      </div>
    </div>
  )
}

type ImportState = { name: string; text: string; into: boolean; approve: boolean; report?: ExperienceImportResponse; error?: string }

const statusWord = (s: 'candidate' | 'active' | 'retired') => (s === 'active' ? t('in use') : s === 'retired' ? t('retired') : t('collecting evidence'))

/** Export ▾ — in use / in use in this folder / everything, each with its count */
function ExportMenu({ choices, onPick, onClose }: { choices: ExperienceExportChoice[]; onPick(p: ExperienceExportPick): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus()
    const down = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', down)
    return () => window.removeEventListener('pointerdown', down)
  }, [onClose])
  return (
    <div
      ref={ref}
      className="mem-export-menu exp-export-menu pop-in"
      role="menu"
      aria-label={t('Export lessons')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
          return
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const bs = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])]
        const i = bs.indexOf(document.activeElement as HTMLButtonElement)
        bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length]?.focus()
      }}
    >
      {choices.map((c) => (
        <button key={c.pick} type="button" role="menuitem" className="mem-export-item" data-pick={c.pick} disabled={!c.n} onClick={() => onPick(c.pick)}>
          <span className="mem-export-icon">{c.pick === 'here' ? <FolderGit2 size={14} /> : c.pick === 'all' ? <Inbox size={14} /> : <BookOpenCheck size={14} />}</span>
          <span className="mem-export-text">
            <span className="mem-export-title">
              {c.title} <span className="mem-filter-n">{c.n}</span>
            </span>
            <span className="faint xsmall">{c.sub}</span>
          </span>
        </button>
      ))}
      <div className="exp-export-foot faint xsmall">{t('Only kind, title, text, skill name, place and run counts go out. Evidence notes and chat ids stay here.')}</div>
    </div>
  )
}

/** what an import would add (dry run), with the approve choice and the folder switch */
function ImportPreview({ imp, busy, minRuns, project, onChange, onApprove, onCancel, onImport }: {
  imp: ImportState
  busy: boolean
  minRuns: number
  project: string
  onChange(next: ImportState): void
  onApprove(v: boolean): void
  onCancel(): void
  onImport(): void
}) {
  const r = imp.report
  const sum = r && experienceImportSummary(r, imp.approve)
  const noFolder = r ? noFolderCount(r) : 0
  return (
    <section className="mem-import exp-import" aria-label={t('Import lessons')} data-testid="exp-import">
      <div className="mem-import-head">
        <Upload size={14} />
        <strong>{t('Import from {file}', { file: imp.name })}</strong>
        {r && <span className="faint xsmall">{experienceImportFormatLabel(r.format)}</span>}
        <span className="grow" />
        <button className="icon-btn sm" aria-label={t('Cancel')} onClick={onCancel}>
          <X size={13} />
        </button>
      </div>
      {imp.error && (
        <div className="ag-error" role="alert">
          <CircleAlert size={13} /> {imp.error}
        </div>
      )}
      {!r && !imp.error && (
        <div className="faint small">
          <Spinner /> {t('Reading the file…')}
        </div>
      )}
      {r && sum && (
        <>
          <div className="mem-import-sum">
            <span className="mem-import-title">{sum.title}</span>
            <span className="faint xsmall">{sum.parts.join(' · ')}</span>
          </div>
          {!!r.added.length && (
            <ul className="mem-import-list">
              {r.added.slice(0, 8).map((e) => {
                const runs = e.imported?.runs ?? 0
                const ready = runs >= minRuns
                return (
                  <li key={e.id} data-title={e.title} className={ready ? 'ready' : ''}>
                    <span className={`exp-kind ${e.kind}`}>{t(REFINE_KIND_LABEL[e.kind])}</span>
                    <span className="mem-import-text" title={e.text}>
                      {e.title}
                    </span>
                    <span className={`mem-import-scope ${e.scope}`}>
                      {e.scope === 'project' ? <FolderGit2 size={10} /> : <Globe size={10} />} {e.scope === 'project' ? folderName(e.project) || t('This project') : t('Everywhere')}
                    </span>
                    <span className={`exp-import-runs ${ready ? 'ready' : ''}`}>
                      {ready ? <Sparkles size={10} /> : null} {importedRunsLabel(runs, minRuns)}
                    </span>
                  </li>
                )
              })}
              {r.added.length > 8 && <li className="faint xsmall">{t('…and {n} more', { n: r.added.length - 8 })}</li>}
            </ul>
          )}
          {!!r.skipped.length && (
            <ul className="mem-import-skipped">
              {r.skipped.slice(0, 6).map((x) => (
                <li key={x.at + x.code} className="xsmall" data-code={x.code}>
                  <CircleAlert size={11} /> <span className="mem-import-text">{x.title}</span> <span className="faint">— {experienceSkipReason(x.code)}</span>
                </li>
              ))}
              {r.skipped.length > 6 && <li className="faint xsmall">{t('…and {n} more', { n: r.skipped.length - 6 })}</li>}
            </ul>
          )}
          {project && (noFolder > 0 || imp.into) && (
            <label className="exp-import-into xsmall">
              <input type="checkbox" checked={imp.into} disabled={busy} onChange={(x) => onChange({ ...imp, into: x.target.checked })} />
              <span>{imp.into ? t('Project lessons go into {name}', { name: project }) : tn(noFolder, 'Put {n} project lesson whose folder isn’t here into {name}', 'Put {n} project lessons whose folder isn’t here into {name}', { name: project })}</span>
            </label>
          )}
          {!!r.added.length && (
            <div className="mem-scope exp-import-approve" role="radiogroup" aria-label={t('After adding')}>
              <button type="button" role="radio" aria-checked={!imp.approve || !r.ready} data-approve="review" className={!imp.approve || !r.ready ? 'on' : ''} disabled={busy} onClick={() => onApprove(false)}>
                <GraduationCap size={12} /> {t('Review them first')}
              </button>
              <button type="button" role="radio" aria-checked={imp.approve && !!r.ready} data-approve="ready" className={imp.approve && r.ready ? 'on' : ''} disabled={busy || !r.ready} title={r.ready ? undefined : t('None held in {n} runs where it came from', { n: minRuns })} onClick={() => onApprove(true)}>
                <Sparkles size={12} /> {tn(r.ready, 'Approve the ready one ({n})', 'Approve the ready ones ({n})')}
              </button>
            </div>
          )}
          <div className="mem-add-row">
            <span className="faint xsmall exp-import-hint">
              {imp.approve && r.ready ? t('Ready ones are used from the next message; the rest wait for you.') : t('They arrive as lessons to review; nothing is used until you approve it.')}
            </span>
            <span className="grow" />
            <span className="faint xsmall">{t('{n} of {max} after import', { n: r.total, max: r.max })}</span>
            <button className="btn sm" onClick={onCancel}>
              {t('Cancel')}
            </button>
            <button className="btn sm primary exp-import-go" disabled={busy || !sum.canImport} onClick={onImport}>
              {sum.action}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

/** End-of-turn chip: what the turn taught, with Approve once a lesson is ready. */
export function ExperienceNote({ items, data, onApprove, onOpen }: { items: ExperienceRecordedItem[]; data?: ExperienceResponse; onApprove(id: string): Promise<void>; onOpen(): void }) {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const lines = recordedLines(items, data?.minRuns ?? 2, data)
  const approved = lines.length > 0 && lines.every((l) => l.tone === 'approved')
  return (
    <div className={`exp-note ${approved ? 'approved' : ''}`} role="status">
      <span className="exp-note-icon">
        <GraduationCap size={14} />
      </span>
      <div className="exp-note-body">
        {lines.map((l) => (
          <div key={l.id} className={`exp-note-line ${l.tone}`} data-id={l.id}>
            <span className="exp-note-title">{l.title}</span>
            <span className={`exp-note-tag ${l.tone}`}>{l.label}</span>
            {l.canApprove && (
              <button
                className="btn sm primary exp-approve"
                disabled={!!busy}
                onClick={() => {
                  setBusy(l.id)
                  setError(undefined)
                  onApprove(l.id)
                    .catch((e: any) => setError(serverError(e?.message ?? String(e))))
                    .finally(() => setBusy(undefined))
                }}
              >
                {busy === l.id ? <Spinner /> : <Check size={12} />} {t('Approve')}
              </button>
            )}
          </div>
        ))}
        {error && (
          <div className="ag-error xsmall" role="alert">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>
      <button className="link-btn xsmall exp-note-open" onClick={onOpen}>
        {t('Review lessons')}
      </button>
    </div>
  )
}

/** the chat row when this turn retired lessons automatically — why, Undo, and a link to the lessons. */
export function ExperienceRetiredNote({ items, data, onUndo, onOpen }: { items: ExperienceRetiredItem[]; data?: ExperienceResponse; onUndo(id: string): Promise<void>; onOpen(): void }) {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const lines = retiredLines(items, data)
  const back = lines.length > 0 && lines.every((l) => l.state !== 'retired')
  return (
    <div className={`exp-note exp-retired-note ${back ? 'back' : ''}`} role="status">
      <span className="exp-note-icon">
        <MessageSquareWarning size={14} />
      </span>
      <div className="exp-note-body">
        <div className="exp-retired-head">{tn(lines.length, 'Lesson retired: chats that used it kept getting stuck', 'Lessons retired: chats that used them kept getting stuck')}</div>
        {lines.map((l) => (
          <div key={l.id} className={`exp-note-line ${l.state}`} data-id={l.id} data-state={l.state}>
            <span className="exp-note-title">{l.title}</span>
            <span className={`exp-note-tag ${l.state === 'retired' ? 'gone' : l.state === 'back' ? 'approved' : 'gone'}`}>{l.state === 'back' ? t('Back in use') : l.state === 'gone' ? t('lesson deleted') : l.label}</span>
            {l.canUndo && (
              <button
                className="btn sm exp-retired-undo"
                disabled={!!busy}
                title={t('Use it again (undo the automatic retire)')}
                onClick={() => {
                  setBusy(l.id)
                  setError(undefined)
                  onUndo(l.id)
                    .catch((e: any) => setError(serverError(e?.message ?? String(e))))
                    .finally(() => setBusy(undefined))
                }}
              >
                {busy === l.id ? <Spinner /> : <Undo2 size={12} />} {t('Undo')}
              </button>
            )}
          </div>
        ))}
        {!back && <div className="faint xsmall exp-retired-foot">{t('It isn’t used from the next message, and the agent is told why. Turn this off under Experience.')}</div>}
        {error && (
          <div className="ag-error xsmall" role="alert">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>
      <button className="link-btn xsmall exp-note-open" onClick={onOpen}>
        {t('Review lessons')}
      </button>
    </div>
  )
}

/** the chat row when the lessons in this chat's prompt changed while the agent worked (from another window,
 *  the terminal, or an automatic retire elsewhere) — the agent follows the new set from its next step. */
export function ExperienceRefreshedNote({ items, data, onUndo, onOpen }: { items: ExperienceRefreshedItem[]; data?: ExperienceResponse; onUndo(id: string): Promise<void>; onOpen(): void }) {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const lines = refreshedLines(items, data)
  return (
    <div className="exp-note exp-refreshed-note" role="status">
      <span className="exp-note-icon">
        <RefreshCw size={14} />
      </span>
      <div className="exp-note-body">
        <div className="exp-retired-head">{refreshedHead(lines.length)}</div>
        {lines.map((l) => (
          <div key={l.id} className={`exp-note-line ${l.tone}`} data-id={l.id} data-change={l.change}>
            <span className="exp-note-title">{l.title}</span>
            <span className={`exp-note-tag ${l.tone === 'on' ? 'approved' : l.tone}`}>{l.label}</span>
            {l.canUndo && (
              <button
                className="btn sm exp-retired-undo"
                disabled={!!busy}
                title={t('Use it again (undo the retire)')}
                onClick={() => {
                  setBusy(l.id)
                  setError(undefined)
                  onUndo(l.id)
                    .catch((e: any) => setError(serverError(e?.message ?? String(e))))
                    .finally(() => setBusy(undefined))
                }}
              >
                {busy === l.id ? <Spinner /> : <Undo2 size={12} />} {t('Undo')}
              </button>
            )}
          </div>
        ))}
        <div className="faint xsmall exp-retired-foot">{t('The agent switched to your lessons as they are now from its next step; it didn’t wait for the next message.')}</div>
        {error && (
          <div className="ag-error xsmall" role="alert">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>
      <button className="link-btn xsmall exp-note-open" onClick={onOpen}>
        {t('Review lessons')}
      </button>
    </div>
  )
}
