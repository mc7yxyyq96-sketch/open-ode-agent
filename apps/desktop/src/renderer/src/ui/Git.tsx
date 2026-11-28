import { parseUnifiedDiff, type AgentClient, type DiffLine } from '@ode/client'
import type { GitFile, GitStatus } from '@ode/server'
import { ArrowDown, ArrowUp, Archive, ChevronRight, CircleAlert, CircleCheck, FileCode2, FileDiff, GitBranch, GitCommitHorizontal, Minus, Plus, RotateCw, Sparkles, TriangleAlert } from 'lucide-react'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { relTime } from '../lib/dates'
import { changeCount, commitPlan, KIND_LABEL, KIND_LETTER, lineTotals, rowKey, sections, SECTION_LABEL, splitPath, subjectInfo, SUBJECT_MAX, type GitSection } from '../lib/git'
import { Diff } from './Diff'
import { PeekCtx } from './FilePeek'
import { gitPeekLine, repoToCwd } from '../lib/peek-tools'
import { modKey } from './hooks'
import { Kbd } from './Menu'
import { Spinner } from './Tool'
import { Worktrees, type WorktreesProps } from './Worktrees'
import { t, tn } from '../i18n'
import { tj } from '../i18n/react'

type DiffState = { loading?: boolean; lines?: DiffLine[]; binary?: boolean; truncated?: boolean; error?: string }

export interface GitPanelProps {
  client: AgentClient
  cwd: string
  sessionId?: string
  status: GitStatus | null | undefined
  onStatus(st: GitStatus | null): void
  onError(msg: string): void
  onNotice(msg: string): void
  /** bump to focus the message box (palette "Commit…") */
  focusKey?: number
  /** bump to draft a message right away (palette "Draft commit message") */
  draftKey?: number
  /** open the review dialog on the working tree (BL-041) */
  onReview?(): void
  /** BL-042: task worktrees section (omitted: not shown) */
  worktrees?: Omit<WorktreesProps, 'client' | 'cwd' | 'refreshKey' | 'onError' | 'onNotice' | 'onChanged'>
}

/** The source control panel: local changes only (no hosted-forge tabs). */
export function GitPanel(props: GitPanelProps) {
  return <GitChanges {...props} />
}

/** BL-040: branch + upstream summary, staged/unstaged/untracked files with stage toggles and inline diffs, and a commit box with an AI-drafted message. Never pushes. */
let lastOpen: { cwd: string; key: string } | null = null

