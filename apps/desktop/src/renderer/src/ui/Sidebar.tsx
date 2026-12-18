import type { SessionSummary } from '@ode/server'
import {
  BookX,
  GraduationCap,
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Lock,
  FileJson,
  FileText,
  FolderOpen,
  GitFork, 
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings2,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Menu } from './Menu'
import { relTime } from '../lib/dates'
import { cleanTitle, keptOutMark, sessionActions, sessionSections, type SessionAction } from '../lib/sessions'
import { ContextMenu } from './ContextMenu'
import { OdeMark } from './OdeMark'
import { Kbd } from './Menu'
import { modKey, useOutside } from './hooks'
import { forkTooltip } from '../lib/fork'
import { goalBadge, railGoal, type RailGoal } from '../lib/goal'
import { hitWhere, matchCount, snippetParts } from '../lib/find'
import { footFit, footSplit, monogram, railLabel, railListMin } from '../lib/sidebar'
import { openAutoArchive } from '../lib/auto-archive'
import { t } from '../i18n'

export const projectName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd
/** where a session lives — its project folder */
export const placeName = (s: { cwd: string }) => projectName(s.cwd)

const ACTION_ICON: Record<SessionAction, ReactNode> = {
  open: <PanelLeftOpen size={14} />,
  rename: <Pencil size={14} />,
  pin: <Pin size={14} />,
  unpin: <PinOff size={14} />,
  fork: <GitFork size={14} />,
  'export-md': <FileText size={14} />,
  'export-json': <FileJson size={14} />,
  'copy-md': <Copy size={14} />,
  archive: <Archive size={14} />,
  unarchive: <ArchiveRestore size={14} />,
  delete: <Trash2 size={14} />,
  'keep-out': <EyeOff size={14} />,
  'let-in': <Eye size={14} />,
  'lessons-off': <BookX size={14} />,
  'lessons-on': <GraduationCap size={14} />,
}
const ARCHIVE_OPEN = 'agent.sidebar.archivedOpen'


/** Inline title editor: Enter saves, Esc cancels, blur saves. */
function RenameField({ initial, onDone }: { initial: string; onDone(title?: string): void }) {
  const [v, setV] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = (title?: string) => {
    if (done.current) return
    done.current = true
    onDone(title)
  }
  return (
    <div className="s-rename">
      <Pencil size={13} aria-hidden />
      <input
        ref={ref}
        value={v}
        maxLength={200}
        aria-label={t('Session title')}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') (e.preventDefault(), finish(cleanTitle(v, initial)))
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), finish())
        }}
        onBlur={() => finish(cleanTitle(v, initial))}
      />
      <span className="s-rename-hint" aria-hidden>
        ↵
      </span>
    </div>
  )
}

