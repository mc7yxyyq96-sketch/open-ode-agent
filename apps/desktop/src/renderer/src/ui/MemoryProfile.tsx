// BL-352b: "Your profile" — one editable document about you that every chat and bot reads — and the review of facts
// chats and bots saved on their own (keep / edit / move into the profile / forget). Also used, filtered to one bot,
// in a bot's Memory tab.
import type { AgentClient } from '@ode/client'
import type { LearnedFactEntry, MemoryProfileResponse } from '@ode/server'
import { Check, FileUp, MessageSquare, Pencil, Sparkles, Trash2, UserRound, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../i18n'
import { serverError } from '../lib/core-text'
import { learnedOrigin, profileState, reviewOrder, reviewSummary } from '../lib/memory-profile'

export function ProfileEditor({ client, onNote, onChanged }: { client: AgentClient; onNote?(s: string): void; onChanged?(): void }) {
  const [doc, setDoc] = useState<MemoryProfileResponse>()
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const load = useCallback(async () => {
    try {
      const d = await client.memoryProfile()
      setDoc(d)
      setDraft((cur) => cur ?? d.text)
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client])
  useEffect(() => void load(), [load])
  if (!doc || draft === undefined) return null
  const st = profileState(doc.text, draft, doc.max)
  const save = async () => {
    setBusy(true)
    try {
      const d = await client.saveMemoryProfile(draft)
      setDoc(d)
      setDraft(d.text)
      setError(undefined)
      onNote?.(d.text ? t('Profile saved. Chats and bots use it from their next message.') : t('Profile cleared.'))
      onChanged?.()
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mprof" data-testid="memory-profile">
      <div className="mprof-head">
        <span className="mprof-icon" aria-hidden>
          <UserRound size={14} />
        </span>
        <div>
          <div className="mprof-title">{t('Your profile')}</div>
          <div className="faint xsmall">{t('One page about you that every chat and every bot reads. Write it in your own words; it wins over older memories.')}</div>
        </div>
      </div>
      {error && <div className="obr-error small" role="alert">{error}</div>}
      <textarea
        className="mem-ins mprof-text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 's' && (e.metaKey || e.ctrlKey) && st.dirty && !st.over) {
            e.preventDefault()
            void save()
          }
        }}
        placeholder={[t('Name: …'), t('Lives in: …'), t('Work: …'), t('Family: …'), t('Likes answers that are: …')].join('\n')}
        aria-label={t('Your profile')}
        data-testid="memory-profile-text"
      />
      <div className="mem-ins-row">
        <span className={`faint xsmall ${st.over ? 'mem-over' : ''}`}>{t('{n} / {max} characters', { n: st.count, max: doc.max })}</span>
        <span className="grow" />
        <button className="btn sm" disabled={!st.dirty || busy} onClick={() => setDraft(doc.text)}>
          {t('Revert')}
        </button>
        <button className="btn sm primary" disabled={!st.dirty || st.over || busy} onClick={() => void save()} data-testid="memory-profile-save">
          {t('Save')}
        </button>
      </div>
    </section>
  )
}

