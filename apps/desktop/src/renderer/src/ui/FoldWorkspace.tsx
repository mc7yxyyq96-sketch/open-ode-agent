import type { ChatItem, ToolItem } from '@ode/client'
import type { ConfigResponse, GitStatus, SessionSummary } from '@ode/server'
import { ArrowUpRight, CirclePlus, Clock3, Eye, FolderOpen, Maximize2, PanelLeftClose, Plug, Plus, RotateCcw, SquarePen } from 'lucide-react'
import { useRef, useState } from 'react'
import { t } from '../i18n'
import { useLocale } from '../i18n/react'
import { STATE_LABEL, type AgentRow } from '../lib/agents'
import type { TeamProgress } from '../lib/fold-team'
import { FoldShelf, type ShelfData } from './FoldShelf'
import { readersOf } from '../lib/fold-sources'
import { displayTarget } from '../lib/fold-canvas'
import { COMPOSER_ACCEPT } from '../lib/session-drafts'
import { recentProjects } from '../lib/workspace'
import { roleName } from './Agent'
import { FoldSprite } from './FoldSprite'
import { foldMotion } from '../lib/fold-motion'
import { PENDING_CARD } from '../lib/pending-strip'
import { Performer, useFoldDelivery } from './FoldMotion'
import { FoldTeam } from './FoldTeam'
import { FoldCheckLeaf, useCheckTeam } from './FoldCheckLeaf'
import { FoldRetryLeaf, useRetryTeam } from './FoldRetryLeaf'
import { FoldWaveLeaf } from './FoldWaveLeaf'
import { activeWave } from '../lib/split-waves'
import type { Flock } from '../lib/fold-flock'
import { FlockPocket } from './FoldFlock'
import { projectName } from './Sidebar'
import { jumpToToolCard, verb, toolIcon } from './Tool'
import { maskCommand, maskText } from '../lib/mask'
import { ConnectCard } from './Welcome'

type Materials = { name: string; id: string }[]
type Team = { rows: AgentRow[]; onOpen(id: string): void; onAll(): void }
type LeafProps = Team & {
  shelf?: ShelfData
  retryTranscript?: boolean
  checkTranscript?: boolean
  onHighlight?(path?: string): void
  onCollapse?(): void
  library?: import('react').ReactNode
  onConnect?(): void
  progress?: TeamProgress
  items: ChatItem[]
  motionItems?: ChatItem[]
  /** Sequence of a successful live done event, scoped to this conversation. */
  motionDone?: number
  motionPaused?: boolean
  onActivity?(): void
  tool?: ToolItem
  busy: boolean
  git?: GitStatus | null
  files: Materials
  onAttach?: (files: File[]) => void
  onGit(): void
  onFolder(): void
  onHistory(): void
  onNew(): void
}

function Pocket({ files, onAttach, onFolder, pick }: Pick<LeafProps, 'files' | 'onAttach' | 'onFolder'> & { pick(): void }) {
  const [over, setOver] = useState(false)
  const label = !onAttach ? t('Open folder') : files.length ? t('{n} attached', { n: files.length }) : t('Add materials')
  return (
      <button type="button" className={`fold-pocket${over ? ' over' : ''}`} onClick={onAttach ? pick : onFolder}
        onDragOver={(e) => { e.preventDefault(); if (onAttach) setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) onAttach?.(Array.from(e.dataTransfer.files)) }}
        title={onAttach ? t('Drop files here or click to attach') : label}>
        <span className="fold-papers" aria-hidden="true">
          {files.slice(0, 2).map((f) => (
            <span key={f.id} className="fold-sheet">
              <small>{f.name.includes('.') ? f.name.split('.').pop()?.toUpperCase().slice(0, 6) : t('File')}</small>
              <b>{f.name}</b>
              <i />
            </span>
          ))}
        </span>
        <span className="fold-flap">{label} {onAttach ? <CirclePlus size={16} /> : <FolderOpen size={16} />}</span>
      </button>
  )
}

function LiveTool({ tool, onActivity }: { tool: ToolItem; onActivity?: () => void }) {
  const bash = tool.name === 'Bash'
  const waiting = tool.status === 'awaiting'
  const label = waiting ? tool.question ? t('Waiting for your answer') : t('Waiting for your approval') : maskText(verb(tool))
  const brief = bash && !waiting && typeof tool.input?.description === 'string' && tool.input.description.trim()
    ? maskCommand(tool.input.description) : displayTarget(tool, []) || maskText(tool.name)
  function show(button: HTMLButtonElement) {
    if (!waiting && onActivity) return onActivity()
    // Question cards and some approvals have no tool id. Match the same first
    // pending card as the composer, strictly inside the main transcript.
    if (waiting) {
      const view = button.closest('.app')?.querySelector('.main .transcript')
      const card = view?.querySelector<HTMLElement>(PENDING_CARD[tool.question ? 'question' : 'approval'])
      if (card) {
        card.scrollIntoView({ block: 'nearest' })
        const focus = tool.question ? card : card.querySelector<HTMLElement>('.approval-acts > button:last-child')
        focus?.focus({ preventScroll: true })
        return
      }
    }
    jumpToToolCard(tool.id)
  }
  return (
    <button className="fold-live" type="button" onClick={e => show(e.currentTarget)} title={t('Show tool call')}>
      <span>{toolIcon(tool.name, 16)} {label} <ArrowUpRight size={15} /></span>
      <code>{brief}</code>
    </button>
  )
}