export function Sidebar({
  sessions,
  hits,
  query,
  setQuery,
  activeId,
  onOpen,
  onOpenHit,
  onNew,
  onHome,
  onOpenFolder,
  onDelete,
  onAction,
  onRename,
  renaming,
  setRenaming,
  canNew,
  disabled,
  footer,
  footActions,
  marks,
  rail,
  railWhy,
  peek,
  searchFocus,
  onExpand,
  onCollapse,
  onPin,
  onClosePeek,
  underDialog,
  pastChats,
  learning,
}: {
  /** memory / "Learn from experience" settings: offer "Turn lessons off/on for this chat" */
  learning?: { memory: boolean; lessons: boolean }
  /** other chats can look back at earlier chats (memory + PastChats on): offer "Keep out of past chats" */
  pastChats?: boolean
  /** show the 56px icon rail instead of the full list */
  rail?: boolean
  /** why it's a rail: you collapsed it, or the window is too narrow */
  railWhy?: 'you' | 'auto' | null
  /** the full sidebar floats over the chat (expanded from an auto rail) */
  peek?: boolean
  /** bump to focus the search field */
  searchFocus?: number
  onExpand?(search?: boolean): void
  onCollapse?(): void
  /** keep the full sidebar open even in narrow windows */
  onPin?(): void
  onClosePeek?(): void
  underDialog?: boolean
  /** finished runs you haven't looked at yet */
  marks?: Map<string, 'done' | 'failed'>
  sessions: SessionSummary[]
  hits?: SessionSummary[]
  query: string
  setQuery(q: string): void
  activeId?: string
  onOpen(id: string): void
  /** open a search hit and jump to the matching message */
  onOpenHit?(hit: SessionSummary): void
  onNew(): void
  onHome(): void
  onOpenFolder(): void
  onDelete(id: string): void
  /** pin/unpin, archive/restore, fork, export, copy */
  onAction(id: string, action: Exclude<SessionAction, 'open' | 'rename' | 'delete'>): void
  onRename(id: string, title: string): void
  /** the row whose title is being edited (lifted so the palette can start a rename) */
  renaming?: string
  setRenaming(id: string | undefined): void
  canNew: boolean
  disabled: boolean
  footer?: ReactNode
  /** footer icons that fold into a More menu when the footer runs out of room (rendered before `footer`) */
  footActions?: FootAction[]
}) {
  const [confirm, setConfirm] = useState<string>()
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; from: HTMLElement | null }>()
  const [archivedOpen, setArchivedOpen] = useState(() => localStorage.getItem(ARCHIVE_OPEN) === '1')
  const list = hits ?? sessions
  const sections = useMemo(() => sessionSections(list, { searching: !!hits }), [list, hits])
  const activeArchived = !!sessions.find((s) => s.id === activeId)?.archivedAt
  const toggleArchived = () =>
    setArchivedOpen((o) => {
      localStorage.setItem(ARCHIVE_OPEN, o ? '0' : '1')
      return !o
    })
  const menuSession = menu && list.find((s) => s.id === menu.id)
  const openRow = (s: SessionSummary) => onOpen(s.id)
  const run = (id: string, a: SessionAction) => {
    if (a === 'open') onOpen(id)
    else if (a === 'rename') setRenaming(id)
    else if (a === 'delete') setConfirm(id)
    else onAction(id, a)
  }
  const openMenu = (id: string, x: number, y: number, from: HTMLElement | null) => (setConfirm(undefined), setMenu({ id, x, y, from }))
  const nav = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (searchFocus && !renaming) searchRef.current?.focus()
  }, [searchFocus])
  // a peek closes on Esc and on a click outside it (menus and confirms handle their own Esc first)
  const busyUi = !!underDialog || !!menu || !!confirm || !!renaming
  useOutside(nav, !!peek && !busyUi, () => onClosePeek?.())
  useEffect(() => {
    if (!peek && !confirm) return
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && confirm && !underDialog && !e.defaultPrevented) {
        e.preventDefault()
        e.stopPropagation()
        setConfirm(undefined)
        return
      }
      if (e.key !== 'Escape' || e.defaultPrevented || busyUi || document.querySelector('[aria-modal=true]')) return
      if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return // Esc clears the search first
      e.preventDefault()
      onClosePeek?.()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [peek, busyUi, confirm, underDialog, onClosePeek])

  const railNav = rail && (
      <RailNav
        sessions={sessions}
        activeId={activeId}
        marks={marks}
        why={railWhy}
        searching={!!query.trim()}
        onOpen={onOpen}
        onNew={onNew}
        onHome={onHome}
        onOpenFolder={onOpenFolder}
        onExpand={(search) => onExpand?.(search)}
        canNew={canNew}
        disabled={disabled}
        footer={footer}
        footActions={footActions}
      />
    )
  // the rail keeps its grid column while the full list peeks over the chat
  if (rail && !peek) return railNav
  const full = (
    <nav className={`sidebar ${peek ? 'peek' : ''}`} aria-label={t('Sessions')} ref={nav}>
      <div className="brand-row">
      <button className="brand" onClick={onHome} title={t('Home')} aria-label={t('Home')}>
        <span className="logo" aria-hidden>
          <OdeMark size={18} />
        </span>
        <span className="brand-name">Open Ode Agent</span>
      </button>
      {peek ? (
        <>
          <button className="icon-btn sm side-toggle" onClick={onPin} title={t('Keep the sidebar open (the chat gets narrower)')} aria-label={t('Keep the sidebar open')}>
            <Pin size={14} />
          </button>
          <button className="icon-btn sm side-toggle" onClick={onClosePeek} title={t('Fold back to the rail (Esc)')} aria-label={t('Fold back to the rail')}>
            <PanelLeftClose size={15} />
          </button>
        </>
      ) : (
        onCollapse && (
          <button className="icon-btn sm side-toggle" onClick={onCollapse} title={t('Collapse sidebar ({key})', { key: `${modKey()}B` })} aria-label={t('Collapse sidebar')}>
            <PanelLeftClose size={15} />
          </button>
        )
      )}
      </div>
      <div className="side-actions">
        <button className="side-btn primary" onClick={onNew} disabled={disabled || !canNew} title={t('New session ({key})', { key: `${modKey()}N` })}>
          <MessageSquarePlus size={15} /> {t('New session')}
          <span className="grow" />
          <Kbd>{`${modKey()}N`}</Kbd>
        </button>
        <button className="side-btn" onClick={onOpenFolder} disabled={disabled}>
          <FolderOpen size={15} /> {t('Open folder…')}
        </button>
        <div className="search-field">
          <Search size={13} />
          <input ref={searchRef} type="search" placeholder={t('Search sessions')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('Search sessions')} />
          {query && (
            <button className="icon-btn xs" onClick={() => (setQuery(''), searchRef.current?.focus())} aria-label={t('Clear search')}>
              <X size={12} />
            </button>
          )}
        </div>
        {query.trim() && (
          <div className="search-hint" aria-hidden>
            <code>{t('"exact phrase"')}</code> <code>{t('-exclude')}</code> · {t('titles, messages and tool output')}
          </div>
        )}
      </div>
      <div className="session-list">
        {sections.map((g) => {
          const folded = g.collapsible && !archivedOpen && !activeArchived
          return (
            <section key={g.key} className={`sgroup ${g.key === 'pinned' ? 'pinned' : ''} ${g.collapsible ? 'archived' : ''}`}>
              {g.collapsible ? (
                <h3 className="sgroup-label">
                  <button className={`sgroup-toggle ${folded ? '' : 'open'}`} onClick={toggleArchived} aria-expanded={!folded}>
                    <ChevronRight size={12} className="chev" />
                    <Archive size={12} /> {g.label}
                    <span className="sgroup-count">{g.items.length}</span>
                  </button>
                  <button className="icon-btn sgroup-tools" onClick={() => openAutoArchive('archived')} title={t('Auto-archive…')} aria-label={t('Auto-archive…')} data-testid="sidebar-auto-archive">
                    <Settings2 size={12} />
                  </button>
                </h3>
              ) : (
                <h3 className="sgroup-label">
                  {g.key === 'pinned' && <Pin size={11} className="sgroup-ico" />}
                  {g.label}
                </h3>
              )}
              {!folded &&
                g.items.map((s) => (
                  <div
                    key={s.id}
                    className={`session ${s.id === activeId ? 'active' : ''} ${menu?.id === s.id ? 'menu-open' : ''} ${renaming === s.id ? 'renaming' : ''} ${s.archivedAt ? 'is-archived' : ''}`}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      openMenu(s.id, e.clientX, e.clientY, e.currentTarget.querySelector<HTMLElement>('.s-open'))
                    }}
                  >
                    {confirm === s.id ? (
                      <div className="confirm">
                        <span className="ellipsis">{t('Delete “{title}”?', { title: s.title || t('New session') })}</span>
                        <span className="grow" />
                        <button className="btn xs danger" onClick={() => (setConfirm(undefined), onDelete(s.id))} disabled={s.busy} autoFocus>
                          {t('Delete')}
                        </button>
                        <button className="btn xs ghost" onClick={() => setConfirm(undefined)}>
                          {t('Cancel')}
                        </button>
                      </div>
                    ) : renaming === s.id ? (
                      <RenameField
                        initial={s.title || ''}
                        onDone={(t) => {
                          setRenaming(undefined)
                          if (t) onRename(s.id, t)
                        }}
                      />
                    ) : (
                      <>
                        <button
                          className="s-open"
                          onClick={() => (hits && onOpenHit ? onOpenHit(s) : openRow(s))}
                          onDoubleClick={() => setRenaming(s.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'F2') (e.preventDefault(), setRenaming(s.id))
                            else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                              e.preventDefault()
                              const r = e.currentTarget.getBoundingClientRect()
                              openMenu(s.id, r.left + 24, r.bottom - 4, e.currentTarget)
                            }
                          }}
                          aria-current={s.id === activeId ? 'true' : undefined}
                        >
                          {(() => {
                            // what the session needs from you beats "running"; unseen finishes get a done/failed dot
                            const m = s.attention ?? (s.busy ? 'busy' : s.id !== activeId ? marks?.get(s.id) : undefined)
                            return <span className={`sdot ${m === 'busy' ? 'busy' : m ? `m-${m}` : ''}`} aria-label={m ? t(STATUS_LABEL[m]) : undefined} title={m ? t(STATUS_LABEL[m]) : undefined} />
                          })()}
                          <span className="s-main">
                            <span className="s-title">
                              {s.title || t('New session')}
                            </span>
                            {s.snippet ? (
                              <span className="s-snippet">
                                {hitWhere(s) && hitWhere(s) !== 'title' && <span className={`s-where ${hitWhere(s)}`}>{t(hitWhere(s)!)}</span>}
                                {snippetParts(s.snippet, s.snippetRanges).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
                              </span>
                            ) : (
                              <span className="s-meta">
                                {s.forkedFrom && (
                                  <span className="s-fork" title={forkTooltip(s)} aria-label={forkTooltip(s)}>
                                    <GitFork size={11} />
                                  </span>
                                )}
                                {placeName(s)}
                              </span>
                            )}
                          </span>
                          {hits && matchCount(s.matchCount) && (
                            <span className="s-count" title={t('{n} matching messages', { n: s.matchCount ?? 0 })}>
                              {matchCount(s.matchCount)}
                            </span>
                          )}
                          {!s.attention &&
                            (() => {
                              const b = goalBadge(s.goal)
                              return b ? (
                                <span className={`s-goal t-${b.tone}`} title={b.title} aria-label={b.title}>
                                  {b.running ? <Loader2 size={10} className="spin" /> : <Target size={10} />}
                                  {b.text}
                                </span>
                              ) : null
                            })()}
                          {s.attention && (
                            <span className={`s-flag f-${s.attention}`} title={s.attention === 'approval' ? t('Waiting for your approval') : t('Waiting for your answer')}>
                              {s.attention === 'approval' ? t('Approve') : t('Answer')}
                            </span>
                          )}
                          {hits && s.archivedAt && <span className="s-badge">{t('Archived')}</span>}
                          {!hits && s.archivedBy === 'auto' && s.archivedAt && <span className="s-auto" title={t('Archived automatically — a new message brings it back')}>{t('Auto')}</span>}
                          {(() => {
                            const k = keptOutMark(s, { pastChats })
                            return k ? (
                              <span className="s-kept" title={k} aria-label={k} data-testid="s-kept">
                                <Lock size={10} />
                              </span>
                            ) : null
                          })()}
                          {s.pinnedAt && !s.archivedAt && (
                            <span className="s-pin" title={t('Pinned')} aria-label={t('Pinned')}>
                              <Pin size={11} />
                            </span>
                          )}
                          <span className="s-time">{relTime(s.updatedAt ?? s.createdAt)}</span>
                        </button>
                        <button
                          className="s-more icon-btn xs"
                          title={t('More actions')}
                          aria-label={t('More actions')}
                          aria-haspopup="menu"
                          aria-expanded={menu?.id === s.id}
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect()
                            menu?.id === s.id ? setMenu(undefined) : openMenu(s.id, r.left, r.bottom + 4, e.currentTarget)
                          }}
                        >
                          <MoreHorizontal size={14} />
                        </button>
                      </>
                    )}
                  </div>
                ))}
            </section>
          )
        })}
        {hits && !hits.length && <div className="side-empty">{t('No sessions match “{query}”.', { query })}</div>}
        {!hits && !sessions.length && <div className="side-empty">{t('No sessions yet. Open a folder to start.')}</div>}
      </div>
      <SideFoot axis="x" actions={footActions}>
        {footer}
      </SideFoot>
      {menu && menuSession && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t('Actions for {title}', { title: menuSession.title || t('session') })}
          returnFocus={menu.from}
          items={sessionActions(menuSession, { active: menuSession.id === activeId, pastChats, learning }).map((a) => ({
            id: a.id,
            label: t(a.label),
            icon: ACTION_ICON[a.id],
            hint: a.hint,
            section: t(a.section),
            danger: a.danger,
            disabled: a.disabled,
            title: a.reason && t(a.reason),
          }))}
          onSelect={(a) => run(menuSession.id, a as SessionAction)}
          onClose={() => setMenu(undefined)}
        />
      )}
    </nav>
  )
  return rail ? (
    <>
      {railNav}
      {full}
    </>
  ) : (
    full
  )
}

