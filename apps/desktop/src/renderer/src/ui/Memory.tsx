// BL-082: Settings → Memory & instructions. What the agent remembers across chats (review, edit, forget, add),
// the memory switches (everywhere / this chat) and the custom instructions every chat gets (~/.ode/AGENTS.md).
import type { AgentClient } from '@ode/client'
import type { ExperienceResponse, MemoryCandidateEntry, MemoryEntry, MemoryImportResponse, MemoryResponse, MemoryTagChangeResponse, MemoryUndoSummary } from '@ode/server'
import type { MemoryRefreshedItem, MemorySuggestedItem } from '@ode/client'
import { ArrowLeftRight, UserRound, Brain, Check, Code, MessageCircle, ChevronDown, CircleAlert, Eraser, ListFilter, Lock, Download, Eye, EyeOff, FileJson, FileText, Hash, History, Undo2, FolderGit2, Globe, GraduationCap, Lightbulb, PencilLine, Pin, PinOff, Plus, RefreshCw, Search, Settings2, Sparkles, Trash2, Upload, User, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { relTime } from '../lib/dates'
import { learningSwitchedDetail, learningSwitchedFoot, learningSwitchedHead, learningSwitchedState, switchedPart, switchTimingNote, type LearningSwitchedItem } from '../lib/learning-switch'
import { memoryRefreshedFoot, memoryRefreshedHead, memoryRefreshedLines, memoryLastTouched, MEMORY_CLEAR_AGES, memoryClearAgeCounts, memoryClearAgeLabel, memoryIdleLabel, memoryClearChoices, memoryClearSummary, memoryClearTargets, memoryRestoreNote, type MemoryClearWhich, memoryTagFilterPref, setMemoryTagFilterPref, tagChangeNote, tagPlanText, tagRenamePlan, addTagInput, applyTagFilter, MEMORY_TAG_MAX, memoryTagCounts, sameTags, tagSuggestions, applyMemoryFilter, candidateMeta, importFormatLabel, importProfileText, importSkipReason, importSummary, PROFILE_IMPORT_CHOICES, type ProfileImportChoice, MEMORY_IMPORT_ACCEPT, MEMORY_IMPORT_MAX_BYTES, type MemoryImportScope, filterMemories, folderName, groupMemories, instructionsState, MEMORY_FILTERS, memoryExportName, memoryFilterCounts, memoryFilterLabel, memoryFilterShown, MEMORY_SPACE_CHOICES, memorySpaceBody, memorySpaceHint, memorySpaceLabel, memorySpaceOf, sessionLessonsNote, sessionSwitchNote, sourceLabel, suggestionState, type MemoryFilter, type MemoryGroupKey } from '../lib/memory'
import { workspacePath } from '../lib/sandbox'
import { ExperiencePanel } from './Experience'
import { ProfilePanel } from './MemoryProfile'
import { PastChatsPreview } from './PastChatsPreview'
import { MemorySessionDiff } from './MemorySessionDiff'
import { readyCount } from '../lib/experience'
import { Spinner } from './Tool'
import { t, tn } from '../i18n'
import { tj } from '../i18n/react'
import { serverError } from '../lib/core-text'

export type MemoryTab = 'memories' | 'profile' | 'instructions' | 'experience'

type Props = {
  client: AgentClient
  cwd: string
  home?: string
  tab?: MemoryTab
  /** the open chat: its memory switch (unset = no chat open) */
  session?: { id?: string; memory?: boolean; memoryOverride?: boolean; busy: boolean; learningPending?: boolean; keptOut?: string; experience?: boolean; experienceOverride?: boolean; experienceBlockedByMemory?: boolean }
  onSessionMemory?: (v: boolean | null) => Promise<void>
  /** BL-191: this chat's lessons switch (null = follow the setting) */
  onSessionLessons?: (v: boolean | null) => Promise<void>
  /** BL-185: keep a chat out of past chats / let it back in (the app also updates its list); unset = the page calls the server itself */
  onKeepOut?: (id: string, keep: boolean) => Promise<void>
  /** the page loaded or saved: keep the composer chip in step */
  onChange?: (r: MemoryResponse) => void
  /** BL-083b: the experience store as last seen (tab badge) and its changes */
  experience?: ExperienceResponse
  onExperienceChange?: (r: ExperienceResponse) => void
  /** BL-189: open an earlier chat from a past-chat card (the app closes this page); unset = no Open button */
  onOpenSession?: (id: string) => void
  onClose(): void
}

const GROUP_ICON: Record<MemoryGroupKey, React.ReactNode> = {
  project: <FolderGit2 size={13} />,
  user: <Globe size={13} />,
  other: <FolderGit2 size={13} />,
}

export function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange(v: boolean): void }) {
  return (
    <label className="xa-switch" title={label}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="xa-track" aria-hidden>
        <span className="xa-thumb" />
      </span>
    </label>
  )
}