/** The left leaf reflects the current chat. Historical helpers stay accessible after the turn. */
export function FoldLeaf(p: LeafProps) {
  const zh = useLocale().locale === 'zh-CN'
  const picker = useRef<HTMLInputElement>(null)
  const pick = () => picker.current?.click()
  const [hoverPath, setHoverPath] = useState<string>()
  const source = hoverPath ? p.shelf?.sources.find((s) => s.path === hoverPath) : undefined
  const teamActive = p.rows.some((r) => r.state === 'running' || r.state === 'awaiting')
  const transcript = p.motionItems ?? p.items
  const delivered = useFoldDelivery(p.busy, p.motionDone, transcript)
  const paused = p.busy && p.motionPaused && p.tool?.status !== 'awaiting'
  const active = p.tool?.status === 'awaiting' || (!paused && p.busy && p.tool?.status === 'running') ? p.tool : undefined
  const pose = paused ? 'paused' : delivered && !active ? 'delivered' : foldMotion(transcript, p.busy, active)
  // Once the user starts a separate request, don't show old agents as its workers.
  const checks = useCheckTeam(p.shelf?.sid, transcript, !!p.retryTranscript || p.busy || teamActive || !!active)
  const retries = useRetryTeam(p.shelf?.sid, transcript, !!p.retryTranscript || p.busy || teamActive || !!active || !!p.onHighlight || !!p.files.length)
  const wave = !p.retryTranscript && !checks && !retries && !p.onHighlight && !p.files.length ? activeWave(transcript) : undefined
  const showTeam = !wave && !p.retryTranscript && !checks && !retries && !p.onHighlight && p.rows.length > 0 && (teamActive || !!p.progress || (!p.busy && !p.files.length && !p.shelf?.sources.length))
  return (
    <aside className="fold-leaf" aria-label={t('Fold workspace')}>
      {!p.retryTranscript && <input hidden ref={picker} type="file" multiple accept={COMPOSER_ACCEPT} onChange={(e) => {
        const selected = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        if (selected.length) p.onAttach?.(selected)
      }} />}
      <div className="fold-leaf-head">
        {p.onCollapse && <button type="button" className="icon-btn" onClick={p.onCollapse} aria-label={t('Collapse sidebar')} title={t('Collapse sidebar')}><PanelLeftClose size={17} /></button>}
        {(!p.onCollapse || p.retryTranscript) && <button className="icon-btn" onClick={p.onHistory} aria-label={t('Sessions')} title={t('Sessions')}><Clock3 size={17} /></button>}
        {p.retryTranscript ? <span className="fr-heading"><RotateCcw size={14} aria-hidden />{p.checkTranscript ? zh ? '协作记录' : 'Team transcript' : zh ? '重试记录' : 'Retry log'}</span> : <>
          {p.shelf?.cwd && <button type="button" className="fs-folder" title={t('Open folder')} onClick={p.onFolder}><FolderOpen size={15} /><bdi>{maskText(projectName(p.shelf.cwd))}</bdi></button>}
          <span className="grow" />
          {p.library}
          {p.onConnect && <button className="icon-btn fold-link-open" type="button" onClick={p.onConnect} title={t('Connections')} aria-label={t('Connections')}><Plug size={16} /></button>}
          {p.rows.length > 0 && !showTeam && <button type="button" className="fs-agents" title={t('All sub-agents')} onClick={p.onAll}><FoldSprite size={22} />{p.rows.length}</button>}
          <button className="icon-btn" onClick={p.onNew} aria-label={t('New session')} title={t('New session')}><SquarePen size={16} /></button>
        </>}
      </div>
      <svg className="fold-mountains" aria-hidden="true" viewBox="0 0 400 500" preserveAspectRatio="none">
        <path opacity=".13" d="M0 135L44 131 119 107 166 109 250 136 318 128 400 133V500H0Z" />
        <path opacity=".09" d="M0 191L88 166 187 189 292 156 351 177 400 178V500H0Z" />
        <path opacity=".09" d="M0 202L148 224 247 203 327 195 400 209V500H0Z" />
      </svg>
      <div className="fold-scene">
        {checks ? <FoldCheckLeaf team={checks} />
          : retries ? <FoldRetryLeaf team={retries} rows={p.rows} onOpen={p.onOpen} />
          : wave ? <FoldWaveLeaf team={wave} rows={p.rows} items={transcript} paused={paused} onOpen={p.onOpen} />
          : showTeam ? <FoldTeam rows={p.rows} items={p.items} progress={p.progress} highlight={source ? readersOf(source) : undefined} onOpen={p.onOpen} onAll={p.onAll} /> : (
          <div className="fold-desk" data-motion={pose}>
            <Performer pose={pose} />
            {active && (p.retryTranscript || pose === 'waiting' || !p.files.length) ? <LiveTool tool={active} onActivity={p.onActivity} /> :
              p.retryTranscript ? <span className="fr-readonly"><Eye size={15} aria-hidden />{zh ? '只读记录' : 'Read-only transcript'}</span> :
              <Pocket files={p.files} onAttach={p.onAttach} onFolder={p.onFolder} pick={pick} />}
          </div>
        )}
      </div>
      {!p.retryTranscript && p.shelf && <FoldShelf {...p.shelf} files={p.files} git={p.git} onGit={p.onGit} onHistory={p.onHistory} onAdd={p.onAttach ? pick : undefined} onHighlight={p.onHighlight ?? setHoverPath} />}
    </aside>
  )
}