type Status = 'approval' | 'question' | 'busy' | 'done' | 'failed'
const STATUS_LABEL: Record<Status, string> = { approval: 'needs your approval', question: 'has a question for you', busy: 'running', done: 'finished — not seen yet', failed: 'failed — not seen yet' }
/** the latest goal around a rail monogram: one arc per acceptance round, plus a corner glyph once decided. */
function RailGoalRing({ goal }: { goal: RailGoal }) {
  return (
    <>
      <svg className={`rail-goal-ring t-${goal.tone} ${goal.running ? 'running' : ''}`} viewBox="0 0 36 36" width="36" height="36" aria-hidden>
        {goal.arcs.map((a) => (
          <circle key={a.round} className={`arc a-${a.state}`} cx="18" cy="18" r="16.5" strokeDasharray={a.dasharray} strokeDashoffset={a.dashoffset} />
        ))}
      </svg>
      {goal.glyph && (
        <span className={`rail-goal-glyph t-${goal.tone}`} aria-hidden>
          {goal.glyph === 'check' ? <Check size={8} strokeWidth={3.5} /> : goal.glyph === 'x' ? <X size={8} strokeWidth={3.5} /> : '?'}
        </span>
      )}
    </>
  )
}

/** one sidebar footer icon; `rank` 0 folds last, `keep` never folds. */
export type FootAction = {
  id: string
  icon: ReactNode
  /** aria-label and the More menu's label */
  label: string
  title?: string
  rank: number
  keep?: boolean
  /** a live state (e.g. remote access is on): accent colour inline, a dot on More when folded */
  on?: boolean
  className?: string
  testid?: string
  onClick(): void
}

