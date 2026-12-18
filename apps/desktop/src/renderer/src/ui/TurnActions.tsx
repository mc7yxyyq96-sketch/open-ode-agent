import type { ChatItem } from '@ode/client'
import { BrainOff, CornerDownRight, FileText, Folder, GitFork, History, Pencil, RotateCcw } from 'lucide-react'
import { useState, } from 'react'
import { t } from '../i18n'
import { mentionLabel, splitMentions } from '../lib/mentions'
import { notRememberedTag } from '../lib/no-remember'
import { precedingUserTurn } from '../lib/turn-actions'
import { BlockedPrompt } from './HooksView'
import { UserImages } from './ToolImages'
import { TurnMark } from './FoldInk'

type UserChatItem = Extract<ChatItem, { kind: 'user' }>

export function UserTurnRow({
  item: it,
  hasDetail,
  busy,
  onRewind,
  onFork,
  onEditUser,
  onPrefillBlocked,
}: {
  item: UserChatItem
  hasDetail: boolean
  busy: boolean
  onRewind(index: number): void
  onFork(index: number): void
  onEditUser?(index: number, text: string): Promise<boolean> | void
  onPrefillBlocked(text: string): void
}) {
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState(it.text)
  const [submitting, setSubmitting] = useState(false)

  async function submit() {
    if (it.index === undefined || !onEditUser || submitting || !editText.trim()) return
    setSubmitting(true)
    try {
      const ok = await onEditUser(it.index, editText)
      if (ok !== false) setEditing(false)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div data-msg-index={it.index} className={`msg user ${it.steered ? 'msg-steered' : ''} ${it.blocked ? 'msg-blocked' : ''}`}>
      <TurnMark author="user" />
      {it.steered && (
        <span className="steered-tag" title={t('Sent while the agent was working; added to the running turn')}>
          <CornerDownRight size={11} /> {t('Steered')}
        </span>
      )}
      {it.index !== undefined && hasDetail && !editing && (
        <span className="msg-actions">
          {!busy && !it.steered && !!it.text.trim() && onEditUser && (
            <button
              type="button"
              className="rewind-btn edit-turn-btn"
              data-testid="edit-user-turn"
              onClick={() => {
                setEditText(it.text)
                setEditing(true)
              }}
              title={t('Edit this message and resend from here')}
              aria-label={t('Edit message')}
            >
              <Pencil size={13} /> {t('Edit')}
            </button>
          )}
          {!busy && (
            <button className="rewind-btn" onClick={() => onRewind(it.index!)} title={t('Rewind code and/or conversation to before this message')} aria-label={t('Rewind to before this message')}>
              <History size={13} /> {t('Rewind')}
            </button>
          )}
          <button className="rewind-btn fork-btn" onClick={() => onFork(it.index!)} title={t('New session with the history before this message; edit it and send it there')} aria-label={t('Fork from this message')}>
            <GitFork size={13} /> {t('Fork')}
          </button>
        </span>
      )}
      <div className="user-stack">
        {!!it.images?.length && <UserImages images={it.images} />}
        {editing ? (
          <div className="user-inline-edit" data-testid="user-inline-edit">
            <textarea
              className="user-inline-ta"
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              disabled={submitting}
              aria-label={t('Edit message')}
              rows={Math.min(8, Math.max(2, editText.split('\n').length))}
              autoFocus
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return e.stopPropagation()
                if (e.key === 'Enter' && e.repeat && !e.shiftKey) return e.preventDefault()
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setEditing(false)
                } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <div className="user-inline-actions">
              <button type="button" className="btn xs ghost" onClick={() => setEditing(false)} disabled={submitting}>
                {t('Cancel')}
              </button>
              <button type="button" className="btn xs primary" data-testid="user-inline-send" onClick={() => void submit()} disabled={submitting || !editText.trim()}>
                {t('Send')}
              </button>
            </div>
          </div>
        ) : (
          !!it.text && (
            <div className={it.text.length > 120 || it.text.split('\n', 4).length > 3 ? 'bubble ink-long' : 'bubble'}>
              {splitMentions(it.text).map((part, i) =>
                part.kind === 'text' ? (
                  part.text
                ) : (
                  <span key={i} className={`mention ${part.dir ? 'dir' : ''}`} title={part.path}>
                    {part.dir ? <Folder size={12} /> : <FileText size={12} />}
                    {mentionLabel(part.path)}
                  </span>
                ),
              )}
            </div>
          )
        )}
        {it.notRemembered && (
          <span className="not-remembered-tag" data-testid="not-remembered-tag" title={notRememberedTag(it.notRemembered).title}>
            <BrainOff size={11} aria-hidden /> {notRememberedTag(it.notRemembered).label}
          </span>
        )}
      </div>
      {it.blocked && <BlockedPrompt reason={it.blocked} onEdit={() => onPrefillBlocked(it.text)} />}
    </div>
  )
}

export function RegenerateButton({
  items,
  replyId,
  busy,
  onRegenerate,
}: {
  items: readonly ChatItem[]
  replyId: string
  busy: boolean
  onRegenerate?(replyId: string): void
}) {
  if (busy || !onRegenerate || !precedingUserTurn(items, replyId)) return null
  return (
    <button
      type="button"
      className="icon-btn xs regen-btn"
      data-testid="regenerate-reply"
      onClick={() => onRegenerate(replyId)}
      title={t('Regenerate response')}
      aria-label={t('Regenerate response')}
    >
      <RotateCcw size={13} />
    </button>
  )
}