type StartProps = {
  config?: ConfigResponse
  sessions: SessionSummary[]
  active: boolean
  count: number
  onProject(dir?: string): void
  onPrompt(text: string): void
  onTeam?(): void
}

/** Suggestions only prepare a draft. They never claim the model has read a local file. */
export function FoldStart({ config, sessions, active, count, onProject, onPrompt, onTeam }: StartProps) {
  const recent = recentProjects(sessions, { limit: 3 })
  const actions = count
    ? [count > 1 ? t('Compare the materials and list the differences.') : t('Summarize the key points.'), t('Check for omissions and cite the sources.')]
    : [t('Organize my materials'), t('Review code changes')]
  const drafts = count ? actions : [
    t('Organize the materials into a brief with sources and open questions.'),
    t('Review the current changes for errors and missing tests. Do not edit files.'),
  ]
  return (
    <section className="fold-start">
      <div className="fold-hint"><span className="fold-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
        {count ? t('{n} attached', { n: count }) : 'Open Ode'}
      </div>
      <h1>{count ? t('What should we look at first?') : t('What would you like to do?')}</h1>
      {active ? (
        <div className="fold-actions">
          {actions.map((title, i) => <button key={title} onClick={() => onPrompt(drafts[i]!)}>{title} <ArrowUpRight size={16} /></button>)}
          {onTeam && <button type="button" className="fold-start-team" onClick={onTeam}>{t('Work in parallel')} <ArrowUpRight size={16} /></button>}
        </div>
      ) : (
        <>
          <p>{t('Choose a working folder for this conversation.')}</p>
          <div className="fold-actions">
            <button onClick={() => onProject()}><Plus size={16} /> {t('Open folder')}</button>
            {recent.map((r) => <button key={r.cwd} onClick={() => onProject(r.cwd)} title={r.cwd}>{projectName(r.cwd)} <ArrowUpRight size={16} /></button>)}
          </div>
        </>
      )}
      <ConnectCard config={config} compact />
    </section>
  )
}

type MiniProps = Team & {
  sid?: string
  items?: ChatItem[]
  group?: Flock
  busy: boolean
  title: string
  waiting: boolean
  onRestore(): void
}

export function FoldMini({ rows, sid, items, group, busy, title, waiting, onOpen, onAll, onRestore }: MiniProps) {
  const attention = rows.filter((row) => row.state === 'running' || row.state === 'awaiting')
  const checks = useCheckTeam(sid, items, !!group || busy || attention.length > 0)
  const retries = useRetryTeam(sid, items, !!group || busy || waiting || attention.length > 0)
  const wave = !group && !checks && !retries ? activeWave(items) : undefined
  const visible = (attention.length ? attention : rows.slice(-3)).slice(0, 3)
  return (
    <section className="fold-mini" data-flock={!!group || !!checks || !!retries || !!wave} aria-label={t('Fold workspace')}>
      <div className="fold-mini-head">Open Ode</div>
      <button className="fold-restore" onClick={onRestore}><Maximize2 size={15} /> {t('Expand workspace')}</button>
      <div className="fold-mini-task">
        {!group && !checks && !retries && !wave && !visible.length && <FoldSprite size={96} active={busy} />}
        <strong>{title}</strong>
        {!group && !checks && !retries && !wave && <span role="status">{waiting ? t('Needs approval') : busy || attention.length ? t('Working') : t('Idle')}</span>}
      </div>
      {checks ? <FoldCheckLeaf team={checks} />
        : retries ? <FoldRetryLeaf team={retries} rows={rows} onOpen={onOpen} />
        : wave ? <FoldWaveLeaf team={wave} rows={rows} items={items ?? []} onOpen={onOpen} />
        : group ? <FlockPocket group={group} busy={busy} onOpen={onOpen} /> : !!visible.length && <div className="fold-mini-helpers">
        {visible.map((row, i) => (
          <button key={row.id} title={row.description} onClick={() => onOpen(row.id)}>
            <FoldSprite size={58} color={(['blue', 'green', 'orange'] as const)[i]} active={row.state === 'running'} />
            <b>{roleName(row.role)}</b>
            <small>{STATE_LABEL[row.state]}</small>
          </button>
        ))}
      </div>}
      {!checks && rows.length > 0 && <button className="fold-mini-all" onClick={onAll}>{t('All sub-agents')} · {rows.length} <ArrowUpRight size={15} /></button>}
    </section>
  )
}