/** BL-MODE-7: which kinds of chat a user-wide memory reaches (life memory = Assistant only) */
function SpacePick({ m, busy, onPick, onClose }: { m: MemoryEntry; busy: boolean; onPick(c: 'both' | 'assistant' | 'coding'): void; onClose(): void }) {
  const cur = memorySpaceOf(m)
  return (
    <div className="mem-space-pick">
      <div className="mem-space-row">
        <span className="faint xsmall mem-space-label">{t('Used in')}</span>
        <div className="mem-scope" role="radiogroup" aria-label={t('Used in')}>
          {MEMORY_SPACE_CHOICES.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={cur === c} data-space={c} className={cur === c ? 'on' : ''} disabled={busy} onClick={() => (c === cur ? onClose() : onPick(c))}>
              {c === 'assistant' ? <MessageCircle size={12} /> : c === 'coding' ? <Code size={12} /> : <Globe size={12} />} {memorySpaceLabel(c)}
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn sm" title={t('Close')} aria-label={t('Close')} onClick={onClose}>
          <X size={12} />
        </button>
      </div>
      <div className="faint xsmall">{memorySpaceHint(cur)}</div>
    </div>
  )
}

function ScopePick({ value, onChange, canProject, project }: { value: 'user' | 'project'; onChange(v: 'user' | 'project'): void; canProject: boolean; project: string }) {
  return (
    <div className="mem-scope" role="radiogroup" aria-label={t('Where it applies')}>
      <button type="button" role="radio" aria-checked={value === 'user'} data-scope="user" className={value === 'user' ? 'on' : ''} onClick={() => onChange('user')}>
        <Globe size={12} /> {t('Everywhere')}
      </button>
      <button type="button" role="radio" aria-checked={value === 'project'} data-scope="project" className={value === 'project' ? 'on' : ''} disabled={!canProject} onClick={() => onChange('project')} title={canProject ? undefined : t('Open a folder first')}>
        <FolderGit2 size={12} /> {project ? t('Only {name}', { name: project }) : t('This project')}
      </button>
    </div>
  )
}

/** BL-166: what an import would add (nothing is saved until "Add N memories") */
function ImportPreview({ imp, busy, canProject, project, onScope, onProfile, onCancel, onImport }: {
  imp: { name: string; scope: MemoryImportScope; profile?: ProfileImportChoice; report?: MemoryImportResponse; error?: string }
  busy: boolean
  canProject: boolean
  project: string
  onScope(v: MemoryImportScope): void
  onProfile(v: ProfileImportChoice): void
  onCancel(): void
  onImport(): void
}) {
  const r = imp.report
  const sum = r && importSummary(r)
  const prof = r && importProfileText(r.profile)
  const scopes: Array<[MemoryImportScope, string]> = [['file', t('As in the file')], ['user', t('Everywhere')], ['project', project ? t('Only {name}', { name: project }) : t('This project')]]
  return (
    <section className="mem-import" aria-label={t('Import memories')} data-testid="mem-import">
      <div className="mem-import-head">
        <Upload size={14} />
        <strong>{t('Import from {file}', { file: imp.name })}</strong>
        {r && <span className="faint xsmall">{importFormatLabel(r.format)}</span>}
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
              {r.added.slice(0, 8).map((m) => (
                <li key={m.id}>
                  {m.pinned && <Pin size={11} className="mem-import-pin" />}
                  <span className="mem-import-text">{m.text}</span>
                  <span className={`mem-import-scope ${m.scope}`}>{m.scope === 'project' ? <FolderGit2 size={10} /> : <Globe size={10} />} {m.scope === 'project' ? folderName(m.project) || t('This project') : t('Everywhere')}</span>
                  {!!m.tags?.length && <span className="faint xsmall">{m.tags.map((x) => '#' + x).join(' ')}</span>}
                </li>
              ))}
              {r.added.length > 8 && <li className="faint xsmall">{t('…and {n} more', { n: r.added.length - 8 })}</li>}
            </ul>
          )}
          {prof && (
            <div className={`mem-import-profile ${prof.tone}`} data-testid="mem-import-profile">
              <User size={12} />
              <span className="mem-import-profile-text">
                <strong>{t('Your profile')}</strong> — {prof.text}
              </span>
              <span className="grow" />
              <div className="mem-scope" role="radiogroup" aria-label={t('Your profile')}>
                {PROFILE_IMPORT_CHOICES.map(([v, label]) => (
                  <button key={v} type="button" role="radio" aria-checked={(imp.profile ?? 'merge') === v} data-profile={v} className={(imp.profile ?? 'merge') === v ? 'on' : ''} disabled={busy} onClick={() => onProfile(v)}>
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!!r.skipped.length && (
            <ul className="mem-import-skipped">
              {r.skipped.slice(0, 5).map((s) => (
                <li key={s.at + s.code} className="xsmall">
                  <CircleAlert size={11} /> <span className="faint">{t('Line {n}', { n: s.at })}</span> <span className="mem-import-text">{s.text}</span> <span className="faint">— {importSkipReason(s.code)}</span>
                </li>
              ))}
              {r.skipped.length > 5 && <li className="faint xsmall">{t('…and {n} more', { n: r.skipped.length - 5 })}</li>}
            </ul>
          )}
          <div className="mem-add-row">
            <div className="mem-scope" role="radiogroup" aria-label={t('Where they apply')}>
              {scopes.map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={imp.scope === v} data-scope={v} className={imp.scope === v ? 'on' : ''} disabled={busy || (v === 'project' && !canProject)} onClick={() => onScope(v)}>
                  {v === 'user' ? <Globe size={12} /> : v === 'project' ? <FolderGit2 size={12} /> : <FileText size={12} />} {label}
                </button>
              ))}
            </div>
            <span className="grow" />
            <span className="faint xsmall">{t('{n} of {max} after import', { n: r.total, max: r.max })}</span>
            <button className="btn sm" onClick={onCancel}>
              {t('Cancel')}
            </button>
            <button className="btn sm primary mem-import-go" disabled={busy || !sum.canImport} onClick={onImport}>
              {sum.action}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

type TagEdit = { id: string; tags: string[]; input: string; error?: string }

/** BL-167: edit one memory's tags: chips with ×, a box (Enter or comma adds, Backspace removes the last), tags used elsewhere one click away */
function TagEditor({ te, all, busy, onChange, onCancel, onSave }: { te: TagEdit; all: Array<{ tag: string }>; busy: boolean; onChange(te: TagEdit): void; onCancel(): void; onSave(): void }) {
  const sugg = tagSuggestions(all, te.tags, te.input)
  const commit = () => {
    const r = addTagInput(te.tags, te.input)
    onChange(r.error ? { ...te, error: r.error } : { ...te, tags: r.tags, input: '', error: undefined })
  }
  return (
    <div className="mem-tag-edit" role="group" aria-label={t('Tags')}>
      <div className="mem-tag-box" onPointerDown={(e) => e.target === e.currentTarget && (e.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus()}>
        <Hash size={12} className="faint" aria-hidden />
        {te.tags.map((x) => (
          <span key={x} className="mem-tag-chip" data-tag={x}>
            {x}
            <button type="button" aria-label={t('Remove tag {tag}', { tag: x })} title={t('Remove')} disabled={busy} onClick={() => onChange({ ...te, tags: te.tags.filter((y) => y !== x), error: undefined })}>
              <X size={10} />
            </button>
          </span>
        ))}
        <input
          autoFocus
          value={te.input}
          disabled={busy}
          maxLength={80}
          placeholder={te.tags.length ? t('Add another') : t('Add a tag, e.g. tooling')}
          aria-label={t('New tag')}
          onChange={(e) => onChange({ ...te, input: e.target.value, error: undefined })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
              e.preventDefault()
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') onSave()
              else if (te.input.trim()) commit()
              else if (e.key === 'Enter') onSave()
            } else if (e.key === 'Backspace' && !te.input && te.tags.length) onChange({ ...te, tags: te.tags.slice(0, -1), error: undefined })
            else if (e.key === 'Escape') {
              e.preventDefault()
              onCancel()
            }
          }}
        />
      </div>
      {!!sugg.length && te.tags.length < MEMORY_TAG_MAX && (
        <div className="mem-tag-suggest">
          <span className="faint xsmall">{t('Used on other memories:')}</span>
          {sugg.map((x) => (
            <button key={x} type="button" data-tag={x} disabled={busy} onClick={() => onChange({ ...te, tags: [...te.tags, x], input: '', error: undefined })}>
              <Plus size={10} /> {x}
            </button>
          ))}
        </div>
      )}
      {te.error && (
        <div className="ag-error xsmall" role="alert">
          <CircleAlert size={12} /> {te.error}
        </div>
      )}
      <div className="mem-edit-actions">
        <span className="faint xsmall">{t('{n} of {max} tags · Enter adds, Backspace removes the last', { n: te.tags.length, max: MEMORY_TAG_MAX })}</span>
        <span className="grow" />
        <button className="btn sm" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button className="btn sm primary mem-tag-save" disabled={busy} onClick={onSave}>
          {t('Save tags')}
        </button>
      </div>
    </div>
  )
}

/** BL-167: Export ▾ → a JSON file (backup / import again) or Markdown notes (readable, also re-importable) */
function ExportMenu({ canJson, canMd, onPick, onClose }: { canJson: boolean; canMd: boolean; onPick(k: 'json' | 'md'): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus()
    const down = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', down)
    return () => window.removeEventListener('pointerdown', down)
  }, [onClose])
  const items: Array<{ k: 'json' | 'md'; icon: React.ReactNode; title: string; sub: string; on: boolean }> = [
    { k: 'json', icon: <FileJson size={14} />, title: t('JSON file'), sub: t('Every memory and suggestion, for a backup or to import again'), on: canJson },
    { k: 'md', icon: <FileText size={14} />, title: t('Markdown notes'), sub: t('A readable list by where each applies; it can be imported again'), on: canMd },
  ]
  return (
    <div
      ref={ref}
      className="mem-export-menu pop-in"
      role="menu"
      aria-label={t('Export memories')}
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
      {items.map((it) => (
        <button key={it.k} type="button" role="menuitem" className={`mem-export-item mem-export-${it.k}`} disabled={!it.on} onClick={() => onPick(it.k)}>
          <span className="mem-export-icon">{it.icon}</span>
          <span className="mem-export-text">
            <span className="mem-export-title">{it.title}</span>
            <span className="faint xsmall">{it.sub}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

type TagMgr = { renaming?: { tag: string; input: string }; removing?: string; error?: string }

/** BL-173: every tag with its count; rename (or merge into a tag in use) or remove it on every memory at once */
function TagManager({ tags, items, mgr, busy, onChange, onRename, onRemove, onDone }: { tags: Array<{ tag: string; n: number }>; items: MemoryEntry[]; mgr: TagMgr; busy: boolean; onChange(m: TagMgr): void; onRename(from: string, to: string, merge: boolean): void; onRemove(tag: string): void; onDone(): void }) {
  const plan = mgr.renaming ? tagRenamePlan(items, mgr.renaming.tag, mgr.renaming.input) : undefined
  const canSave = !!plan && (plan.kind === 'rename' || plan.kind === 'merge')
  const save = () => plan && canSave && onRename(plan.from, plan.to, plan.kind === 'merge')
  return (
    <section className="mem-tagmgr" aria-label={t('Manage tags')}>
      <div className="mem-tagmgr-head">
        <Hash size={13} />
        <span className="mem-tagmgr-title">{t('Manage tags')}</span>
        <span className="mem-count">{tags.length}</span>
        <span className="faint xsmall mem-tagmgr-hint">{t('Changes apply to every memory, in every project.')}</span>
        <span className="grow" />
        <button type="button" className="btn sm mem-tagmgr-done" onClick={onDone}>
          {t('Done')}
        </button>
      </div>
      <ul className="mem-tagmgr-list">
        {tags.map(({ tag, n }) => {
          const ren = mgr.renaming?.tag === tag ? mgr.renaming : undefined
          const rem = mgr.removing === tag
          return (
            <li key={tag} className={`mem-tagmgr-row ${ren ? 'editing' : ''} ${rem ? 'removing' : ''}`} data-tag={tag}>
              <div className="mem-tagmgr-line">
                <span className="mem-tagmgr-name">
                  <span className="mem-tagmgr-hash">#</span>
                  {tag}
                </span>
                <span className="faint xsmall mem-tagmgr-n">{tn(n, '{n} memory', '{n} memories')}</span>
                <span className="grow" />
                {!ren && !rem && (
                  <>
                    <button type="button" className="icon-btn sm mem-tagmgr-rename" title={t('Rename or merge #{tag}', { tag })} aria-label={t('Rename #{tag}', { tag })} disabled={busy} onClick={() => onChange({ renaming: { tag, input: tag } })}>
                      <PencilLine size={13} />
                    </button>
                    <button type="button" className="icon-btn sm danger mem-tagmgr-remove" title={t('Remove #{tag} from every memory', { tag })} aria-label={t('Remove #{tag}', { tag })} disabled={busy} onClick={() => onChange({ removing: tag })}>
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
              {ren && plan && (
                <div className="mem-tagmgr-edit">
                  <div className="mem-tagmgr-input">
                    <span className="mem-tagmgr-hash">#</span>
                    <input
                      autoFocus
                      value={ren.input}
                      maxLength={64}
                      aria-label={t('New name for #{tag}', { tag })}
                      list="mem-tagmgr-names"
                      disabled={busy}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => onChange({ renaming: { tag, input: e.target.value } })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          save()
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          onChange({})
                        }
                      }}
                    />
                    <datalist id="mem-tagmgr-names">
                      {tags.filter((x) => x.tag !== tag).map((x) => (
                        <option key={x.tag} value={x.tag} />
                      ))}
                    </datalist>
                  </div>
                  <div className={`xsmall mem-tagmgr-plan ${plan.kind}`} role={plan.kind === 'error' ? 'alert' : 'status'}>
                    {plan.kind === 'merge' ? <Sparkles size={11} /> : plan.kind === 'error' ? <CircleAlert size={11} /> : null}
                    {tagPlanText(plan)}
                  </div>
                  {mgr.error && (
                    <div className="ag-error" role="alert">
                      <CircleAlert size={13} /> {mgr.error}
                    </div>
                  )}
                  <div className="mem-tagmgr-actions">
                    <span className="faint xsmall">{t('Enter saves · Esc cancels · you can Undo')}</span>
                    <span className="grow" />
                    <button type="button" className="btn sm" disabled={busy} onClick={() => onChange({})}>
                      {t('Cancel')}
                    </button>
                    <button type="button" className="btn sm primary mem-tagmgr-save" disabled={busy || !canSave} onClick={save}>
                      {plan.kind === 'merge' ? t('Merge into #{tag}', { tag: plan.to }) : t('Rename')}
                    </button>
                  </div>
                </div>
              )}
              {rem && (
                <div className="mem-tagmgr-confirm xsmall" role="group">
                  <span>{tn(n, 'Remove #{tag} from {n} memory? The memory itself stays.', 'Remove #{tag} from {n} memories? The memories themselves stay.', { tag })}</span>
                  <span className="grow" />
                  <button type="button" className="btn sm danger mem-tagmgr-remove-yes" disabled={busy} onClick={() => onRemove(tag)}>
                    {t('Remove')}
                  </button>
                  <button type="button" className="btn sm" disabled={busy} onClick={() => onChange({})}>
                    {t('Keep')}
                  </button>
                </div>
              )}
              {rem && mgr.error && (
                <div className="ag-error" role="alert">
                  <CircleAlert size={13} /> {mgr.error}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** BL-175: "Clear…" — which memories to forget (every / Everywhere / this project / shown now), keep pinned, backup first */
interface ClearState {
  which: MemoryClearWhich
  keepPinned: boolean
  /** BL-177: only memories not used or changed for this many days (0/undefined = any time) */
  olderThanDays?: number
  /** BL-177: only memories Recall never returned */
  unused?: boolean
  backup?: string
  error?: string
}
const CLEAR_ICON: Record<MemoryClearWhich, React.ReactNode> = {
  shown: <ListFilter size={14} />,
  all: <Brain size={14} />,
  user: <Globe size={14} />,
  project: <FolderGit2 size={14} />,
}
function ClearPanel({ st, all, shown, cwd, narrowed, busy, onChange, onBackup, onCancel, onForget }: {
  st: ClearState
  all: MemoryEntry[]
  shown: MemoryEntry[]
  cwd?: string
  narrowed: boolean
  busy: boolean
  onChange(s: ClearState): void
  onBackup(): void
  onCancel(): void
  onForget(items: MemoryEntry[]): void
}) {
  const choices = memoryClearChoices(all, shown, { ...(cwd ? { cwd } : {}), narrowed })
  const which = choices.some((c) => c.which === st.which) ? st.which : 'all'
  const filter = { olderThanDays: st.olderThanDays ?? 0, unused: !!st.unused }
  const { items, pinned, skipped } = memoryClearTargets(all, shown, which, st.keepPinned, filter)
  const ageCounts = memoryClearAgeCounts(all, shown, which, { unused: !!st.unused })
  const unusedN = memoryClearTargets(all, shown, which, false, { olderThanDays: filter.olderThanDays, unused: true }).items.length
  const preview = items.slice(0, 4)
  return (
    <section className="mem-clear" aria-label={t('Clear memories')}>
      <div className="mem-clear-head">
        <Eraser size={13} />
        <span className="mem-clear-title">{t('Clear memories')}</span>
        <span className="faint xsmall mem-clear-hint">{t('Pick which ones to forget. You can Undo for 10 seconds.')}</span>
      </div>
      <div className="mem-clear-choices" role="radiogroup" aria-label={t('Which memories')}>
        {choices.map((c) => (
          <button key={c.which} type="button" role="radio" aria-checked={which === c.which} data-which={c.which} className={`mem-clear-choice ${which === c.which ? 'on' : ''}`} disabled={busy} onClick={() => onChange({ ...st, which: c.which, error: undefined })}>
            <span className="mem-clear-choice-icon">{CLEAR_ICON[c.which]}</span>
            <span className="mem-clear-choice-text">
              <span className="mem-clear-choice-label">
                {c.label} <span className="mem-filter-n">{c.n}</span>
              </span>
              <span className="faint xsmall">{c.hint}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="mem-clear-filters">
        <div className="mem-clear-age" role="radiogroup" aria-label={t('Not used or changed for')}>
          <span className="faint xsmall mem-clear-age-label">
            <History size={12} /> {t('Not used or changed for')}
          </span>
          {MEMORY_CLEAR_AGES.map((d) => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={filter.olderThanDays === d}
              data-days={d}
              className={`mem-clear-age-chip xsmall ${filter.olderThanDays === d ? 'on' : ''} ${ageCounts[d] ? '' : 'empty'}`}
              disabled={busy}
              onClick={() => onChange({ ...st, olderThanDays: d, error: undefined })}
            >
              {memoryClearAgeLabel(d)} <span className="mem-filter-n">{ageCounts[d]}</span>
            </button>
          ))}
        </div>
        <label className="mem-clear-unused xsmall" title={t('Memories no chat has recalled yet')}>
          <input type="checkbox" checked={!!st.unused} disabled={busy} onChange={(e) => onChange({ ...st, unused: e.target.checked, error: undefined })} />
          {t('Only never used')} <span className="mem-filter-n">{unusedN}</span>
        </label>
      </div>
      {pinned > 0 && (
        <label className="mem-clear-keep-pinned xsmall">
          <input type="checkbox" checked={st.keepPinned} disabled={busy} onChange={(e) => onChange({ ...st, keepPinned: e.target.checked })} />
          <Pin size={11} /> {tn(pinned, 'Keep the pinned memory', 'Keep pinned memories ({n})')}
        </label>
      )}
      <div className={`mem-clear-sum small ${items.length ? '' : 'none'}`} role="status">
        {memoryClearSummary(items.length, pinned, st.keepPinned, skipped, filter)}
      </div>
      {!!items.length && (
        <ul className="mem-clear-preview">
          {preview.map((m) => (
            <li key={m.id} className="xsmall">
              <Trash2 size={11} />
              <span className="mem-clear-preview-text">{m.text}</span>
              <span className="faint mem-clear-preview-when" title={new Date(memoryLastTouched(m) || Date.parse(m.createdAt)).toLocaleString()}>
                {memoryIdleLabel(m)}
              </span>
            </li>
          ))}
          {items.length > preview.length && <li className="faint xsmall mem-clear-more">{t('and {n} more', { n: items.length - preview.length })}</li>}
        </ul>
      )}
      {st.error && (
        <div className="ag-error" role="alert">
          <CircleAlert size={13} /> {st.error}
        </div>
      )}
      <div className="mem-clear-actions">
        {st.backup ? (
          <span className="xsmall mem-clear-backup-done" title={st.backup}>
            <Check size={12} /> {t('Backup saved')}
          </span>
        ) : (
          <button type="button" className="link-btn xsmall mem-clear-backup" disabled={busy} title={t('Save every memory as a JSON file you can import again')} onClick={onBackup}>
            <Download size={12} /> {t('Save a backup first')}
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn sm mem-clear-cancel" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="button" className="btn sm danger mem-clear-go" disabled={busy || !items.length} onClick={() => onForget(items)}>
          <Trash2 size={12} /> {tn(items.length, 'Forget {n} memory', 'Forget {n} memories')}
        </button>
      </div>
    </section>
  )
}

const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)

export function MemoryPage({ client, cwd, home, tab: initialTab = 'memories', session, onSessionMemory, onSessionLessons, onKeepOut, onChange, experience, onExperienceChange, onOpenSession, onClose }: Props) {
  const [data, setData] = useState<MemoryResponse>()
  const [tab, setTab] = useState<MemoryTab>(initialTab)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [scope, setScope] = useState<'user' | 'project'>('user')
  const [addError, setAddError] = useState<string>()
  const [editing, setEditing] = useState<{ id: string; text: string; error?: string }>()
  const [clear, setClear] = useState<ClearState>()
  const [ins, setIns] = useState<string>()
  const [filter, setFilter] = useState<MemoryFilter>('all')
  const [spaceEdit, setSpaceEdit] = useState<string>()
  const [candEdit, setCandEdit] = useState<{ id: string; text: string; error?: string }>()
  // BL-167: tag filter, tag editor, Export ▾ menu, Undo for Forget
  // BL-173: the tag filter is kept between visits; tag manager; Undo covers tag changes too
  const [tagFilter, setTagFilterState] = useState<string | undefined>(() => memoryTagFilterPref())
  const [tagKept, setTagKept] = useState(() => !!memoryTagFilterPref())
  const setTagFilter = (v: string | undefined) => {
    setTagFilterState(v)
    setTagKept(false)
    setMemoryTagFilterPref(v)
  }
  const [tagMgr, setTagMgr] = useState<TagMgr>()
  const [tagEdit, setTagEdit] = useState<TagEdit>()
  const [exportOpen, setExportOpen] = useState(false)
  const [undo, setUndo] = useState<{ kind: 'forget'; items: MemoryEntry[] } | { kind: 'tags'; text: string; before: MemoryTagChangeResponse['before'] }>()
  const addRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  // BL-166: a picked file's dry run, shown before anything is saved
  const [imp, setImp] = useState<{ name: string; text: string; scope: MemoryImportScope; profile?: ProfileImportChoice; report?: MemoryImportResponse; error?: string }>()
  const project = folderName(cwd)

  const load = useCallback(async () => {
    try {
      const r = await client.memory(cwd || undefined)
      setData(r)
      setIns((cur) => cur ?? r.instructions.text)
      onChange?.(r)
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, cwd, onChange])
  useEffect(() => void load(), [load])
  // BL-352b: facts chats and bots saved on their own that still wait for a look (badge on the Profile & review tab)
  const [toReview, setToReview] = useState(0)
  const loadReview = useCallback(async () => {
    try {
      setToReview((await client.learnedMemories()).pending)
    } catch {
      /* an older server: no badge */
    }
  }, [client])
  useEffect(() => void loadReview(), [loadReview, data])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (exportOpen) setExportOpen(false)
      else if (clear) setClear(undefined)
      else if (tagMgr) setTagMgr(tagMgr.renaming || tagMgr.removing ? {} : undefined)
      else if (tagEdit) setTagEdit(undefined)
      else if (editing) setEditing(undefined)
      else if (imp) setImp(undefined)
      else if (candEdit) setCandEdit(undefined)
      else if (adding) setAdding(false)
      else onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose, editing, adding, candEdit, imp, tagEdit, exportOpen, tagMgr, clear])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(t)
  }, [note])
  useEffect(() => {
    if (adding) addRef.current?.focus()
  }, [adding])
  useEffect(() => {
    if (!undo) return
    const t = setTimeout(() => setUndo(undefined), 10_000)
    return () => clearTimeout(t)
  }, [undo])
  // a tag that no memory carries any more stops filtering
  useEffect(() => {
    if (tagFilter && data && !data.memories.some((m) => m.tags?.includes(tagFilter))) {
      setTagFilterState(undefined)
      setTagKept(false)
      setMemoryTagFilterPref(undefined)
    }
  }, [data, tagFilter])
  // no tags left: nothing to manage
  useEffect(() => {
    if (tagMgr && data && !data.memories.some((m) => m.tags?.length)) setTagMgr(undefined)
  }, [data, tagMgr])

  async function run(f: () => Promise<unknown>, done?: string) {
    setBusy(true)
    setError(undefined)
    try {
      await f()
      if (done) setNote(done)
      await load()
      return true
    } catch (e: any) {
      setError(serverError(e.message))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function add() {
    setBusy(true)
    setAddError(undefined)
    try {
      const r = await client.addMemory({ text: draft, scope, ...(cwd ? { cwd } : {}) })
      setNote(r.duplicate ? t('Already remembered.') : t('Remembered. Chats use it from their next step, even mid-task.'))
      setDraft('')
      setAdding(false)
      await load()
    } catch (e: any) {
      setAddError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function saveEdit() {
    if (!editing) return
    setBusy(true)
    try {
      await client.updateMemory(editing.id, { text: editing.text })
      setEditing(undefined)
      setNote(t('Saved.'))
      await load()
    } catch (e: any) {
      setEditing({ ...editing, error: e.message })
    } finally {
      setBusy(false)
    }
  }

  async function acceptCandidate(c: MemoryCandidateEntry, text?: string) {
    setBusy(true)
    setError(undefined)
    try {
      const r = await client.acceptMemoryCandidate(c.id, { ...(text !== undefined ? { text } : {}), ...(cwd ? { cwd } : {}) })
      setCandEdit(undefined)
      setNote(r.duplicate ? t('Already remembered.') : t('Remembered. Chats use it from their next step, even mid-task.'))
      await load()
    } catch (e: any) {
      if (candEdit?.id === c.id) setCandEdit({ ...candEdit, error: serverError(e.message) })
      else setError(serverError(e.message))
    } finally {
      setBusy(false)
    }
  }

  async function exportAll(kind: 'json' | 'md' = 'json') {
    setError(undefined)
    setExportOpen(false)
    try {
      const saved =
        kind === 'md'
          ? await window.agent.saveFile?.({ name: memoryExportName(new Date(), 'md'), content: (await client.exportMemoriesMarkdown()).markdown, kind: 'markdown' })
          : await window.agent.saveFile?.({ name: memoryExportName(), content: JSON.stringify(await client.exportMemories(), null, 2) + '\n', kind: 'json' })
      if (saved) setNote(t('Exported to {file}', { file: saved }))
      return saved || undefined
    } catch (e: any) {
      setError(serverError(e.message))
      return undefined
    }
  }

  /** BL-175: forget what the Clear panel picked, in one request; Undo puts them all back */
  async function clearSome(items: MemoryEntry[]) {
    if (!items.length) return
    setUndo(undefined)
    setBusy(true)
    try {
      const r = await client.forgetMemories(items.map((m) => m.id))
      setClear(undefined)
      if (r.forgotten.length) setUndo({ kind: 'forget', items: r.forgotten })
      await load()
    } catch (e: any) {
      setClear((c) => c && { ...c, error: serverError(e.message) })
    } finally {
      setBusy(false)
    }
  }

  async function forget(items: MemoryEntry[], f: () => Promise<unknown>) {
    setUndo(undefined)
    if (await run(f)) setUndo({ kind: 'forget', items })
  }

  /** BL-173: rename / merge / remove a tag on every memory; the note offers Undo for 10 s */
  async function changeTag(kind: 'rename' | 'merge' | 'remove', from: string, to = '') {
    setUndo(undefined)
    setBusy(true)
    setError(undefined)
    try {
      const r = kind === 'remove' ? await client.removeMemoryTag(from) : await client.renameMemoryTag(from, to)
      setTagMgr({})
      if (r.changed) setUndo({ kind: 'tags', text: tagChangeNote(kind, from, r.to, r.changed), before: r.before })
      if (tagFilter === from) {
        const next = kind === 'remove' ? undefined : r.to
        setTagFilterState(next)
        setMemoryTagFilterPref(next)
      }
      await load()
    } catch (e: any) {
      setTagMgr((m) => ({ ...(m ?? {}), error: serverError(e.message) }))
    } finally {
      setBusy(false)
    }
  }

  async function undoForget() {
    if (!undo) return
    if (undo.kind === 'tags') {
      const before = undo.before
      setUndo(undefined)
      await run(() => client.restoreMemoryTags(before), t('Tags are back as they were.'))
      return
    }
    const items = undo.items
    setUndo(undefined)
    if (items.length === 1) return void (await run(() => client.restoreMemory(items[0]!), t('Back again.')))
    // BL-175: several (Clear…, Forget all) come back in one request; anything refused is said
    let msg = ''
    await run(async () => {
      msg = memoryRestoreNote(await client.restoreMemories(items))
    })
    setNote(msg)
  }

  async function saveTags() {
    if (!tagEdit) return
    const r = addTagInput(tagEdit.tags, tagEdit.input)
    if (r.error) return setTagEdit({ ...tagEdit, error: r.error })
    const before = data?.memories.find((m) => m.id === tagEdit.id)?.tags
    if (sameTags(before, r.tags)) return setTagEdit(undefined)
    setBusy(true)
    try {
      await client.updateMemory(tagEdit.id, { tags: r.tags })
      setTagEdit(undefined)
      setNote(r.tags.length ? t('Tags saved.') : t('Tags removed.'))
      await load()
    } catch (e: any) {
      setTagEdit({ ...tagEdit, tags: r.tags, input: '', error: serverError(e.message) })
    } finally {
      setBusy(false)
    }
  }

  async function previewImport(name: string, text: string, scope: MemoryImportScope, profile: ProfileImportChoice = 'merge') {
    setImp({ name, text, scope, profile })
    try {
      const report = await client.importMemories({ text, dryRun: true, ...(scope !== 'file' ? { scope } : {}), ...(cwd ? { cwd } : {}), profile })
      setImp({ name, text, scope, profile, report })
    } catch (e: any) {
      setImp({ name, text, scope, profile, error: serverError(e.message) })
    }
  }

  async function pickImport(f: File | undefined) {
    if (!f) return
    setError(undefined)
    if (f.size > MEMORY_IMPORT_MAX_BYTES) {
      setImp({ name: f.name, text: '', scope: 'file', error: t('That file is too big (1 MB at most).') })
      return
    }
    await previewImport(f.name, await f.text(), 'file')
  }

  async function doImport() {
    if (!imp?.report) return
    setBusy(true)
    try {
      const r = await client.importMemories({ text: imp.text, ...(imp.scope !== 'file' ? { scope: imp.scope } : {}), ...(cwd ? { cwd } : {}), profile: imp.profile ?? 'merge' })
      setImp(undefined)
      // BL-352e: say what happened to the profile too
      const prof = r.profile && (r.profile.action === 'set' || r.profile.action === 'merged' || r.profile.action === 'replaced') ? importProfileText(r.profile, false)?.text : undefined
      const added = r.added.length ? tn(r.added.length, 'Added {n} memory. Chats use it from their next step, even mid-task.', 'Added {n} memories. Chats use them from their next step, even mid-task.') : ''
      setNote([added, prof].filter(Boolean).join(' ') || t('Nothing new to add'))
      await load()
    } catch (e: any) {
      setImp({ ...imp, error: serverError(e.message) })
    } finally {
      setBusy(false)
    }
  }

  const max = data?.max.chars ?? 500
  const counts = data ? memoryFilterCounts(data.memories) : undefined
  const tagCounts = data ? memoryTagCounts(data.memories) : []
  const list = data ? applyTagFilter(applyMemoryFilter(filterMemories(data.memories, q), filter), tagFilter) : []
  const autoProjectCount = data?.memories.filter((m) => m.active !== false && m.tags?.includes('auto-project')).length ?? 0
  const candidates = data?.candidates ?? []
  const groups = groupMemories(list, cwd)
  const insState = data && ins !== undefined ? instructionsState(data.instructions.text, ins, data.instructions.max) : undefined
  const file = data && workspacePath(data.file, undefined, home)
  const insFile = data && workspacePath(data.instructions.path, undefined, home)
  const sessionOn = session?.memory ?? data?.enabled ?? true
  // BL-185: kept-out changes made here reload the past-chats counts and list
  const [pastKey, setPastKey] = useState(0)
  const keepOut = async (id: string, keep: boolean) => {
    if (onKeepOut) await onKeepOut(id, keep)
    else await client.keepOutOfPastChats(id, keep)
    setPastKey((k) => k + 1)
  }

  const row = (m: MemoryEntry) => {
    const ed = editing?.id === m.id ? editing : undefined
    const te = tagEdit?.id === m.id ? tagEdit : undefined
    return (
      <li key={m.id} className={`mem-item ${m.active === false ? 'inactive' : ''}`} data-id={m.id}>
        <span className={`mem-src ${m.source}`} title={sourceLabel(m)}>
          {m.source === 'agent' ? <Sparkles size={13} /> : m.source === 'learned' ? <Lightbulb size={13} /> : <User size={13} />}
        </span>
        {ed ? (
          <div className="mem-edit">
            <textarea
              value={ed.text}
              maxLength={max + 50}
              rows={2}
              autoFocus
              onChange={(e) => setEditing({ ...ed, text: e.target.value, error: undefined })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveEdit()
              }}
              aria-label={t('Edit memory')}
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
              <button className="btn sm primary" disabled={busy || !ed.text.trim() || ed.text.trim().length > max} onClick={() => void saveEdit()}>
                {t('Save')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mem-text">
            <div className="mem-body">{m.text}</div>
            <div className="mem-meta faint xsmall">
              {m.pinned && (
                <span className="mem-pin-badge" title={t('Pinned: always in the prompt')}>
                  <Pin size={10} /> {t('Pinned')}
                </span>
              )}
              {m.pinned && <span aria-hidden>·</span>}
              {m.scope === 'user' && m.space && (
                <>
                  <span className={`mem-space-badge ${m.space}`} title={memorySpaceHint(m.space)}>
                    {m.space === 'assistant' ? <MessageCircle size={10} /> : <Code size={10} />} {memorySpaceLabel(m.space)}
                  </span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span>{m.tags?.includes('auto-project') ? t('Automatic project memory') : sourceLabel(m)}</span>
              {!!m.tags?.length && !te && (
                <>
                  <span aria-hidden>·</span>
                  <span className="mem-tags">
                    {m.tags.map((x) => (
                      <button key={x} type="button" className={`mem-tag ${tagFilter === x ? 'on' : ''}`} data-tag={x} aria-pressed={tagFilter === x} title={tagFilter === x ? t('Show every memory again') : t('Show only memories tagged #{tag}', { tag: x })} onClick={() => setTagFilter(tagFilter === x ? undefined : x)}>
                        #{x}
                      </button>
                    ))}
                  </span>
                </>
              )}
              {!!m.uses && (
                <>
                  <span aria-hidden>·</span>
                  <span title={m.lastUsedAt ? new Date(m.lastUsedAt).toLocaleString() : undefined}>{t('recalled {n}×', { n: m.uses })}</span>
                </>
              )}
              <span aria-hidden>·</span>
              <span title={new Date(m.updatedAt ?? m.createdAt).toLocaleString()}>
                {m.updatedAt ? t('edited {when}', { when: relTime(m.updatedAt) }) : relTime(m.createdAt)}
              </span>
              {m.scope === 'project' && m.active === false && m.project && (
                <>
                  <span aria-hidden>·</span>
                  <span className="mono" title={m.project}>
                    {folderName(m.project)}
                  </span>
                </>
              )}
            </div>
            {spaceEdit === m.id && m.scope === 'user' && (
              <SpacePick
                m={m}
                busy={busy}
                onClose={() => setSpaceEdit(undefined)}
                onPick={(c) => void run(() => client.updateMemory(m.id, memorySpaceBody(c)), c === 'assistant' ? t('Now only Assistant chats use it.') : c === 'coding' ? t('Now only Coding chats use it.') : t('Now every chat uses it.')).then(() => setSpaceEdit(undefined))}
              />
            )}
            {te && <TagEditor te={te} all={tagCounts} busy={busy} onChange={setTagEdit} onCancel={() => setTagEdit(undefined)} onSave={() => void saveTags()} />}
          </div>
        )}
        {!ed && !te && (
          <span className={`mem-actions ${m.pinned ? 'pinned' : ''}`}>
            <button
              className={`icon-btn sm mem-pin ${m.pinned ? 'on' : ''}`}
              title={m.pinned ? t('Unpin') : t('Pin: always in the prompt')}
              aria-label={m.pinned ? t('Unpin memory') : t('Pin memory')}
              aria-pressed={!!m.pinned}
              disabled={busy}
              onClick={() => void run(() => client.pinMemory(m.id, !m.pinned), m.pinned ? t('Unpinned.') : t('Pinned. Every chat sees it first.'))}
            >
              {m.pinned ? <PinOff size={13} /> : <Pin size={13} />}
            </button>
            {m.scope === 'user' && (
              <button className={`icon-btn sm mem-space-open ${spaceEdit === m.id ? 'on' : ''}`} title={t('Choose which chats use it')} aria-label={t('Choose which chats use it')} aria-expanded={spaceEdit === m.id} disabled={busy} onClick={() => setSpaceEdit(spaceEdit === m.id ? undefined : m.id)}>
                <ArrowLeftRight size={13} />
              </button>
            )}
            <button className="icon-btn sm mem-tags-open" title={m.tags?.length ? t('Edit tags') : t('Add tags')} aria-label={t('Edit tags')} disabled={busy} onClick={() => setTagEdit({ id: m.id, tags: m.tags ?? [], input: '' })}>
              <Hash size={13} />
            </button>
            <button className="icon-btn sm" title={t('Edit')} aria-label={t('Edit memory')} disabled={busy} onClick={() => setEditing({ id: m.id, text: m.text })}>
              <PencilLine size={13} />
            </button>
            <button className="icon-btn sm danger" title={t('Forget')} aria-label={t('Forget memory')} disabled={busy} onClick={() => void forget([m], () => client.deleteMemory(m.id))}>
              <Trash2 size={13} />
            </button>
          </span>
        )}
      </li>
    )
  }

  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page mem-page pop-in" role="dialog" aria-label={t('Memory and instructions')} aria-modal="true">
        <header className="ext-head">
          <div className="ext-title">
            <span className={`ext-title-icon mem-title-icon ${data && !data.enabled ? 'off' : ''}`}>
              <Brain size={16} />
            </span>
            <div>
              <h2>{t('Memory, instructions & experience')}</h2>
              <div className="faint xsmall">{t('What the agent knows about you and your projects, in every chat. Everything stays on this computer.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close memory settings')}>
            <X size={15} />
          </button>
        </header>
        <div className="mem-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'memories'} className={`mem-tab ${tab === 'memories' ? 'on' : ''}`} data-tab="memories" onClick={() => setTab('memories')}>
            <Brain size={13} /> {t('Memories')}
            {data && <span className="mem-count">{data.memories.length}</span>}
          </button>
          <button role="tab" aria-selected={tab === 'profile'} className={`mem-tab ${tab === 'profile' ? 'on' : ''}`} data-tab="profile" onClick={() => setTab('profile')} data-testid="mem-tab-profile">
            <UserRound size={13} /> {t('Profile & review')}
            {toReview > 0 && (
              <span className="mem-count exp-ready-count" title={t('{n} learned facts to review', { n: toReview })}>
                {toReview}
              </span>
            )}
          </button>
          <button role="tab" aria-selected={tab === 'instructions'} className={`mem-tab ${tab === 'instructions' ? 'on' : ''}`} data-tab="instructions" onClick={() => setTab('instructions')}>
            <FileText size={13} /> {t('Custom instructions')}
            {insState?.dirty && <span className="mem-dot" title={t('Unsaved changes')} />}
          </button>
          <button role="tab" aria-selected={tab === 'experience'} className={`mem-tab ${tab === 'experience' ? 'on' : ''}`} data-tab="experience" onClick={() => setTab('experience')}>
            <GraduationCap size={13} /> {t('Experience')}
            {readyCount(experience) > 0 && (
              <span className="mem-count exp-ready-count" title={t('{n} ready to approve', { n: readyCount(experience) })}>
                {readyCount(experience)}
              </span>
            )}
          </button>
        </div>
        <div className="rm-body mem-body-wrap" aria-live="polite">
          {undo && (
            <div className="ext-note mem-undo-note" role="status">
              {undo.kind === 'tags' ? <Hash size={13} /> : <Trash2 size={13} />}
              <span className="mem-undo-text">{undo.kind === 'tags' ? undo.text : undo.items.length === 1 ? t('Forgot “{text}”.', { text: short(undo.items[0]!.text) }) : t('Forgot {n} memories.', { n: undo.items.length })}</span>
              <button className="btn sm mem-undo" disabled={busy} onClick={() => void undoForget()}>
                <Undo2 size={12} /> {t('Undo')}
              </button>
            </div>
          )}
          {note && !undo && (
            <div className="ext-note" role="status">
              <Check size={13} /> {note}
            </div>
          )}
          {error && (
            <div className="ag-error" role="alert">
              <CircleAlert size={13} /> {error}
            </div>
          )}
          {!data && !error && (
            <div className="panel-empty">
              <Spinner /> {t('Loading…')}
            </div>
          )}
          {data && tab === 'memories' && (
            <>
              <div className="mem-switches">
                <div className="mem-switch-row">
                  <div className="mem-switch-text">
                    <div className="mem-switch-title">{t('Use memory')}</div>
                    <div className="faint xsmall">
                      {data.enabled ? t('New chats see your saved memories and the agent can save new ones when you tell it something worth keeping.') : t('Off: chats don’t see saved memories and nothing new is saved. Your memories are kept.')}
                    </div>
                  </div>
                  <span className="grow" />
                  <Switch checked={data.enabled} disabled={busy} label={t('Use memory in new chats')} onChange={(v) => void run(() => client.setMemoryEnabled(v), v ? 'Memory is on for new chats.' : 'Memory is off for new chats.')} />
                </div>
                {session && onSessionMemory && (
                  <div className="mem-switch-row sub" data-testid="mem-session">
                    <div className="mem-switch-text">
                      <div className="mem-switch-title">{t('This chat')}</div>
                      <div className="faint xsmall">
                        {sessionSwitchNote(data.enabled, session.memoryOverride)}
                        {session.memoryOverride !== undefined && (
                          <>
                            {' '}
                            <button className="link-btn" disabled={busy} onClick={() => void run(() => onSessionMemory(null))}>
                              {t('Follow the setting')}
                            </button>
                          </>
                        )}
                      </div>
                      {switchTimingNote(session) && (
                        <div className={`learn-timing faint xsmall${session.learningPending ? ' pending' : ''}`} data-testid="mem-session-timing" role="status">
                          {session.learningPending ? <Spinner /> : <RefreshCw size={11} aria-hidden="true" />} {switchTimingNote(session)}
                        </div>
                      )}
                      {(() => {
                        const ln = sessionLessonsNote(sessionOn, session.experience)
                        return ln ? (
                          <div className={`mem-session-lessons ${ln.tone}`} data-testid="mem-session-lessons" data-tone={ln.tone}>
                            <GraduationCap size={12} aria-hidden="true" />
                            <span>{ln.text}</span>{' '}
                            <button className="link-btn" onClick={() => setTab('experience')}>
                              {t('Lessons for this chat')}
                            </button>
                          </div>
                        ) : null
                      })()}
                    </div>
                    <span className="grow" />
                    <Switch checked={sessionOn} disabled={busy} label={t('Use memory in this chat')} onChange={(v) => void run(() => onSessionMemory(v === data.enabled ? null : v))} />
                  </div>
                )}
                <div className="mem-switch-row sub" data-testid="mem-autolearn">
                  <div className="mem-switch-text">
                    <div className="mem-switch-title">{t('Suggest memories from chats')}</div>
                    <div className="faint xsmall">
                      {data.autoLearn
                        ? t('When you state a preference or a fact (“I prefer…”, “always…”), it shows up below for you to accept. Nothing is saved until you do. Say “don’t remember this” to skip a message.')
                        : t('Off: nothing is suggested. The agent still saves what you explicitly ask it to remember.')}
                    </div>
                  </div>
                  <span className="grow" />
                  <Switch checked={data.autoLearn} disabled={busy || !data.enabled} label={t('Suggest memories from chats')} onChange={(v) => void run(() => client.setMemoryAutoLearn(v), v ? t('Suggestions are on.') : t('Suggestions are off.'))} />
                </div>
                {/* BL-183: PastChats — the agent may search and read earlier chats (default on) */}
                <div className="mem-switch-row sub mem-past-row" data-testid="mem-pastchats">
                  <div className="mem-switch-text">
                    <div className="mem-switch-title">{t('Look back at earlier chats')}</div>
                    <div className="faint xsmall">
                      {!data.enabled
                        ? t('Needs memory to be on.')
                        : data.pastChats
                          ? t('When you mention earlier work (“like last time”), the agent can search your earlier chats and read the part it needs.')
                          : t('Off: the agent can’t search or read earlier chats. They are kept as they are.')}
                    </div>
                  </div>
                  <span className="grow" />
                  <Switch checked={!!(data.enabled && data.pastChats)} disabled={busy || !data.enabled} label={t('Look back at earlier chats')} onChange={(v) => void run(() => client.setMemoryPastChats(v), v ? t('The agent can look back at earlier chats.') : t('The agent won’t look back at earlier chats.'))} />
                  {/* BL-189: what applies to this chat and the preview span the whole row, not just the text column */}
                  {data.enabled && data.pastChats && (
                    <div className="mem-past-wide">
                        {data.enabled && data.pastChats && session?.id && (
                          <div className={`mem-session-past xsmall ${session.keptOut ? 'kept' : ''}`} data-testid="mem-session-pastchats">
                            {session.memory === false ? (
                              <>
                                <Lock size={12} aria-hidden /> <span>{t('This chat has memory off, so other chats can’t look back at it.')}</span>
                              </>
                            ) : session.keptOut ? (
                              <>
                                <EyeOff size={12} aria-hidden /> <span>{t('You kept this chat out: other chats can’t look back at it.')}</span>{' '}
                                <button className="link-btn" disabled={busy} onClick={() => void run(() => keepOut(session.id!, false), t('This chat is back in past chats.'))}>
                                  {t('Let it back in')}
                                </button>
                              </>
                            ) : (
                              <>
                                <Eye size={12} aria-hidden /> <span>{t('Later chats can look back at this one.')}</span>{' '}
                                <button className="link-btn" disabled={busy} onClick={() => void run(() => keepOut(session.id!, true), t('This chat is kept out of past chats.'))}>
                                  {t('Keep this chat out')}
                                </button>
                              </>
                            )}
                          </div>
                        )}
                        {data.enabled && data.pastChats && <PastChatsPreview client={client} onOpen={onOpenSession ? (id) => onOpenSession(id) : undefined} cwd={cwd || undefined} refreshKey={pastKey} currentId={session?.id} onLetIn={(id) => run(() => keepOut(id, false), t('Let it back into past chats.'))} />}
                    </div>
                  )}
                </div>
              </div>

              {!!candidates.length && (
                <section className="mem-cands" data-testid="mem-cands">
                  <h3 className="mem-group-head mem-cands-head">
                    <Lightbulb size={13} />
                    <span>{t('Suggested to remember')}</span>
                    <span className="mem-count">{candidates.length}</span>
                    <span className="faint xsmall mem-group-hint">{t('From what you said in chats. Accept to save, or dismiss.')}</span>
                    <span className="grow" />
                    <button className="link-btn xsmall" disabled={busy} onClick={() => void run(() => client.clearMemoryCandidates(), t('Suggestions cleared.'))}>
                      {t('Dismiss all')}
                    </button>
                  </h3>
                  <ul className="mem-list mem-cand-list">
                    {candidates.map((c) => {
                      const ed = candEdit?.id === c.id ? candEdit : undefined
                      return (
                        <li key={c.id} className={`mem-item mem-cand ${c.active === false ? 'inactive' : ''}`} data-id={c.id}>
                          <span className="mem-src learned" title={t('Suggested')}>
                            <Lightbulb size={13} />
                          </span>
                          {ed ? (
                            <div className="mem-edit">
                              <textarea value={ed.text} rows={2} autoFocus maxLength={max + 50} onChange={(e) => setCandEdit({ ...ed, text: e.target.value, error: undefined })} aria-label={t('Edit suggestion')} />
                              {ed.error && (
                                <div className="ag-error" role="alert">
                                  <CircleAlert size={13} /> {ed.error}
                                </div>
                              )}
                              <div className="mem-edit-actions">
                                <span className="grow" />
                                <button className="btn sm" onClick={() => setCandEdit(undefined)}>
                                  {t('Cancel')}
                                </button>
                                <button className="btn sm primary" disabled={busy || !ed.text.trim() || ed.text.trim().length > max} onClick={() => void acceptCandidate(c, ed.text)}>
                                  {t('Save memory')}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="mem-text">
                              <div className="mem-body">{c.text}</div>
                              <div className="mem-meta faint xsmall">
                                <span>{candidateMeta(c)}</span>
                                <span aria-hidden>·</span>
                                <span title={new Date(c.updatedAt ?? c.createdAt).toLocaleString()}>{relTime(c.updatedAt ?? c.createdAt)}</span>
                              </div>
                              {c.quote && c.quote !== c.text && <div className="mem-cand-quote faint xsmall">“{c.quote}”</div>}
                            </div>
                          )}
                          {!ed && (
                            <span className="mem-cand-actions">
                              <button className="btn sm primary mem-cand-accept" disabled={busy} onClick={() => void acceptCandidate(c)}>
                                <Check size={12} /> {t('Remember')}
                              </button>
                              <button className="icon-btn sm" title={t('Edit, then remember')} aria-label={t('Edit suggestion')} disabled={busy} onClick={() => setCandEdit({ id: c.id, text: c.text })}>
                                <PencilLine size={13} />
                              </button>
                              <button className="icon-btn sm mem-cand-reject" title={t('Dismiss (won’t be suggested again)')} aria-label={t('Dismiss suggestion')} disabled={busy} onClick={() => void run(() => client.rejectMemoryCandidate(c.id), t('Dismissed. It won’t be suggested again.'))}>
                                <X size={13} />
                              </button>
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}

              <div className="mem-toolbar">
                <div className="mem-search">
                  <Search size={13} />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search memories')} aria-label={t('Search memories')} />
                </div>
                <span className="grow" />
                {!!data.memories.length && (
                  <button className="btn sm mem-clear-open" disabled={busy || !!clear} onClick={() => setClear({ which: list.length < data.memories.length ? 'shown' : 'all', keepPinned: true })} title={t('Forget many memories at once: all of them, only Everywhere, only this project’s or only the ones shown')}>
                    <Eraser size={13} /> {t('Clear…')}
                  </button>
                )}
                <span className="mem-export-wrap">
                  <button className={`btn sm mem-export ${exportOpen ? 'on' : ''}`} disabled={!data.memories.length && !candidates.length} aria-haspopup="menu" aria-expanded={exportOpen} onClick={() => setExportOpen((v) => !v)} title={t('Save your memories as a JSON file or as Markdown notes')}>
                    <Download size={13} /> {t('Export')} <ChevronDown size={12} className="mem-export-caret" />
                  </button>
                  {exportOpen && <ExportMenu canJson={!!data.memories.length || !!candidates.length} canMd={!!data.memories.length} onPick={(k) => void exportAll(k)} onClose={() => setExportOpen(false)} />}
                </span>
                <input ref={fileRef} type="file" hidden accept={MEMORY_IMPORT_ACCEPT} data-testid="mem-import-file" onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  void pickImport(f)
                }} />
                <button className="btn sm mem-import-open" disabled={busy || !!imp} onClick={() => fileRef.current?.click()} title={t('Add memories from a Ode Agent export, a JSON list or Markdown notes')}>
                  <Upload size={13} /> {t('Import')}
                </button>
                <button className="btn sm mem-add-open" disabled={adding} onClick={() => setAdding(true)}>
                  <Plus size={13} /> {t('Add memory')}
                </button>
              </div>

              <section className="mem-project-auto" aria-label={t('Automatic project memory')}>
                <div><strong>{t('Automatic project memory')}</strong> <span className="faint xsmall">{t('{n} notes', { n: autoProjectCount })}</span></div>
                <p className="faint xsmall">{t('After successful Coding turns: explicit conventions, pitfalls, next steps and verified file changes. Only this project; memory and automatic learning must be on. No extra model calls.')}</p>
                <button className="btn sm" disabled={!autoProjectCount} aria-pressed={tagFilter === 'auto-project'} onClick={() => { setFilter('all'); setQ(''); setTagFilter(tagFilter === 'auto-project' ? undefined : 'auto-project') }}>{t('Review project notes')}</button>
                <span className="faint xsmall"> {t('Use Forget to delete a note. Deleted notes are not automatically learned again.')}</span>
              </section>

              {!!data.sessions?.length && <MemorySessionDiff sessions={data.sessions} currentId={session?.id} onOpen={onOpenSession} />}

              {!!data.memories.length && counts && (
                <div className="mem-filter" role="radiogroup" aria-label={t('Show')}>
                  {MEMORY_FILTERS.filter((f) => memoryFilterShown(f, counts, filter)).map((f) => (
                    <button key={f} type="button" role="radio" aria-checked={filter === f} data-filter={f} className={filter === f ? 'on' : ''} disabled={f !== 'all' && !counts[f]} onClick={() => setFilter(f)}>
                      {f === 'pinned' ? <Pin size={11} /> : f === 'project' ? <FolderGit2 size={11} /> : f === 'user' ? <Globe size={11} /> : f === 'assistant' ? <MessageCircle size={11} /> : f === 'coding' ? <Code size={11} /> : null}
                      {memoryFilterLabel(f)} <span className="mem-filter-n">{counts[f]}</span>
                    </button>
                  ))}
                </div>
              )}

              {!!tagCounts.length && tagMgr && (
                <TagManager
                  tags={tagCounts}
                  items={data.memories}
                  mgr={tagMgr}
                  busy={busy}
                  onChange={setTagMgr}
                  onRename={(from, to, merge) => void changeTag(merge ? 'merge' : 'rename', from, to)}
                  onRemove={(tag) => void changeTag('remove', tag)}
                  onDone={() => setTagMgr(undefined)}
                />
              )}
              {!!tagCounts.length && !tagMgr && (
                <div className="mem-tagbar" role="group" aria-label={t('Tags')}>
                  <span className="mem-tagbar-label faint xsmall">
                    <Hash size={11} /> {t('Tags')}
                  </span>
                  {tagCounts.map(({ tag, n }) => (
                    <button key={tag} type="button" data-tag={tag} className={tagFilter === tag ? 'on' : ''} aria-pressed={tagFilter === tag} onClick={() => setTagFilter(tagFilter === tag ? undefined : tag)}>
                      {tag} <span className="mem-filter-n">{n}</span>
                    </button>
                  ))}
                  {tagFilter && tagKept && <span className="faint xsmall mem-tagbar-kept">{t('Filter kept from last time')}</span>}
                  {tagFilter && (
                    <button type="button" className="link-btn xsmall mem-tagbar-clear" onClick={() => setTagFilter(undefined)}>
                      {t('Show all')}
                    </button>
                  )}
                  <span className="grow" />
                  <button type="button" className="link-btn xsmall mem-tagbar-manage" title={t('Rename, merge or remove tags on every memory')} onClick={() => setTagMgr({})}>
                    <Settings2 size={11} /> {t('Manage tags')}
                  </button>
                </div>
              )}

              {clear && !!data.memories.length && (
                <ClearPanel
                  st={clear}
                  all={data.memories}
                  shown={list}
                  {...(cwd ? { cwd } : {})}
                  narrowed={list.length < data.memories.length}
                  busy={busy}
                  onChange={setClear}
                  onBackup={() => void exportAll('json').then((f) => f && setClear((c) => c && { ...c, backup: f }))}
                  onCancel={() => setClear(undefined)}
                  onForget={(items) => void clearSome(items)}
                />
              )}
              {imp && <ImportPreview imp={imp} busy={busy} canProject={!!cwd} project={project} onScope={(v) => void previewImport(imp.name, imp.text, v, imp.profile)} onProfile={(v) => void previewImport(imp.name, imp.text, imp.scope, v)} onCancel={() => setImp(undefined)} onImport={() => void doImport()} />}

              {adding && (
                <div className="mem-add">
                  <textarea
                    ref={addRef}
                    value={draft}
                    rows={2}
                    placeholder={t('Something the agent should always know, e.g. “I review on a 13-inch screen: keep lines under 100 characters”')}
                    onChange={(e) => {
                      setDraft(e.target.value)
                      setAddError(undefined)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && draft.trim()) void add()
                    }}
                    aria-label={t('New memory')}
                  />
                  {addError && (
                    <div className="ag-error" role="alert">
                      <CircleAlert size={13} /> {addError}
                    </div>
                  )}
                  <div className="mem-add-row">
                    <ScopePick value={scope} onChange={setScope} canProject={!!cwd} project={project} />
                    <span className="grow" />
                    <span className={`faint xsmall ${draft.trim().length > max ? 'mem-over' : ''}`}>
                      {draft.trim().length} / {max}
                    </span>
                    <button
                      className="btn sm"
                      onClick={() => {
                        setAdding(false)
                        setAddError(undefined)
                      }}
                    >
                      {t('Cancel')}
                    </button>
                    <button className="btn sm primary" disabled={busy || !draft.trim() || draft.trim().length > max} onClick={() => void add()}>
                      {t('Remember')}
                    </button>
                  </div>
                </div>
              )}

              {!data.memories.length && !adding && (
                <div className="mem-empty">
                  <span className="mem-empty-icon">
                    <Brain size={20} />
                  </span>
                  <div className="mem-empty-title">{t('Nothing remembered yet')}</div>
                  <div className="faint small">
                    {t('Tell the agent “remember that…” in any chat, or add one here. Good memories are preferences and facts that hold across chats: your language, tools, conventions.')}
                  </div>
                </div>
              )}
              {!!data.memories.length && !list.length && <div className="panel-empty">{q.trim() ? t('No memories match “{q}”.', { q }) : tagFilter ? t('No memories tagged #{tag} in this view.', { tag: tagFilter }) : t('Nothing here.')}</div>}

              {groups.map((g) => (
                <section key={g.key} className={`mem-group ${g.key}`} data-group={g.key}>
                  <h3 className="mem-group-head">
                    {GROUP_ICON[g.key]}
                    <span>{g.title}</span>
                    <span className="mem-count">{g.items.length}</span>
                    <span className="faint xsmall mem-group-hint">{g.hint}</span>
                    {g.key === 'project' && cwd && (
                      <>
                        <span className="grow" />
                        <button className="link-btn xsmall mem-group-clear" disabled={busy} onClick={() => setClear({ which: 'project', keepPinned: true })}>
                          {t('Forget all')}
                        </button>
                      </>
                    )}
                  </h3>
                  <ul className="mem-list">{g.items.map(row)}</ul>
                </section>
              ))}

              <div className="rm-foot faint xsmall">
                {tj('Stored in {file} ({n} of {max}). Memories that look like passwords, API keys, tokens or card numbers are refused. A chat picks up changes from its next step, even while it’s working.', { file: <span className="mono">{file}</span>, n: data.memories.length, max: data.max.count })}{' '}
                {t('Pinned memories are always in the prompt; with many memories the rest are found with Recall when needed.')}
              </div>
            </>
          )}
          {data && tab === 'profile' && <ProfilePanel client={client} onNote={setNote} onChanged={() => (void load(), void loadReview())} />}
          {data && tab === 'experience' && <ExperiencePanel client={client} cwd={cwd} home={home} onChange={onExperienceChange} onNote={setNote} onMemoryTab={() => setTab('memories')} session={session} onSessionLessons={onSessionLessons} />}
          {data && tab === 'instructions' && ins !== undefined && insState && (
            <>
              <div className="faint small mem-ins-lead">
                {tj('Rules for every chat in every folder: how you like to work, tone, language, things to always or never do. Project rules belong in the repo’s own {file}.', { file: <span className="mono">AGENTS.md</span> })}
              </div>
              <textarea
                className="mem-ins mono"
                value={ins}
                onChange={(e) => setIns(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 's' && (e.metaKey || e.ctrlKey) && insState.dirty && !insState.over) {
                    e.preventDefault()
                    void run(() => client.setInstructions(ins), t('Custom instructions saved. Chats use them from their next message.'))
                  }
                }}
                spellCheck={false}
                placeholder={[t('# How I like to work'), '', t('- Answer in Chinese'), t('- Explain the plan before editing')].join('\n')}
                aria-label={t('Custom instructions')}
              />
              <div className="mem-ins-row">
                <span className={`faint xsmall ${insState.over ? 'mem-over' : ''}`}>{t('{n} characters', { n: insState.count })}</span>
                <span className="grow" />
                <button className="btn sm" disabled={!insState.dirty || busy} onClick={() => setIns(data.instructions.text)}>
                  {t('Revert')}
                </button>
                <button
                  className="btn sm primary"
                  disabled={!insState.dirty || insState.over || busy}
                  onClick={() => void run(() => client.setInstructions(ins), ins.trim() ? t('Custom instructions saved. Chats use them from their next message.') : t('Custom instructions removed.'))}
                >
                  {t('Save')}
                </button>
              </div>
              <div className="rm-foot faint xsmall">
                {tj('Saved as {file}, the same file the command-line agent reads, so both stay in step. API keys are refused; keep secrets in environment variables.', { file: <span className="mono">{insFile}</span> })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** BL-115a: end-of-turn note: what the user said that could be remembered, with Remember / Dismiss */
export function MemorySuggestNote({ items, data, client, onChanged, onOpen }: { items: MemorySuggestedItem[]; data?: MemoryResponse; client: AgentClient; onChanged(): void; onOpen(): void }) {
  const [busy, setBusy] = useState<string>()
  const [done, setDone] = useState<Record<string, 'saved' | 'gone'>>({})
  const [error, setError] = useState<string>()
  const act = (id: string, f: () => Promise<unknown>, out: 'saved' | 'gone') => {
    setBusy(id)
    setError(undefined)
    f()
      .then(() => {
        setDone((d) => ({ ...d, [id]: out }))
        onChanged()
      })
      .catch((e: any) => setError(serverError(e?.message ?? String(e))))
      .finally(() => setBusy(undefined))
  }
  return (
    <div className="exp-note mem-note" role="status">
      <span className="exp-note-icon mem-note-icon">
        <Lightbulb size={14} />
      </span>
      <div className="exp-note-body">
        <div className="mem-note-lead faint xsmall">{t('Worth remembering? Nothing is saved until you say so.')}</div>
        {items.map((it) => {
          const st = (done[it.id] as 'saved' | 'gone' | undefined) ?? suggestionState(it.id, it.text, data)
          return (
            <div key={it.id} className={`exp-note-line mem-note-line ${st}`} data-id={it.id}>
              <span className="exp-note-title">{it.text}</span>
              {st === 'pending' ? (
                <>
                  <button className="btn sm primary mem-note-accept" disabled={!!busy} onClick={() => act(it.id, () => client.acceptMemoryCandidate(it.id), 'saved')}>
                    {busy === it.id ? <Spinner /> : <Check size={12} />} {t('Remember')}
                  </button>
                  <button className="icon-btn sm mem-note-reject" title={t('Dismiss (won’t be suggested again)')} aria-label={t('Dismiss suggestion')} disabled={!!busy} onClick={() => act(it.id, () => client.rejectMemoryCandidate(it.id), 'gone')}>
                    <X size={12} />
                  </button>
                </>
              ) : (
                <span className={`exp-note-tag ${st === 'saved' ? 'approved' : 'gone'}`}>{st === 'saved' ? t('Remembered') : t('Dismissed')}</span>
              )}
            </div>
          )
        })}
        {error && (
          <div className="ag-error xsmall" role="alert">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>
      <button className="link-btn xsmall exp-note-open" onClick={onOpen}>
        {t('Review memories')}
      </button>
    </div>
  )
}

/** BL-201: the chat row after saved memories changed while the agent worked (it used the new set from its next step) */
export function MemoryRefreshedNote({ items, data, client, onChanged, onOpen }: { items: MemoryRefreshedItem[]; data?: MemoryResponse; client?: AgentClient; onChanged(): void; onOpen(): void }) {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const [undo, setUndo] = useState<MemoryUndoSummary | null>()
  const [done, setDone] = useState<string>()
  // what Undo would take back: re-read when the memories change (another window may have changed them again)
  useEffect(() => {
    if (!client || !items.some((i) => i.change === 'forgotten')) return
    let live = true
    void client.memoryUndo().then((r) => live && setUndo(r.undo), () => live && setUndo(null))
    return () => {
      live = false
    }
  }, [client, data, items])
  const lines = memoryRefreshedLines(items, data, undo)
  return (
    <div className="exp-note mem-refreshed-note" role="status">
      <span className="exp-note-icon">
        <RefreshCw size={14} />
      </span>
      <div className="exp-note-body">
        <div className="exp-retired-head">{memoryRefreshedHead(lines.length)}</div>
        {lines.map((l) => (
          <div key={l.id} className={`exp-note-line mem-refreshed-line ${l.tone}${l.since ? ` since-${l.since}` : ''}`} data-id={l.id} data-change={l.change}>
            <span className="exp-note-title" title={l.text}>
              {l.text}
            </span>
            <span className="mem-refreshed-scope" title={l.scope === 'project' ? t('Only chats in this project') : t('Every chat, in every folder.')}>
              {l.scope === 'project' ? <FolderGit2 size={11} /> : <Globe size={11} />}
              {l.scopeLabel}
            </span>
            <span className={`exp-note-tag ${l.since ? 'gone' : l.tone === 'on' ? 'approved' : l.tone}`}>{l.sinceLabel ?? l.label}</span>
            {l.canUndo && client && (
              <button
                className="btn sm mem-refreshed-undo"
                disabled={!!busy}
                title={t('Remember it again (undo the forget)')}
                onClick={() => {
                  setBusy(l.id)
                  setError(undefined)
                  client
                    .undoMemory()
                    .then(() => {
                      setDone(t('Back: the agent uses it again from its next step.'))
                      onChanged()
                    })
                    .catch((e: any) => setError(serverError(e?.message ?? String(e))))
                    .finally(() => setBusy(undefined))
                }}
              >
                {busy === l.id ? <Spinner /> : <Undo2 size={12} />} {t('Undo')}
              </button>
            )}
          </div>
        ))}
        <div className="faint xsmall exp-retired-foot">{done ?? memoryRefreshedFoot()}</div>
        {error && (
          <div className="ag-error xsmall" role="alert">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>
      <button className="link-btn xsmall exp-note-open" onClick={onOpen}>
        {t('Review memories')}
      </button>
    </div>
  )
}

/** BL-204: memory / lessons were switched on or off for this chat while the agent worked; it took effect at its next step */
export function LearningSwitchedNote({
  item,
  now,
  last,
  onSet,
  onOpen,
}: {
  item: LearningSwitchedItem
  now?: { memory?: boolean; experience?: boolean; busy?: boolean; learningPending?: boolean }
  last: boolean
  onSet(part: 'memory' | 'experience', on: boolean): Promise<void>
  onOpen(part: 'memory' | 'experience'): void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const part = switchedPart(item)
  const on = part === 'memory' ? item.memory : item.experience
  const st = learningSwitchedState(item, now, last)
  const Icon = part === 'memory' ? Brain : GraduationCap
  return (
    <div className={`exp-note learn-switched-note ${on ? 'on' : 'off'}${st.since ? ' since' : ''}`} role="status" data-testid="learn-switched" data-part={part} data-on={on}>
      <span className="exp-note-icon">
        <Icon size={14} />
      </span>
      <div className="exp-note-body">
        <div className="exp-retired-head">
          {learningSwitchedHead(item)}
          {st.since && <span className="exp-note-tag learn-switched-since">{st.since}</span>}
        </div>
        <div className="learn-switched-detail">{learningSwitchedDetail(item)}</div>
        <div className="faint xsmall exp-retired-foot">{learningSwitchedFoot()}</div>
        {error && (
          <div className="ag-error xsmall" role="alert">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>
      <div className="learn-switched-acts">
        {st.action && (
          <button
            className="btn sm learn-switched-undo"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              setError(undefined)
              onSet(part, st.action!.value)
                .catch((e: any) => setError(serverError(e?.message ?? String(e))))
                .finally(() => setBusy(false))
            }}
          >
            {busy ? <Spinner /> : <Undo2 size={12} />} {st.action.label}
          </button>
        )}
        <button className="link-btn xsmall exp-note-open" onClick={() => onOpen(part)}>
          {part === 'memory' ? t('Memory settings') : t('Lesson settings')}
        </button>
      </div>
    </div>
  )
}