function GitChanges({ client, cwd, sessionId, status, onStatus, onError, onNotice, focusKey, draftKey, onReview, worktrees }: GitPanelProps) {
  // BL-106c: the expanded file survives a trip to the code peek and back (the panel remounts)
  const [open, setOpenRaw] = useState<string | null>(() => (lastOpen?.cwd === cwd ? lastOpen.key : null))
  const setOpen = (f: string | null | ((o: string | null) => string | null)) =>
    setOpenRaw((o) => {
      const n = typeof f === 'function' ? f(o) : f
      lastOpen = n ? { cwd, key: n } : null
      return n
    })
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [drafting, setDrafting] = useState(false)
  const [last, setLast] = useState<{ sha: string; subject: string; files: number } | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  // grow the message box with its text (CSS caps it)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [message])
  // diffs go stale when the status changes
  useEffect(() => setDiffs({}), [status])
  useEffect(() => {
    if (focusKey) box.current?.focus()
  }, [focusKey])
  useEffect(() => {
    if (draftKey) void draft()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey])
  // drop the success card once HEAD moves on (another commit, a checkout)
  useEffect(() => {
    const head = status?.lastCommit?.sha
    if (last && head && !last.sha.startsWith(head) && !head.startsWith(last.sha)) setLast(null)
  }, [status, last])

  useEffect(() => {
    if (!open || diffs[open]) return
    const [kind, ...rest] = open.split(':')
    const p = rest.join(':')
    setDiffs((d) => ({ ...d, [open]: { loading: true } }))
    client.gitDiff(cwd, p, kind === 'staged').then(
      (r) => setDiffs((d) => ({ ...d, [open]: { lines: parseUnifiedDiff(r.diff), binary: r.binary, truncated: r.truncated } })),
      (e) => setDiffs((d) => ({ ...d, [open]: { error: e.message } })),
    )
  }, [open, diffs, client, cwd])

  // BL-106c: line numbers (and the file icon) open the code peek; staged lines are mapped to the working tree
  const peekCtx = useContext(PeekCtx)
  async function peekAt(kind: GitSection, f: GitFile, row?: number) {
    if (!peekCtx || !status) return
    const p = repoToCwd(status.root, cwd, f.path)
    const d = diffs[rowKey(kind, f.path)]
    const changed = (d?.lines ?? []).flatMap((l) => (l.sign === '+' && l.n ? [Number(l.n)] : []))
    const marks = kind === 'staged' ? undefined : changed
    let at: { line: number; note?: string } | undefined
    if (row !== undefined && d?.lines) {
      let unstaged: string | undefined
      if (kind === 'staged' && status.unstaged.some((u) => u.path === f.path)) unstaged = await client.gitDiff(cwd, f.path, false).then((r) => r.diff, () => undefined)
      at = gitPeekLine(d.lines, row, kind === 'staged', unstaged)
    } else if (kind !== 'staged' && changed[0]) at = { line: changed[0] }
    peekCtx.open({ path: p, ...(at ? { line: at.line } : {}), ...(marks?.length ? { marks, markLabel: t('changed line') } : {}), ...(at?.note ? { note: at.note } : {}), from: { kind: 'git' } })
  }

  async function refresh() {
    setBusy('refresh')
    try {
      onStatus((await client.gitStatus(cwd)).status)
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function toggle(paths: string[], stage: boolean, key: string) {
    setBusy(key)
    try {
      const r = stage ? await client.gitStage(cwd, paths) : await client.gitUnstage(cwd, paths)
      onStatus(r.status)
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function draft() {
    if (!sessionId || drafting) return
    setDrafting(true)
    try {
      const r = await client.gitDraft(sessionId)
      setMessage(r.message)
      // land on the subject line, ready to edit
      requestAnimationFrame(() => {
        const el = box.current
        if (!el) return
        el.focus()
        el.setSelectionRange(0, 0)
        el.scrollTop = 0
      })
    } catch (e) {
      onError(t("Couldn't draft a message: {error}", { error: (e as Error).message }))
    } finally {
      setDrafting(false)
    }
  }

  const plan = commitPlan(status, message, !!busy || drafting)
  async function commit() {
    if (!plan.enabled) return
    setBusy('commit')
    try {
      const r = await client.gitCommit(cwd, message, { all: plan.all })
      onStatus(r.status)
      setLast({ sha: r.sha, subject: r.subject, files: r.files })
      setMessage('')
      setOpen(null)
      onNotice(t('Committed {sha} · {subject}', { sha: r.sha.slice(0, 7), subject: r.subject }))
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (status === undefined)
    return (
      <div className="panel-empty">
        <Spinner /> {t('Reading git status…')}
      </div>
    )
  if (status === null)
    return (
      <div className="panel-empty">
        {tj("This folder isn't inside a git repository. Run {cmd} to track changes here.", { cmd: <code>git init</code> })}
      </div>
    )

  const n = changeCount(status)
  const groups = sections(status)
  const all = [...status.conflicted, ...status.staged, ...status.unstaged, ...status.untracked]
  const tot = lineTotals(all)
  const subj = subjectInfo(message)

  return (
    <div className="git">
      <div className={`git-head ${status.operation || status.conflicted.length ? 'warn' : ''}`}>
        <div className="git-branch">
          <GitBranch size={14} />
          <span className="git-branch-name mono" title={status.branch ?? status.head}>
            {status.branch ?? (status.head ? `${status.head}` : t('no commits'))}
          </span>
          {status.detached && <span className="git-tag">{t('detached')}</span>}
          <span className="grow" />
          {onReview && (
            <button className="btn ghost sm git-review" onClick={onReview} title={t('Review the working tree and comment on lines')}>
              <FileDiff size={13} /> {t('Review')}
            </button>
          )}
          <button className="icon-btn sm" onClick={refresh} disabled={busy === 'refresh'} title={t('Refresh status')} aria-label={t('Refresh git status')}>
            {busy === 'refresh' ? <Spinner /> : <RotateCw size={13} />}
          </button>
        </div>
        <div className="git-sync">
          {status.upstream ? (
            <>
              <span className="mono faint git-upstream" title={t('Upstream branch')}>
                {status.upstream}
              </span>
              <span className={`git-ab ${status.ahead ? 'on' : ''}`} title={tn(status.ahead, '{n} local commit not on {upstream}', '{n} local commits not on {upstream}', { upstream: status.upstream })}>
                <ArrowUp size={11} />
                {status.ahead}
              </span>
              <span className={`git-ab behind ${status.behind ? 'on' : ''}`} title={tn(status.behind, '{n} commit on {upstream} not here', '{n} commits on {upstream} not here', { upstream: status.upstream })}>
                <ArrowDown size={11} />
                {status.behind}
              </span>
            </>
          ) : (
            <span className="faint">{status.branch ? t('No upstream branch') : t('Not on a branch')}</span>
          )}
          {status.stashes > 0 && (
            <span className="git-tag" title={t('Stash entries')}>
              <Archive size={10} /> {tn(status.stashes, '{n} stash', '{n} stashes')}
            </span>
          )}
        </div>
        {status.lastCommit && (
          <div className="git-lastline" title={status.lastCommit.subject}>
            <GitCommitHorizontal size={13} />
            <span className="mono git-sha">{status.lastCommit.sha.slice(0, 7)}</span>
            <span className="git-subject">{status.lastCommit.subject}</span>
            <span className="faint git-when">{relTime(status.lastCommit.at)}</span>
          </div>
        )}
        {status.operation && (
          <div className="git-op">
            <TriangleAlert size={13} /> {t('A {op} is in progress. Finish or abort it in a terminal; committing here is limited to resolving it.', { op: status.operation })}
          </div>
        )}
      </div>

      {last && (
        <div className="git-last" role="status">
          <CircleCheck size={15} />
          <div>
            <div>
              {tj(t('Committed {sha} · {files}', { files: tn(last.files, '{n} file', '{n} files') }), { sha: <span className="mono">{last.sha.slice(0, 7)}</span> })}
            </div>
            <div className="faint xsmall">{last.subject}</div>
            <div className="faint xsmall">{t("Nothing was pushed. Push from a terminal when you're ready.")}</div>
          </div>
        </div>
      )}

      {n === 0 ? (
        !last && (
          <div className="git-clean">
            <CircleCheck size={18} />
            <div>
              <div>{t('Working tree clean')}</div>
              <div className="faint xsmall">{t('Changes the agent makes show up here to review, stage and commit.')}</div>
            </div>
          </div>
        )
      ) : (
        <>
          <div className="git-summary">
            <span>{tn(n, '{n} changed file', '{n} changed files')}</span>
            {(tot.adds > 0 || tot.dels > 0) && (
              <span className="git-lines mono">
                <span className="add">+{tot.adds}</span> <span className="del">−{tot.dels}</span>
              </span>
            )}
            <span className="grow" />
            <span className="git-meter" aria-hidden>
              {groups.map((g) => (
                <span key={g.kind} className={`seg ${g.kind}`} style={{ flexGrow: g.files.length }} />
              ))}
            </span>
          </div>
          {groups.map((g) => (
            <Section
              key={g.kind}
              onPeek={peekCtx ? (f, line) => void peekAt(g.kind, f, line) : undefined}
              kind={g.kind}
              files={g.files}
              open={open}
              diffs={diffs}
              busy={busy}
              onOpen={(k) => setOpen((o) => (o === k ? null : k))}
              onToggle={(paths, key) => toggle(paths, g.kind !== 'staged', key)}
            />
          ))}
        </>
      )}

      {n > 0 && (
        <div className="git-compose">
          <div className="git-msg-wrap">
            <textarea
              ref={box}
              className="git-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') (e.preventDefault(), void commit())
              }}
              placeholder={`${t('Commit message')}\n\n${t('Subject on the first line, details below.')}`}
              rows={4}
              spellCheck
              aria-label={t('Commit message')}
              disabled={drafting}
            />
            {drafting && (
              <div className="git-drafting">
                <Spinner /> {status.staged.length ? t('Drafting from the staged diff…') : t('Drafting from the working-tree diff…')}
              </div>
            )}
          </div>
          <div className="git-msg-facts">
            {message.trim() ? (
              <span className={`git-len ${subj.tone}`} title={t('Keep the subject under {n} characters', { n: SUBJECT_MAX })}>
                {subj.length}/{SUBJECT_MAX}
              </span>
            ) : (
              <span className="faint">{t('AI drafts read only the diff and never commit by themselves')}</span>
            )}
            {subj.needsBlank && <span className="git-len long">{t('add a blank line after the subject')}</span>}
          </div>
          <div className="git-actions">
            <button className="btn sm git-draft" onClick={draft} disabled={!sessionId || drafting || !!status.conflicted.length} title={sessionId ? t('Draft a message with the session model from the diff (you edit it before committing)') : t('Start a session to draft with AI')}>
              {drafting ? <Spinner /> : <Sparkles size={13} />}
              {message.trim() ? t('Redraft') : t('Draft with AI')}
            </button>
            <span className="grow" />
            <button className="btn sm primary git-commit" onClick={commit} disabled={!plan.enabled} title={plan.hint}>
              {busy === 'commit' ? <Spinner /> : <GitCommitHorizontal size={14} />}
              {plan.label}
              <Kbd>{`${modKey()}↵`}</Kbd>
            </button>
          </div>
          <div className="git-hint faint xsmall">{plan.hint} · {t('commits stay local, nothing is pushed')}</div>
        </div>
      )}

      {worktrees && <Worktrees client={client} cwd={cwd} refreshKey={status} onError={onError} onNotice={onNotice} onChanged={() => void refresh()} {...worktrees} />}
    </div>
  )
}

function Section({ kind, files, open, diffs, busy, onOpen, onToggle, onPeek }: { kind: GitSection; files: GitFile[]; open: string | null; diffs: Record<string, DiffState>; busy: string | null; onOpen(key: string): void; onToggle(paths: string[], key: string): void; onPeek?(f: GitFile, row?: number): void }) {
  const stage = kind !== 'staged'
  const allKey = `all:${kind}`
  return (
    <section className="git-section" data-kind={kind}>
      <div className="git-section-head">
        {kind === 'conflicted' && <CircleAlert size={13} />}
        <span className="git-section-title">{SECTION_LABEL[kind]}</span>
        <span className="count">{files.length}</span>
        <span className="grow" />
        {kind !== 'conflicted' && (
          <button className={`btn ghost xs ${stage ? 'git-stage-all' : 'git-unstage-all'}`} onClick={() => onToggle(files.map((f) => f.path), allKey)} disabled={!!busy}>
            {busy === allKey ? <Spinner /> : stage ? <Plus size={12} /> : <Minus size={12} />}
            {stage ? t('Stage all') : t('Unstage all')}
          </button>
        )}
      </div>
      <ul className="git-files">
        {files.map((f) => {
          const key = rowKey(kind, f.path)
          const { name, dir } = splitPath(f.path)
          const d = diffs[key]
          const isOpen = open === key
          return (
            <li key={key} className={`git-file ${isOpen ? 'open' : ''}`} data-path={f.path}>
              <div className="git-file-row">
                <button className="git-file-main" onClick={() => onOpen(key)} aria-expanded={isOpen} title={f.from ? `${f.from} → ${f.path}` : f.path}>
                  <ChevronRight size={12} className="chev" />
                  <span className={`git-kind ${f.kind}`} title={KIND_LABEL[f.kind]}>
                    {KIND_LETTER[f.kind]}
                  </span>
                  <span className={`git-name ${f.kind === 'deleted' ? 'gone' : ''}`}>{name}</span>
                  {dir && <span className="git-dir">{dir}</span>}
                  {f.binary ? (
                    <span className="git-n faint">{t('bin')}</span>
                  ) : (
                    (f.adds || f.dels) ? (
                      <span className="git-n mono">
                        {!!f.adds && <span className="add">+{f.adds}</span>}
                        {!!f.dels && <span className="del">−{f.dels}</span>}
                      </span>
                    ) : null
                  )}
                </button>
                {onPeek && f.kind !== 'deleted' && (
                  <button className="icon-btn sm git-peek" onClick={() => onPeek(f)} title={t('Open the file read-only (click a line number to jump there)')} aria-label={t('Peek {path}', { path: f.path })}>
                    <FileCode2 size={13} />
                  </button>
                )}
                {kind !== 'conflicted' && (
                  <button className={`icon-btn sm git-toggle ${stage ? 'stage' : 'unstage'}`} onClick={() => onToggle([f.path], key)} disabled={!!busy} title={stage ? t('Stage') : t('Unstage')} aria-label={stage ? t('Stage {path}', { path: f.path }) : t('Unstage {path}', { path: f.path })}>
                    {busy === key ? <Spinner /> : stage ? <Plus size={13} /> : <Minus size={13} />}
                  </button>
                )}
              </div>
              {isOpen && (
                <div className="git-diff">
                  {!d || d.loading ? (
                    <div className="panel-empty">
                      <Spinner /> {t('Loading diff…')}
                    </div>
                  ) : d.error ? (
                    <div className="panel-empty">{d.error}</div>
                  ) : d.binary ? (
                    <div className="panel-empty">{t('Binary file. No text diff.')}</div>
                  ) : !d.lines?.length ? (
                    <div className="panel-empty">{f.kind === 'deleted' ? t('Empty file deleted.') : t('No textual changes (mode or rename only).')}</div>
                  ) : (
                    <>
                      <Diff lines={d.lines} file={f.path} mode="unified" interact={onPeek && f.kind !== 'deleted' ? { onPeek: (i) => onPeek(f, i) } : undefined} />
                      {d.truncated && <div className="faint xsmall git-trunc">{t('Diff clipped. Open the file for the rest.')}</div>}
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
