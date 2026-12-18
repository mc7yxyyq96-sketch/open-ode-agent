import type { TodoItem } from '@ode/client'
import type { GitStatus, SessionSummary } from '@ode/server'
import { ArrowUpRight, ChevronDown, ChevronUp, CircleHelp, FileCode2, FileSearch, FileText, FolderGit2, GitBranch, GitPullRequest, History, ListChecks, MessageSquare, Paperclip, Pin, Plus, RotateCw, Search, ShieldAlert, X } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { t, tn } from '../i18n'
import { relTime } from '../lib/dates'
import { recentInFolder, shelfChanges, type ShelfChange } from '../lib/fold-shelf'
import { readersOf, type FoldSource } from '../lib/fold-sources'
import { branchChip, KIND_LABEL, KIND_LETTER, SECTION_LABEL, splitPath } from '../lib/git'
import { maskText } from '../lib/mask'
import { repoToCwd } from '../lib/peek-tools'
import './fold-shelf.css'

type View = 'recent' | 'files' | 'changes'
export type ShelfData = {
  cwd?: string
  sid?: string
  sessions: SessionSummary[]
  sources: FoldSource[]
  todos: TodoItem[]
  onSession(id: string): void
  onSource(path: string): void
  onRemove(id: string): void
  onReview(path?: string): void
  onWorktree(): void
  onRefresh(): void
  onPlan(): void
  onSearch(): void
  onFindFile(): void
}
type Props = ShelfData & {
  files: { name: string; id: string }[]
  git?: GitStatus | null
  onAdd?(): void
  onHighlight(path?: string): void
  onGit(): void
  onHistory(): void
}

function ChatRow({ session: s, open }: { session: SessionSummary; open(id: string): void }) {
  const state = s.attention === 'approval' ? t('Needs approval') : s.attention ? t('Waiting for your answer') : s.busy ? t('Working') : ''
  const Icon = s.attention === 'approval' ? ShieldAlert : s.attention ? CircleHelp : s.busy ? RotateCw : s.pinnedAt ? Pin : MessageSquare
  const title = maskText(s.title || t('New session'))
  return (
    <button type="button" className="fold-shelf-row fold-session-row" data-status={s.attention || (s.busy ? 'busy' : undefined)}
      title={title} onClick={() => open(s.id)}>
      <Icon size={15} aria-hidden="true" /><bdi>{title}</bdi>
      {state ? <small>{state}</small> : <time dateTime={s.updatedAt}>{relTime(s.updatedAt)}</time>}
    </button>
  )
}

function ChangeRow({ entry: { file, section, mixed }, open }: { entry: ShelfChange; open(): void }) {
  const { name, dir } = splitPath(maskText(file.path))
  const status = mixed && section !== 'conflicted' ? t('Partially staged') : SECTION_LABEL[section]
  const stats = !mixed && !file.binary && section !== 'conflicted' && file.adds !== undefined && file.dels !== undefined
  return (
    <button type="button" className="fold-shelf-row fold-change-row" title={maskText(file.path) + ' · ' + status} onClick={open}>
      <span className="fs-letter mono" data-kind={file.kind} aria-label={KIND_LABEL[file.kind]}>{KIND_LETTER[file.kind]}</span>
      <bdi>{name}{dir && <em>{dir}</em>}</bdi>
      {stats ? <small className="fs-stats mono" aria-label={status}><span>+{file.adds}</span> <span>−{file.dels}</span></small>
        : <small>{status}</small>}
    </button>
  )
}

