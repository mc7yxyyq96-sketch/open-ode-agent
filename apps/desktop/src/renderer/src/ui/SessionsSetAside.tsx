import { useState } from 'react'
import { DatabaseBackup, X } from 'lucide-react'
import type { ConfigResponse } from '@ode/server'
import { t } from '../i18n'
import { tj } from '../i18n/react'

type SetAside = NonNullable<ConfigResponse['sessionsSetAside']>
/** a dismissed note stays dismissed for that kept file (the server reports it for as long as it runs) */
export const SET_ASIDE_SEEN_KEY = 'agent.sessionsSetAsideSeen'

/** `/home/me/.ode/sessions.db.unreadable-…` → `~/.ode/sessions.db.unreadable-…` (shorter, no user name on screen) */
export function setAsidePath(movedTo: string, home?: string): string {
  if (!home) return movedTo
  const h = home.replace(/[\\/]+$/, '')
  return movedTo.startsWith(`${h}/`) || movedTo.startsWith(`${h}\\`) ? `~${movedTo.slice(h.length)}` : movedTo
}

function seen(movedTo: string): boolean {
  try {
    return localStorage.getItem(SET_ASIDE_SEEN_KEY) === movedTo
  } catch {
    return false
  }
}

/**
 * The chat history file (~/.ode/sessions.db) could not be read at start, so the server kept it under a new name and
 * opened an empty one (GET /api/config sessionsSetAside). One quiet line saying where the old file is, with a close button.
 */
export function SessionsSetAsideNote({ note, home }: { note?: SetAside; home?: string }) {
  const [closed, setClosed] = useState<string>()
  if (!note?.movedTo || closed === note.movedTo || seen(note.movedTo)) return null
  const close = () => {
    try {
      localStorage.setItem(SET_ASIDE_SEEN_KEY, note.movedTo)
    } catch {}
    setClosed(note.movedTo)
  }
  return (
    <div className="set-aside-note" role="status" data-testid="sessions-set-aside">
      <DatabaseBackup size={15} className="set-aside-ico" aria-hidden />
      <span className="set-aside-text">
        {tj("The chat history file couldn't be read. It was kept as {path}, and a new empty one was started.", { path: <code title={note.movedTo}>{setAsidePath(note.movedTo, home)}</code> })}
      </span>
      <button className="icon-btn xs" onClick={close} aria-label={t('Dismiss')} title={t('Dismiss')} data-testid="sessions-set-aside-close">
        <X size={13} />
      </button>
    </div>
  )
}
