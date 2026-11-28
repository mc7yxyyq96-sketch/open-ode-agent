/**
 * BL-330b: "Changes by chat" on the Memory page — for each recent chat, which memories it added, removed (automatic
 * project notes replaced or dropped at the cap included) and edited, as a +/−/~ diff. Read-only; the memory list
 * above stays the place to edit, pin and forget.
 */
import type { MemorySessionChangeEntry, MemorySessionChangeItemEntry } from '@ode/server'
import { ChevronDown, ChevronRight, ExternalLink, History } from 'lucide-react'
import { useState } from 'react'
import { relTime } from '../lib/dates'
import { t, tn } from '../i18n'

export const MEMORY_SESSION_DIFF_SHOWN = 5

/** "+2 −1 ~1" (only the parts that are there) */
export function memorySessionCounts(e: Pick<MemorySessionChangeEntry, 'added' | 'removed' | 'edited'>): string {
  return [e.added.length && `+${e.added.length}`, e.removed.length && `−${e.removed.length}`, e.edited.length && `~${e.edited.length}`].filter(Boolean).join(' ')
}

const bare = (s: string) => s.replace(/^\[(?:convention|pitfall|next-step|handoff)\]\s*/, '')
const kindOf = (s: string) => /^\[(convention|pitfall|next-step|handoff)\]/.exec(s)?.[1]
const KIND_LABEL: Record<string, string> = { convention: 'Convention', pitfall: 'Pitfall', 'next-step': 'Next step', handoff: 'Last changes' }

function Line({ sign, item }: { sign: '+' | '−' | '~'; item: MemorySessionChangeItemEntry }) {
  const kind = kindOf(item.text)
  const cls = sign === '+' ? 'add' : sign === '−' ? 'del' : 'edit'
  return (
    <li className={`mem-session-line ${cls}`} data-sign={cls}>
      <span className="mem-session-sign" aria-hidden>{sign}</span>
      <span className="mem-session-text">
        {kind && <span className="mem-session-kind">{t(KIND_LABEL[kind]!)}</span>}
        {sign === '~' && item.before !== undefined && <del className="mem-session-before">{bare(item.before)}</del>}
        {sign === '−' ? <del>{bare(item.text)}</del> : <span>{bare(item.text)}</span>}
        <span className="mem-session-scope faint xsmall">{item.auto ? t('Automatic project note') : item.scope === 'project' ? t('This project') : t('Everywhere')}</span>
      </span>
    </li>
  )
}

export function MemorySessionDiff({ sessions, currentId, onOpen }: { sessions: MemorySessionChangeEntry[]; currentId?: string; onOpen?: (id: string) => void }) {
  const [open, setOpen] = useState<string | undefined>(undefined)
  const [all, setAll] = useState(false)
  if (!sessions.length) return null
  const shown = all ? sessions : sessions.slice(0, MEMORY_SESSION_DIFF_SHOWN)
  return (
    <section className="mem-session-diff" aria-label={t('Changes by chat')}>
      <div className="mem-session-head">
        <History size={13} /> <strong>{t('Changes by chat')}</strong> <span className="faint xsmall">{tn(sessions.length, '{n} chat', '{n} chats')}</span>
      </div>
      <p className="faint xsmall">{t('What each chat added, replaced or edited in memory, including automatic project notes that were replaced. Edit, pin or forget them in the list below.')}</p>
      <ul className="mem-session-list">
        {shown.map((e) => {
          const isOpen = open === e.sessionId
          const title = e.title || (e.exists ? t('Untitled chat') : t('Deleted chat'))
          return (
            <li key={e.sessionId} className={`mem-session-row ${isOpen ? 'open' : ''}`} data-session={e.sessionId}>
              <div className="mem-session-bar">
                <button type="button" className="mem-session-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? undefined : e.sessionId)}>
                  {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span className="mem-session-title">{title}</span>
                  {e.sessionId === currentId && <span className="mem-session-here xsmall">{t('This chat')}</span>}
                  <span className="mem-session-counts" aria-label={t('Changes')}>{memorySessionCounts(e)}</span>
                  <span className="mem-session-when faint xsmall">{relTime(e.at)}{e.turns > 1 ? ` · ${tn(e.turns, '{n} turn', '{n} turns')}` : ''}</span>
                </button>
                {onOpen && e.exists && e.sessionId !== currentId && (
                  <button type="button" className="icon-btn sm mem-session-open" title={t('Open chat')} aria-label={t('Open chat')} onClick={() => onOpen(e.sessionId)}>
                    <ExternalLink size={12} />
                  </button>
                )}
              </div>
              {isOpen && (
                <ul className="mem-session-lines">
                  {e.added.map((i) => <Line key={`a${i.id}`} sign="+" item={i} />)}
                  {e.edited.map((i) => <Line key={`e${i.id}`} sign="~" item={i} />)}
                  {e.removed.map((i) => <Line key={`r${i.id}`} sign="−" item={i} />)}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      {sessions.length > MEMORY_SESSION_DIFF_SHOWN && (
        <button type="button" className="btn sm mem-session-more" onClick={() => setAll(!all)}>
          {all ? t('Show fewer') : t('Show all {n}', { n: sessions.length })}
        </button>
      )}
    </section>
  )
}