/** The shelf follows the conversation until the user explicitly chooses a view. */
export function FoldShelf(p: Props) {
  const [choice, choose] = useState<View>()
  const [tall, expand] = useState(false)
  const listId = useId()
  const recent = useMemo(() => recentInFolder(p.sessions, p.cwd, p.sid), [p.sessions, p.cwd, p.sid])
  const changes = useMemo(() => shelfChanges(p.git), [p.git])
  const count = p.files.length + p.sources.length
  const auto: View = p.files.length ? 'files'
    : changes.length && (p.sources[0]?.action === 'edit' || p.git?.conflicted.length) ? 'changes'
    : p.sources.length ? 'files' : recent.length ? 'recent' : changes.length ? 'changes' : p.cwd ? 'files' : 'recent'
  const view = !choice || (choice === 'changes' && !p.git) || (choice === 'files' && !p.cwd) ? auto : choice
  const tabs: [View, string, number][] = [['recent', t('Recent'), 0]]
  if (p.cwd) tabs.push(['files', t('Materials'), count])
  if (p.git) tabs.push(['changes', t('File changes'), changes.length])
  const current = p.todos.find((step) => step.status === 'in_progress') ?? p.todos.find((step) => step.status === 'pending')
  const done = p.todos.filter((step) => step.status === 'completed').length
  const branch = branchChip(p.git)
  const highlight = p.onHighlight
  useEffect(() => () => highlight(), [view, highlight])
  const length = view === 'recent' ? recent.length : view === 'files' ? count : changes.length
  return (
    <section className="fold-shelf" data-tall={tall} data-lines={Math.min(length, 4)} aria-label={t('Workspace details')}>
      {p.todos.length > 0 && <button type="button" className="fs-plan" title={t('Show plan')} onClick={p.onPlan}>
        <ListChecks size={15} aria-hidden="true" /><bdi>{current ? maskText(current.content) : t('Plan completed')}</bdi>
        <small>{done} / {p.todos.length}</small><ArrowUpRight size={13} aria-hidden="true" />
      </button>}
      <div className="fs-paper">
        <div className="fs-tabs" role="group" aria-label={t('Workspace view')}>
          {tabs.map(([id, label, n]) => <button type="button" key={id} className="fold-shelf-tab" data-view={id}
            aria-pressed={id === view} aria-controls={listId} onClick={() => choose(id)}>
            {label}{n > 0 && <small>{n}</small>}
          </button>)}
          <button type="button" className="fs-expand" aria-controls={listId} aria-expanded={tall}
            aria-label={t(tall ? 'Collapse' : 'Expand')} title={t(tall ? 'Collapse' : 'Expand')} onClick={() => expand(!tall)}>
            {tall ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </button>
        </div>
        <div id={listId} className="fs-body" key={view}>
          {view === 'recent' && (recent.length
            ? recent.map((s) => <ChatRow key={s.id} session={s} open={p.onSession} />)
            : <p className="fs-empty">{p.cwd ? t('Other chats in this folder will appear here.') : t('Your recent chats will appear here.')}</p>)}
          {view === 'files' && <>
            {p.files.map((file) => <div key={file.id} className="fold-shelf-row fs-pending">
              <Paperclip size={15} aria-hidden="true" /><bdi title={maskText(file.name)}>{maskText(file.name)}</bdi><small>{t('Unsent')}</small>
              <button type="button" aria-label={t('Remove {name} from draft', { name: maskText(file.name) })} onClick={() => p.onRemove(file.id)}><X size={14} /></button>
            </div>)}
            {p.sources.map((s) => {
              const { name, dir } = splitPath(maskText(s.path))
              const Icon = s.action === 'read' ? FileText : FileCode2
              const n = readersOf(s).length
              return <button type="button" className="fold-shelf-row fs-source" key={s.path} title={maskText(s.path)} onClick={() => p.onSource(s.path)}
                onMouseEnter={() => highlight(s.path)} onMouseLeave={() => highlight()}
                onFocus={() => highlight(s.path)} onBlur={() => highlight()}>
                <Icon size={15} aria-hidden="true" /><bdi>{name}{dir && <em>{dir}</em>}</bdi>
                <small>{n ? tn(n, 'Read by {n} agent', 'Read by {n} agents') : t(s.action === 'read' ? 'Read' : 'Edited')}</small><ArrowUpRight size={13} aria-hidden="true" />
              </button>
            })}
            {!count && <p className="fs-empty">{t('Drop a file above or ask me to read one in this folder.')}</p>}
          </>}
          {view === 'changes' && p.git && <>
            {changes.slice(0, 100).map((entry) => <ChangeRow key={entry.file.path} entry={entry}
              open={() => entry.section === 'conflicted' || entry.mixed ? p.onGit() : p.onReview(repoToCwd(p.git!.root, p.cwd!, entry.file.path))} />)}
            {!changes.length && <p className="fs-empty">{t('Working tree is clean')}</p>}
            {changes.length > 100 && <button type="button" className="fold-shelf-row" onClick={p.onGit}>{t('Show all changes')}</button>}
          </>}
        </div>
        <div className="fs-actions">
          {view === 'recent' && <>
            <button type="button" onClick={p.onHistory}><History size={14} />{t('All sessions')}</button>
            <button type="button" aria-label={t('Search sessions')} title={t('Search sessions')} onClick={p.onSearch}><Search size={15} /></button>
          </>}
          {view === 'files' && <>
            {p.onAdd && <button type="button" onClick={p.onAdd}><Plus size={15} />{t('Add materials')}</button>}
            <button type="button" title={t('Go to file')} aria-label={t('Go to file')} onClick={p.onFindFile}><FileSearch size={15} />{t('Go to file')}</button>
          </>}
          {view === 'changes' && branch && <>
            <button type="button" className="fs-branch" onClick={p.onGit} title={maskText(branch.title)}><GitBranch size={14} /><bdi>{maskText(branch.label)}</bdi></button>
            <button type="button" onClick={p.onRefresh} aria-label={t('Refresh')} title={t('Refresh')}><RotateCw size={14} /></button>
            <button type="button" onClick={p.onWorktree} aria-label={t('New task in a worktree…')} title={t('New task in a worktree…')}><FolderGit2 size={15} />{t('Isolate task')}</button>
            {!!changes.length && <button type="button" onClick={() => p.onReview()} title={t('Review changes')} aria-label={t('Review changes')}><GitPullRequest size={15} />{t('Review')}</button>}
          </>}
        </div>
      </div>
    </section>
  )
}
