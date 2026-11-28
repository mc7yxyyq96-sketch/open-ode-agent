import { ApiError, type AgentClient } from '@ode/client'
import type { MergeStrategy, SessionSummary, WorktreeInfo } from '@ode/server'
import { CircleAlert, ExternalLink, FolderGit2, GitMerge, MessageSquare, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { relTime } from '../lib/dates'
import { isDone, mergePlan, removePlan, sessionFor, slugPreview, STRATEGY_INFO, worktreeBadges, WT_STRATEGIES } from '../lib/worktrees'
import { Spinner } from './Tool'
import { t, tn } from '../i18n'
import { tj } from '../i18n/react'

export interface WorktreesProps {
  client: AgentClient
  cwd: string
  /** bump to re-read (e.g. after a git status refresh) */
  refreshKey?: unknown
  sessions: SessionSummary[]
  /** the worktree the open session runs in */
  currentId?: string
  /** bump to open the "new task" form (palette) */
  newKey?: number
  onNewTask(name: string): Promise<void> | void
  onOpenSession(id: string): void
  onNewSessionIn(dir: string): void
  onChanged(): void
  onError(msg: string): void
  onNotice(msg: string): void
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

type Strip = { id: string; kind: 'merge' | 'remove' }

/**
 * BL-042: task worktrees of this repo. Each task gets its own checkout + branch (`agent/<id>`), so the
 * agent can work while your checkout stays as it is; merge it back with merge / squash / rebase.
 */
export function Worktrees({ client, cwd, refreshKey, sessions, currentId, newKey, onNewTask, onOpenSession, onNewSessionIn, onChanged, onError, onNotice }: WorktreesProps) {
  const [list, setList] = useState<{ root: string | null; worktrees: WorktreeInfo[] } | null>(null)
  const [strip, setStrip] = useState<Strip | null>(null)
  const [strategy, setStrategy] = useState<MergeStrategy>('merge')
  const [commitPending, setCommitPending] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<{ id: string; files: string[] } | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const nameBox = useRef<HTMLInputElement>(null)

  const load = () =>
    client.worktrees(cwd).then(
      (r) => setList(r),
      () => setList({ root: null, worktrees: [] }),
    )
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, cwd, refreshKey])
  useEffect(() => {
    if (newKey) setNaming('')
  }, [newKey])
  useEffect(() => {
    if (naming !== null) nameBox.current?.focus()
  }, [naming === null])

  if (!list || !list.root) return null
  const items = list.worktrees

  async function create() {
    const name = (naming ?? '').trim()
    if (!name || busy) return
    setBusy('new')
    try {
      await onNewTask(name)
      setNaming(null)
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function merge(w: WorktreeInfo) {
    setBusy(w.id)
    setConflicts(null)
    try {
      const r = await client.mergeWorktree(cwd, w.id, { strategy, commitPending: commitPending && w.dirty > 0 })
      onNotice(t('{Done} {commits} from {branch} into {into} · {sha}', { Done: capital(STRATEGY_INFO[r.strategy].done), commits: tn(r.commits, '{n} commit', '{n} commits'), branch: w.branch, into: r.into, sha: r.sha.slice(0, 7) }))
      setStrip(null)
      setCommitPending(false)
      await load()
      onChanged()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflicts' && e.files?.length) setConflicts({ id: w.id, files: e.files })
      else onError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function remove(w: WorktreeInfo) {
    const plan = removePlan(w)
    setBusy(w.id)
    try {
      const r = await client.removeWorktree(cwd, w.id, { force: plan.force })
      onNotice(r.keptBranch ? t('Removed {id} · kept branch {branch}', { id: w.id, branch: r.branch }) : t('Removed {id} and its branch', { id: w.id }))
      setStrip(null)
      await load()
      onChanged()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="wt-section" aria-label={t('Task worktrees')}>
      <div className="git-section-head">
        <FolderGit2 size={12} />
        <span className="git-section-title">{t('Task worktrees')}</span>
        {items.length > 0 && <span className="count">{items.length}</span>}
        <span className="grow" />
        <button className="btn ghost xs wt-new" onClick={() => setNaming((n) => (n === null ? '' : null))} aria-expanded={naming !== null}>
          <Plus size={12} /> {t('New task')}
        </button>
      </div>

      {naming !== null && (
        <form
          className="wt-form pop-in"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <input
            ref={nameBox}
            className="field wt-name"
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setNaming(null))}
            placeholder={t('What should the agent work on?')}
            aria-label={t('Task name')}
            maxLength={120}
          />
          <div className="wt-form-foot">
            <span className="faint xsmall wt-preview">
              {naming.trim() ? (
                tj('branch {branch} · a new session works there; your checkout stays as it is', { branch: <span className="mono">agent/{slugPreview(naming)}</span> })
              ) : (
                t('Gets its own folder and branch, so it never touches your working tree')
              )}
            </span>
            <button type="button" className="icon-btn sm" onClick={() => setNaming(null)} aria-label={t('Cancel')}>
              <X size={13} />
            </button>
            <button type="submit" className="btn sm primary wt-create" disabled={!naming.trim() || busy === 'new'}>
              {busy === 'new' ? <Spinner /> : <Plus size={13} />} {t('Start task')}
            </button>
          </div>
        </form>
      )}

      {!items.length && naming === null && (
        <div className="wt-empty faint xsmall">{t('Run tasks side by side: each gets its own worktree and branch, and you merge the results back here.')}</div>
      )}

      <ul className="wt-list">
        {items.map((w) => {
          const s = sessionFor(sessions, w)
          const open = strip?.id === w.id ? strip.kind : null
          const plan = mergePlan(w, strategy, commitPending, busy === w.id)
          const rm = removePlan(w)
          const c = conflicts?.id === w.id ? conflicts.files : null
          return (
            <li key={w.id} className={`wt-row ${w.id === currentId ? 'current' : ''} ${open ? 'open' : ''}`} data-id={w.id}>
              <div className="wt-main">
                <div className="wt-title-line">
                  <span className="wt-title" title={w.title ?? w.id}>
                    {w.title ?? w.id}
                  </span>
                  {w.id === currentId && <span className="wt-here">{t('this session')}</span>}
                  <span className="grow" />
                  <span className="faint xsmall wt-when">{relTime(w.createdAt)}</span>
                </div>
                <div className="wt-meta">
                  <span className="mono wt-branch" title={w.path}>
                    {w.branch}
                  </span>
                  <span className="faint">{t('from {base}', { base: w.base })}</span>
                  {worktreeBadges(w).map((b) => (
                    <span key={b.kind} className={`wt-badge ${b.kind}`} title={b.title}>
                      {b.text}
                    </span>
                  ))}
                </div>
                {w.commits.length > 0 && !(w.merged && w.mergedUp) && (
                  <ul className="wt-commits">
                    {w.commits.slice(0, 3).map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                    {w.commits.length > 3 && <li className="faint">{t('+{n} more', { n: w.commits.length - 3 })}</li>}
                  </ul>
                )}
              </div>
              <div className="wt-actions">
                {s ? (
                  w.id !== currentId && (
                    <button className="btn ghost xs wt-open" onClick={() => onOpenSession(s.id)} title={t('Open the session working in this worktree')}>
                      <MessageSquare size={12} /> {t('Open')}
                    </button>
                  )
                ) : (
                  !w.missing && (
                    <button className="btn ghost xs wt-open" onClick={() => onNewSessionIn(w.path)} title={t('Start a session in this worktree')}>
                      <ExternalLink size={12} /> {t('Session')}
                    </button>
                  )
                )}
                {!isDone(w) && (
                <button className={`btn xs wt-merge-toggle ${open === 'merge' ? 'on' : ''}`} onClick={() => (setStrip(open === 'merge' ? null : { id: w.id, kind: 'merge' }), setConflicts(null))} disabled={w.missing} aria-expanded={open === 'merge'}>
                  <GitMerge size={12} /> {t('Merge')}
                </button>
                )}
                <button className={`icon-btn sm wt-remove ${open === 'remove' ? 'on' : ''}`} onClick={() => setStrip(open === 'remove' ? null : { id: w.id, kind: 'remove' })} title={t('Remove this worktree')} aria-label={t('Remove worktree {id}', { id: w.id })}>
                  <Trash2 size={13} />
                </button>
              </div>

              {open === 'merge' && (
                <div className="wt-strip pop-in">
                  <div className="seg wt-strategy" role="radiogroup" aria-label={t('Merge strategy')}>
                    {WT_STRATEGIES.map((k) => (
                      <button key={k} data-strategy={k} className={strategy === k ? 'on' : ''} role="radio" aria-checked={strategy === k} onClick={() => setStrategy(k)} title={STRATEGY_INFO[k].hint(w.base)}>
                        {STRATEGY_INFO[k].label}
                      </button>
                    ))}
                  </div>
                  {w.dirty > 0 && (
                    <label className="wt-check">
                      <input type="checkbox" checked={commitPending} onChange={(e) => setCommitPending(e.target.checked)} />
                      {tn(w.dirty, 'Commit the {n} uncommitted file first', 'Commit the {n} uncommitted files first')}
                    </label>
                  )}
                  {c && (
                    <div className="wt-conflicts" role="alert">
                      <CircleAlert size={13} />
                      <div>
                        <div>
                          {tn(c.length, '{n} file would conflict with {base}. Nothing was changed.', '{n} files would conflict with {base}. Nothing was changed.', { base: w.base })}
                        </div>
                        <ul className="mono">
                          {c.slice(0, 6).map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                        </ul>
                        {s && <div className="faint xsmall">{t('Ask the agent in that session to rebase onto {base} and resolve them.', { base: w.base })}</div>}
                      </div>
                    </div>
                  )}
                  <div className="wt-strip-foot">
                    <span className="faint xsmall wt-hint">{plan.hint}</span>
                    <button className="btn sm primary wt-merge-go" onClick={() => merge(w)} disabled={!plan.enabled}>
                      {busy === w.id ? <Spinner /> : <GitMerge size={13} />} {plan.label}
                    </button>
                  </div>
                </div>
              )}
              {open === 'remove' && (
                <div className={`wt-strip pop-in ${rm.force ? 'danger' : ''}`}>
                  <span className="xsmall wt-hint">{rm.warning}</span>
                  <div className="wt-strip-foot">
                    <span className="grow" />
                    <button className="btn sm ghost" onClick={() => setStrip(null)}>
                      {t('Cancel')}
                    </button>
                    <button className={`btn sm ${rm.force ? 'danger' : ''} wt-remove-go`} onClick={() => remove(w)} disabled={busy === w.id}>
                      {busy === w.id ? <Spinner /> : <Trash2 size={13} />} {rm.force ? t('Remove anyway') : t('Remove')}
                    </button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