/**
 * the footer row (full sidebar, `x`) or column (rail, `y`). Icons that don't fit fold into a
 * More menu, least used first, so the version button / Expand never get pushed out of view.
 */
/**
 * ui-simple (after the Codex / Claude desktop sidebars): the footer keeps only the security and memory icons, the language button
 * and the version; theme, connections and the rest sit in its More menu.
 */
export const FOOT_QUIET_KEEP = new Set(['security', 'memory'])
/** how many foldable icons may stay inline next to the kept ones (0 = all in More) */
export const FOOT_QUIET_MAX = 0

function SideFoot({ axis, actions: all = [], sessions = 0, children }: { axis: 'x' | 'y'; actions?: FootAction[]; sessions?: number; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const actions = all.map((a) => (a.keep && !FOOT_QUIET_KEEP.has(a.id) ? { ...a, keep: false } : a))
  const foldable = actions.filter((a) => !a.keep)
  const [keep, setKeep] = useState(foldable.length)
  const n = foldable.length
  useLayoutEffect(() => {
    const foot = ref.current
    const host = foot?.parentElement
    if (!foot || !host) return
    const measure = () => {
      const size = (e: Element) => {
        const b = e.getBoundingClientRect()
        return axis === 'x' ? b.width : b.height
      }
      const cs = getComputedStyle(foot)
      const gap = parseFloat(axis === 'x' ? cs.columnGap : cs.rowGap) || 0
      const pad = axis === 'x' ? parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) : parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth)
      const kids = [...foot.children].filter((c) => getComputedStyle(c).display !== 'none')
      let content = 0
      let step = 0
      let movable = 0
      for (const c of kids) {
        const grow = c.classList.contains('grow')
        const sz = grow ? 0 : size(c)
        content += sz
        if (c.hasAttribute('data-foot-fold') || c.classList.contains('side-more')) (movable++, (step = step || sz + gap))
      }
      content += gap * Math.max(0, kids.length - 1)
      const fixed = content - movable * step
      let avail: number
      if (axis === 'x') avail = foot.clientWidth - pad
      else {
        const list = host.querySelector('.rail-list')
        const top = list ? list.getBoundingClientRect().top - host.getBoundingClientRect().top : 0
        avail = host.clientHeight - top - railListMin(sessions) - pad
      }
      setKeep(footFit({ avail, fixed, step, n }))
    }
    // the host (window resizes) and every footer item (the version text arrives late, More appears…)
    if (typeof ResizeObserver === 'undefined') return measure() // jsdom
    const ro = new ResizeObserver(measure)
    ro.observe(host)
    for (const c of foot.children) ro.observe(c)
    return () => ro.disconnect()
  })
  const { inline, folded } = footSplit(foldable, Math.min(keep, FOOT_QUIET_MAX))
  const shown = new Set(inline)
  return (
    <div className={`side-foot ${axis === 'y' ? 'rail-foot' : ''}`} ref={ref}>
      {actions
        .filter((a) => a.keep || shown.has(a))
        .map((a) => (
          <button key={a.id} className={`icon-btn ${a.className ?? ''} ${a.on ? 'on' : ''}`} onClick={a.onClick} title={a.title ?? a.label} aria-label={a.label} data-testid={a.testid} data-foot-fold={a.keep ? undefined : ''}>
            {a.icon}
          </button>
        ))}
      {folded.length > 0 && (
        <Menu
          label={t('More')}
          placement="top"
          width={230}
          className="side-more"
          items={folded.map((a) => ({ id: a.id, label: a.label, icon: a.icon, hint: a.on ? t('On') : undefined }))}
          onSelect={(id) => folded.find((a) => a.id === id)?.onClick()}
          trigger={({ toggle, ref: r, ...p }) => (
            <button ref={r} {...p} className="icon-btn side-more-btn" onClick={toggle} title={t('More: {items}', { items: folded.map((a) => a.label).join(', ') })} aria-label={t('More')} data-testid="side-more">
              <MoreHorizontal size={15} />
              {folded.some((a) => a.on) && <span className="side-more-dot" aria-hidden />}
            </button>
          )}
        />
      )}
      {children}
    </div>
  )
}

