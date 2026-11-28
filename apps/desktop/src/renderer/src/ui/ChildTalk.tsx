// NS-c 可对话的子会话 (desktop): a sub-agent's view becomes a conversation — breadcrumb back to the main chat, a composer that
// steers it while it runs or wakes it up after it ended (same session, history kept), 停止 for just this one, and what one
// more message costs (INV-3 estimator over its own model and history). Its updated report comes back to the main chat as a
// follow-up card under the Task card (FollowUpCards) and reaches the main agent on your next message.
import type { AgentClient } from '@ode/client'
import type { HelperInfo } from '@ode/server'
import { ChevronRight, CircleAlert, CornerDownRight, MessageSquareReply, PanelRightOpen, Send, Square } from 'lucide-react'
import { useState } from 'react'
import { t } from '../i18n'
import type { AgentRow } from '../lib/agents'
import { localizeReport, serverError } from '../lib/core-text'
import { roleName } from './Agent'
import { Md } from './Code'
import { Spinner } from './Tool'

export type ChildTalkProps = { client: AgentClient; sid: string; onSent(): void; /** NS-d: every sub-agent of the chat (for the breadcrumb) and how to open one */ rows?: AgentRow[]; onOpen?(id: string): void }

const TALK_ERRORS = ['no sub-agent with that id in this chat', 'the message is empty', 'keep the message under 8000 characters', 'the sub-agent is starting; try again in a moment', 'the sub-agent worked in a separate folder that no longer exists']
/** core's ChildTalkError text in the UI language (else the shared server-error table) */
export function childTalkError(msg: string): string {
  const known = TALK_ERRORS.find((k) => msg.includes(k))
  if (known) return t(known)
  const lim = /(\d+) background helpers are already running/.exec(msg)
  return lim ? t('{n} background helpers are already running; wait for one to finish or stop one first', { n: lim[1]! }) : serverError(msg)
}

const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** 「主对话 › 审查代理 · 审查 pay.ts」 */
export function ChildCrumbs({ row, onBack, parents = [], onOpen }: { row: AgentRow; onBack(): void; /** NS-d: the sub-agents above this one, outermost first */ parents?: AgentRow[]; onOpen?(id: string): void }) {
  return (
    <nav className="ns-crumbs" aria-label={t('Where you are')}>
      <button className="ns-crumb" onClick={onBack}>
        {t('Main chat')}
      </button>
      <ChevronRight size={12} aria-hidden />
      {parents.map((p) => (
        <span key={p.id} className="ns-crumb-wrap">
          <button className="ns-crumb" onClick={() => onOpen?.(p.id)} title={p.description}>
            {t('{role} agent', { role: roleName(p.role) })}
          </button>
          <ChevronRight size={12} aria-hidden />
        </span>
      ))}
      <span className="ns-crumb here" title={row.description}>
        {t('{role} agent', { role: roleName(row.role) })}
        {row.description ? ` · ${clip(row.description)}` : ''}
      </span>
      {!!row.followUps && <span className="ns-fu-count">{t('{n} follow-ups', { n: row.followUps })}</span>}
    </nav>
  )
}

export function childComposerLabel(row: Pick<AgentRow, 'state'>): { send: string; placeholder: string } {
  return row.state === 'running' || row.state === 'awaiting'
    ? { send: t('Steer'), placeholder: t('Tell this sub-agent something while it works…') }
    : { send: t('Continue'), placeholder: t('Ask this sub-agent a follow-up — it keeps everything it did…') }
}

/** the composer under a sub-agent's transcript */
export function ChildComposer({ row, talk }: { row: AgentRow; talk: ChildTalkProps }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const running = row.state === 'running' || row.state === 'awaiting'
  const label = childComposerLabel(row)
  const send = () => {
    const v = text.trim()
    if (!v || busy) return
    setBusy(true)
    setError(undefined)
    talk.client.messageAgent(talk.sid, row.id, { text: v }).then(
      (r) => {
        setBusy(false)
        setText('')
        setNote(r.result.kind === 'resumed' ? t('Woke it up with its history ({id}); its updated report comes back to the main chat.', { id: r.result.helper }) : t('Sent; it reads this before its next step.'))
        talk.onSent()
      },
      (e) => {
        setBusy(false)
        setError(childTalkError(String(e?.message ?? e)))
      },
    )
  }
  const stop = () => {
    setError(undefined)
    talk.client.stopAgent(talk.sid, row.id).then(
      (r) => (setNote(r.stopped ? t('Stopped this sub-agent; the main chat goes on.') : t('It had already finished.')), talk.onSent()),
      (e) => setError(childTalkError(String(e?.message ?? e))),
    )
  }
  return (
    <div className="ns-composer">
      {error && (
        <div className="ag-error" role="alert">
          <CircleAlert size={13} /> {error}
        </div>
      )}
      {note && !error && <div className="ns-note">{note}</div>}
      <textarea
        className="ns-input"
        rows={2}
        value={text}
        placeholder={label.placeholder}
        aria-label={label.placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
      />
      <div className="ns-actions">
        <span className="ns-est">{running ? t('Your message reaches it before its next step') : ''}</span>
        {running && (
          <button className="btn sm ghost ns-stop" onClick={stop} title={t('Stop just this sub-agent')}>
            <Square size={12} /> {t('Stop')}
          </button>
        )}
        <button className="btn sm primary ns-send" disabled={!text.trim() || busy} onClick={send}>
          {busy ? <Spinner /> : running ? <CornerDownRight size={13} /> : <Send size={13} />} {label.send}
        </button>
      </div>
    </div>
  )
}

/** NS-c: under the Task card in the main chat — each follow-up you sent the sub-agent and its updated report */
export function FollowUpCards({ list, onOpen }: { list?: Pick<HelperInfo, 'id' | 'agentId' | 'role' | 'description' | 'status' | 'followUp' | 'report' | 'error'>[]; onOpen?(id: string): void }) {
  if (!list?.length) return null
  return (
    <div className="ns-fu-list">
      {list.map((h) => {
        const running = h.status === 'running'
        return (
          <div key={h.id} className={`ns-fu ${h.status}`}>
            <div className="ns-fu-head">
              <MessageSquareReply size={13} />
              <span className="ns-fu-title">{t('You followed up with the {role} agent', { role: roleName(h.role) })}</span>
              <span className="ns-fu-q">“{clip(h.followUp ?? '', 80)}”</span>
              <span className="grow" />
              {running ? (
                <span className="st muted">
                  <Spinner /> {t('Working on it ({id})', { id: h.id })}
                </span>
              ) : (
                <span className={`st ${h.status === 'done' ? 'muted' : 'err'}`}>{h.status === 'done' ? t('Updated report') : t('Failed')}</span>
              )}
              {onOpen && (
                <button className="agent-open" onClick={() => onOpen(h.agentId)} title={t("Open this sub-agent's transcript in the side panel")}>
                  <PanelRightOpen size={13} />
                  <span>{t('Open')}</span>
                </button>
              )}
            </div>
            {!running && (h.report || h.error) && (
              <div className="ns-fu-body">
                <Md text={localizeReport(h.report ?? h.error ?? '', roleName)} />
                {h.status === 'done' && <div className="ns-fu-foot">{t('The main agent gets this with your next message (it replaces the earlier report).')}</div>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