export function LearnedReview({ client, bot, compact, onNote, onChanged, onMoved }: { client: AgentClient; bot?: { id: string; name: string }; compact?: boolean; onNote?(s: string): void; onChanged?(): void; onMoved?(): void }) {
  const [items, setItems] = useState<LearnedFactEntry[]>()
  const [counts, setCounts] = useState({ pending: 0, total: 0 })
  const [edit, setEdit] = useState<{ id: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const load = useCallback(async () => {
    try {
      const r = await client.learnedMemories(bot ? { bot: bot.id } : {})
      setItems(reviewOrder(r.items))
      setCounts({ pending: r.pending, total: r.total })
      setError(undefined)
    } catch (e: any) {
      setError(serverError(e.message))
    }
  }, [client, bot?.id])
  useEffect(() => void load(), [load])
  const act = async (f: () => Promise<unknown>, note?: string) => {
    setBusy(true)
    try {
      await f()
      if (note) onNote?.(note)
      onChanged?.()
      await load()
    } catch (e: any) {
      setError(serverError(e.message))
    } finally {
      setBusy(false)
    }
  }
  if (!items) return error ? <div className="obr-error small" role="alert">{error}</div> : null
  const summary = reviewSummary(counts.pending, counts.total)
  return (
    <section className={`mrev ${compact ? 'compact' : ''}`} data-testid="memory-learned">
      <div className="mprof-head">
        <span className="mprof-icon learned" aria-hidden>
          <Sparkles size={14} />
        </span>
        <div className="grow">
          <div className="mprof-title">{bot ? t('What {name} learned about you', { name: bot.name }) : t('Learned by chats and bots')}</div>
          <div className="faint xsmall">{t('Facts saved without you typing them. Keep, fix, move into your profile, or forget each one.')}</div>
        </div>
        {summary && (
          <span className={`mrev-count ${counts.pending ? 'pending' : ''}`} data-testid="memory-learned-count">
            {summary}
          </span>
        )}
      </div>
      {error && <div className="obr-error small" role="alert">{error}</div>}
      {!items.length && <div className="faint xsmall mrev-empty">{bot ? t('{name} hasn’t saved anything about you yet.', { name: bot.name }) : t('Nothing learned yet. When a chat or bot saves a fact on its own, it shows up here for review.')}</div>}
      <ul className="obm-list">
        {items.map((f) => (
          <li key={f.memory.id} className={`mrev-item ${f.pending ? 'pending' : ''}`} data-testid="memory-learned-item">
            {edit?.id === f.memory.id ? (
              <form
                className="mrev-edit"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act(() => client.updateMemory(f.memory.id, { text: edit.text }).then(() => setEdit(undefined)), t('Saved.'))
                }}
              >
                <input value={edit.text} onChange={(e) => setEdit({ id: f.memory.id, text: e.target.value })} maxLength={500} aria-label={t('Edit fact')} autoFocus />
                <button className="icon-btn sm" type="submit" disabled={busy} aria-label={t('Save')} title={t('Save')}>
                  <Check size={13} />
                </button>
                <button className="icon-btn sm" type="button" onClick={() => setEdit(undefined)} aria-label={t('Cancel')} title={t('Cancel')}>
                  <X size={13} />
                </button>
              </form>
            ) : (
              <>
                <span className="mrev-body">
                  <span className="obm-text small">{f.memory.text}</span>
                  <span className="mrev-meta xsmall faint">
                    <MessageSquare size={11} aria-hidden />
                    {learnedOrigin(f)}
                    {f.pending && <span className="mrev-new">{t('New')}</span>}
                  </span>
                </span>
                <span className="mrev-actions">
                  {f.pending && (
                    <button className="icon-btn sm" disabled={busy} aria-label={t('Keep')} title={t('Keep')} onClick={() => void act(() => client.reviewMemory(f.memory.id, 'keep'))} data-testid="memory-learned-keep">
                      <Check size={13} />
                    </button>
                  )}
                  <button className="icon-btn sm" disabled={busy} aria-label={t('Edit')} title={t('Edit')} onClick={() => setEdit({ id: f.memory.id, text: f.memory.text })}>
                    <Pencil size={13} />
                  </button>
                  <button className="icon-btn sm" disabled={busy} aria-label={t('Move into your profile')} title={t('Move into your profile')} onClick={() => void act(() => client.reviewMemory(f.memory.id, 'profile').then(() => onMoved?.()), t('Moved into your profile.'))} data-testid="memory-learned-profile">
                    <FileUp size={13} />
                  </button>
                  <button className="icon-btn sm" disabled={busy} aria-label={t('Forget')} title={t('Forget')} onClick={() => void act(() => client.deleteMemory(f.memory.id), t('Forgotten.'))} data-testid="memory-learned-forget">
                    <Trash2 size={13} />
                  </button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** the Profile tab of Settings → Memory: the document, then the review list */
export function ProfilePanel({ client, onNote, onChanged }: { client: AgentClient; onNote(s: string): void; onChanged?(): void }) {
  const [rev, setRev] = useState(0)
  return (
    <div className="mprof-panel" data-testid="memory-profile-panel">
      <ProfileEditor key={`p${rev}`} client={client} onNote={onNote} {...(onChanged ? { onChanged } : {})} />
      <LearnedReview client={client} onNote={onNote} onMoved={() => setRev((n) => n + 1)} {...(onChanged ? { onChanged } : {})} />
    </div>
  )
}