/** How many recent sessions the rail lists (pinned first; ones that need you are always included). */
const RAIL_MAX = 12

/** the folded sidebar. Same actions as the full one, one monogram per recent session. */
function RailNav({
  sessions,
  activeId,
  marks,
  why,
  searching,
  onOpen,
  onNew,
  onHome,
  onOpenFolder,
  onExpand,
  canNew,
  disabled,
  footer,
  footActions,
}: {
  sessions: SessionSummary[]
  activeId?: string
  marks?: Map<string, 'done' | 'failed'>
  why?: 'you' | 'auto' | null
  searching: boolean
  onOpen(id: string): void
  onNew(): void
  onHome(): void
  onOpenFolder(): void
  onExpand(search?: boolean): void
  canNew: boolean
  disabled: boolean
  footer?: ReactNode
  /** footer icons that fold into a More menu when the footer runs out of room (rendered before `footer`) */
  footActions?: FootAction[]
}) {
  const list = useMemo(() => {
    const live = sessions.filter((s) => !s.archivedAt)
    const pinned = live.filter((s) => s.pinnedAt)
    const rest = live.filter((s) => !s.pinnedAt)
    const top = [...pinned, ...rest].slice(0, RAIL_MAX)
    // anything waiting on you shows even if it's older than the cut
    for (const s of rest.slice(RAIL_MAX)) if (s.attention || s.busy) top.push(s)
    return top
  }, [sessions])
  const expandTitle = why === 'auto' ? t('Show the sessions list (the window is narrow, so it floats over the chat)') : t('Expand sidebar ({key})', { key: `${modKey()}B` })
  return (
    <nav className="sidebar rail" aria-label={t('Sessions')}>
      <button className="brand rail-btn" onClick={onHome} title={t('Home')} aria-label={t('Home')}>
        <span className="logo" aria-hidden>
          <OdeMark size={18} />
        </span>
      </button>
      <div className="rail-actions">
        <button className="icon-btn rail-btn primary" onClick={onNew} disabled={disabled || !canNew} title={t('New session ({key})', { key: `${modKey()}N` })} aria-label={t('New session')}>
          <MessageSquarePlus size={16} />
        </button>
        <button className="icon-btn rail-btn" onClick={onOpenFolder} disabled={disabled} title={t('Open folder… ({key})', { key: `${modKey()}O` })} aria-label={t('Open folder')}>
          <FolderOpen size={16} />
        </button>
        <button className={`icon-btn rail-btn ${searching ? 'on' : ''}`} onClick={() => onExpand(true)} title={searching ? t('Search sessions (a search is active)') : t('Search sessions')} aria-label={t('Search sessions')}>
          <Search size={16} />
          {searching && <span className="rail-dot" aria-hidden />}
        </button>
      </div>
      <div className="rail-list" role="list" aria-label={t('Recent sessions')}>
        {list.map((s) => {
          const st: Status | undefined = s.attention ?? (s.busy ? 'busy' : s.id !== activeId ? marks?.get(s.id) : undefined)
          const goal = railGoal(s.goal)
          const label = railLabel({ title: s.title, project: placeName(s), status: st && t(STATUS_LABEL[st]), goal: goal?.label })
          return (
            <button
              key={s.id}
              role="listitem"
              className={`rail-session ${s.id === activeId ? 'active' : ''} ${s.pinnedAt ? 'pinned' : ''}`}
              onClick={() => onOpen(s.id)}
              title={label}
              aria-label={label}
              aria-current={s.id === activeId ? 'true' : undefined}
            >
              <span className="rail-mono" aria-hidden>
                {monogram(s.title, placeName(s))}
              </span>
              {goal && <RailGoalRing goal={goal} />}
              {/* a running goal's ring already says "busy"; the dot would sit on its first arc */}
              {st && !(st === 'busy' && goal?.running) && <span className={`sdot rail-status ${st === 'busy' ? 'busy' : `m-${st}`}`} aria-hidden />}
            </button>
          )
        })}
      </div>
      <SideFoot axis="y" actions={footActions} sessions={list.length}>
        {footer}
        <button className="icon-btn rail-expand" onClick={() => onExpand()} title={expandTitle} aria-label={t('Expand sidebar')}>
          <PanelLeftOpen size={15} />
        </button>
      </SideFoot>
    </nav>
  )
}
