import { useEffect, useRef, useState } from 'react'
import { ArrowUp, CornerDownLeft, GitMerge, MessageCircleQuestionMark, Square, Trash2 } from 'lucide-react'
import { t } from '../i18n'
import { fmtCost, fmtTokens } from '../lib/agents'
import { sideCanAsk, sideQuestionFor, SIDE_MAX_QUESTION, type SideMsg } from '../lib/side-chat'
import { CopyButton, Md } from './Code'
import { formatSideChatMerge, hasMergeableSideChat } from '../lib/workflow'

/**
 * side chat (旁聊): ask about the current chat — also while the agent works — without adding to it.
 * Answers come from the same model with no tools; the thread is kept in memory only.
 */
export function SideChatPanel(p: {
  msgs: SideMsg[]
  agentBusy: boolean
  disabled?: string
  onAsk: (q: string) => void
  onStop: () => void
  onClear: () => void
  onAskAgent: (q: string) => void
  onUseAnswer: (text: string) => void
  /** merge multi-turn side-chat Q&A conclusions into the main chat (falls back to `onUseAnswer` when omitted) */
  onMergeToChat?: (summary: string) => void
}) {
  const [q, setQ] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const streaming = p.msgs.some((m) => m.status === 'streaming')
  const last = p.msgs.at(-1)
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [p.msgs.length, last?.text])
  useEffect(() => ta.current?.focus(), [])
  const check = sideCanAsk(p.msgs, q)
  const submit = () => {
    if (p.disabled || check !== 'ok') return
    p.onAsk(q)
    setQ('')
  }
  return (
    <div className="side-chat">
      <div className="sc-list" ref={list}>
        {!p.msgs.length && (
          <div className="sc-empty">
            <MessageCircleQuestionMark size={22} />
            <b>{t('Ask about this chat')}</b>
            <p>{t('Side answers see the whole chat and its plan but use no tools and are never added to the chat. You can ask while the agent works.')}</p>
            <p className="faint">{t('The side thread is kept until you clear it or close the app; it is not saved.')}</p>
          </div>
        )}
        {p.msgs.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="sc-msg user">
              <div className="sc-bubble">{m.text}</div>
              <button className="sc-ask" title={t('Put this question in the message box for the agent')} onClick={() => p.onAskAgent(m.text)}>
                <CornerDownLeft size={12} /> {t('Ask the agent')}
              </button>
            </div>
          ) : (
            <div key={m.id} className={`sc-msg assistant ${m.status ?? 'done'}`}>
              {m.text ? <Md text={m.text} live={m.status === 'streaming'} /> : m.status === 'streaming' ? <span className="sc-dots">{t('Thinking…')}</span> : null}
              {m.status === 'error' && <div className="sc-error">{m.error || t('The side answer failed')}</div>}
              {m.status !== 'streaming' && (
                <div className="sc-foot">
                  {m.status === 'stopped' && <span className="faint">{t('Stopped')}</span>}
                  {m.tokens != null && <span className="faint">{t('{n} tokens', { n: fmtTokens(m.tokens) ?? '0' })}</span>}
                  {m.costUSD != null && m.costUSD > 0 && <span className="faint">{fmtCost(m.costUSD)}</span>}
                  <span className="grow" />
                  {m.text && (
                    <>
                      <button className="sc-link" title={t('Quote this answer in the message box')} onClick={() => p.onUseAnswer(m.text)}>
                        {t('Use in message')}
                      </button>
                      <CopyButton text={m.text} />
                    </>
                  )}
                  {m.status === 'error' && sideQuestionFor(p.msgs, m.id) && (
                    <button className="sc-link" onClick={() => p.onAsk(sideQuestionFor(p.msgs, m.id))}>
                      {t('Retry')}
                    </button>
                  )}
                </div>
              )}
            </div>
          ),
        )}
      </div>
      <div className="sc-compose">
        {p.disabled && <div className="sc-note">{p.disabled}</div>}
        {check === 'too_long' && <div className="sc-note warn">{t('Questions can be up to {n} characters', { n: SIDE_MAX_QUESTION })}</div>}
        <textarea
          ref={ta}
          rows={2}
          value={q}
          aria-label={t('Ask about this chat')}
          disabled={!!p.disabled}
          placeholder={p.agentBusy ? t('Ask while the agent works — not added to the chat') : t('Ask about this chat — not added to the chat')}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className="sc-actions">
          <span className="faint">{p.agentBusy ? t('Agent is working') : t('No tools · not saved')}</span>
          <span className="grow" />
          {hasMergeableSideChat(p.msgs) && !streaming && (
            <button
              type="button"
              className="btn sm sc-merge-btn"
              data-testid="side-chat-merge"
              disabled={!!p.disabled}
              title={t('Format side-chat Q&A conclusions into the main composer')}
              onClick={() => (p.onMergeToChat ?? p.onUseAnswer)(formatSideChatMerge(p.msgs))}
            >
              <GitMerge size={12} /> {t('Merge into main chat')}
            </button>
          )}
          {!!p.msgs.length && !streaming && (
            <button className="icon-btn sm" title={t('Clear side chat')} aria-label={t('Clear side chat')} onClick={p.onClear}>
              <Trash2 size={13} />
            </button>
          )}
          {streaming ? (
            <button className="btn sm" onClick={p.onStop}>
              <Square size={11} /> {t('Stop')}
            </button>
          ) : (
            <button className="btn primary sm" disabled={!!p.disabled || check !== 'ok'} onClick={submit} aria-label={t('Ask')}>
              <ArrowUp size={13} /> {t('Ask')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
