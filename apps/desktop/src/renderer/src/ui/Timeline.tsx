import type { AgentClient } from '@ode/client'
import type { TimelineResponse, UndoRewindResponse } from '@ode/server'
import { CornerUpLeft, CornerUpRight, FileText, GitCommitVertical, History, KeyRound, Loader2, Milestone, SquareTerminal, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t, tn } from '../i18n'
import { serverError } from '../lib/core-text'
import { relTime } from '../lib/dates'
import { RewindDiff } from './RewindDiff'
import type { ShellChange } from '@ode/core'

/** INV-2f: the chat header's 「时间线」 button */
export function TimelineButton(props: { onClick(): void }) {
  return (
    <button className="icon-btn sm timeline-btn" data-timeline-btn onClick={props.onClick} aria-label={t('Timeline')} title={t('Timeline: every message and step you can go back to, and the restore points')}>
      <Milestone size={14} />
    </button>
  )
}

/** what a turn did in the terminal: `终端：工作目录 sub · NODE_ENV=test · API_TOKEN（值不显示）` (secret values never shown) */
const shellText = (c: ShellChange) =>
  t('Agent shell: {what}', {
    what: [c.cwd ? t('working directory {dir}', { dir: c.cwd.to || t('(project folder)') }) : '', ...c.env.map((e) => (e.secret ? `${e.name} ${t('secret (value hidden)')}` : e.to === undefined ? `${e.name} ${t('unset')}` : `${e.name}=${e.to}`))].filter(Boolean).join(' · '),
  })

const POINT_LABEL = { rewind: 'Rewind', step: 'Step rewind', undo: 'Undone rewind', edit: 'Hand edit' } as const // FE-a: a save from the file panel

/**
 * INV-2f 「时光倒流」 slice 6: the chat's timeline — every message (newest first) with the files its turn changed, its edit
 * steps and what it did in the terminal, each with 「回退…」 / 「回到这一步之前」 (the usual dialog), and the restore
 * points: undo a rewind, or redo an undone one. File rows open a diff preview.
 */
export function TimelinePanel(props: { client: AgentClient; sessionId: string; busy: boolean; onClose(): void; onRewind(index: number, step?: string): void; onUndone(r: UndoRewindResponse): void }) {
  const { client, sessionId, busy, onClose } = props
  const [tl, setTl] = useState<TimelineResponse>()
  const [error, setError] = useState<string>()
  const [working, setWorking] = useState<number>()
  const load = () =>
    client.timeline(sessionId).then(
      (r) => setTl(r),
      (e) => setError(serverError(String(e?.message ?? e))),
    )
  useEffect(() => {
    void load()
  }, [client, sessionId])
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), onClose())
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  async function undo(id: number) {
    setWorking(id)
    setError(undefined)
    try {
      props.onUndone(await client.undoRewind(sessionId, id))
      await load()
    } catch (e: any) {
      setError(serverError(String(e?.message ?? e)))
    }
    setWorking(undefined)
  }
  const stop = busy ? t('Stop the running turn first') : undefined
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet timeline-panel pop-in" role="dialog" aria-label={t('Timeline')} aria-modal="true" data-timeline>
        <h2>
          <Milestone size={16} /> {t('Timeline')}
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} aria-label={t('Close')}>
            <X size={14} />
          </button>
        </h2>
        {!tl && !error && (
          <div className="rw-loading">
            <Loader2 size={14} className="spin" /> {t('Looking at what changed…')}
          </div>
        )}
        {error && <div className="rw-note danger">{error}</div>}
        {tl && (
          <div className="tl-body">
            {tl.points.length > 0 && (
              <section className="tl-points" data-tl-points>
                <div className="rw-label">{t('Restore points')}</div>
                {tl.points.map((p) => (
                  <div key={p.id} className="tl-point" data-tl-point={p.kind}>
                    <div className="tl-row">
                      <History size={13} />
                      <span className="tl-kind">{t(POINT_LABEL[p.kind])}</span>
                      <span className="tl-prompt ellipsis">{p.prompt}</span>
                      <span className="tl-meta">
                        {[p.files.length ? tn(p.files.length, '{n} file', '{n} files') : '', p.chatMessages ? tn(p.chatMessages, '{n} message', '{n} messages') : '', p.shell ? t('terminal') : ''].filter(Boolean).join(' · ')} · {relTime(p.at)}
                      </span>
                      <button className="btn xs" data-tl-undo={p.id} disabled={busy || working !== undefined} title={stop} onClick={() => void undo(p.id)}>
                        {working === p.id ? <Loader2 size={12} className="spin" /> : p.kind === 'undo' ? <CornerUpRight size={12} /> : <CornerUpLeft size={12} />} {p.kind === 'edit' ? t('Undo edit') : p.undoes === 'edit' ? t('Redo edit') : p.kind === 'undo' ? t('Redo rewind') : t('Undo rewind')}
                      </button>
                    </div>
                    {p.files.length > 0 && (
                      <ul className="rw-files tl-files">
                        {p.files.map((f) => (
                          <li key={f} className="rw-file">
                            <FileText size={12} /> <span className="rw-path">{f}</span>
                            <RewindDiff client={client} sessionId={sessionId} at={{ point: p.id }} path={f} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </section>
            )}
            <section className="tl-messages" data-tl-messages>
              <div className="rw-label">{t('Messages')}</div>
              {tl.messages.length === 0 && <div className="rw-empty">{t('Nothing to go back to yet.')}</div>}
              {[...tl.messages].reverse().map((m) => (
                <div key={m.index} className="tl-msg" data-tl-msg={m.index}>
                  <div className="tl-row">
                    <GitCommitVertical size={13} />
                    <span className="tl-prompt ellipsis">{m.prompt || t('(empty message)')}</span>
                    <span className="tl-meta">{[m.files.length ? tn(m.files.length, '{n} file', '{n} files') : '', m.commands ? tn(m.commands, '{n} command', '{n} commands') : '', m.at ? relTime(m.at) : ''].filter(Boolean).join(' · ')}</span>
                    <button className="btn xs" data-tl-rewind={m.index} disabled={busy} title={stop} onClick={() => props.onRewind(m.index)}>
                      <History size={12} /> {t('Rewind…')}
                    </button>
                  </div>
                  {m.shell && (
                    <div className="tl-shell" data-tl-shell>
                      {m.shell.env.some((e) => e.secret) ? <KeyRound size={11} /> : <SquareTerminal size={11} />} {shellText(m.shell)}
                    </div>
                  )}
                  {m.steps.length > 0 && (
                    <ol className="tl-steps">
                      {m.steps.map((st) => (
                        <li key={st.toolCallId} data-tl-step={st.toolCallId}>
                          <span className="tl-step-n">{st.position}</span>
                          <code>{st.label}</code>
                          <button className="btn xs ghost" disabled={busy} title={stop} onClick={() => props.onRewind(m.index, st.toolCallId)}>
                            {t('Back to before this step')}
                          </button>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              ))}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
