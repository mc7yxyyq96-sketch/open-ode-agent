import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { findLabel } from '../lib/find'
import { modKey } from './hooks'
import { t } from '../i18n'

/** English keys; shown through `t` (BL-107b(6)). */
export const FIND_ROLE: Record<string, string> = { user: 'your message', assistant: 'agent reply', tool: 'tool output' }

/** Find-in-session bar (Mod+F, or opened from a sidebar search hit). Enter / Shift+Enter step through matches. */
export function FindBar({
  q,
  setQ,
  cur,
  total,
  role,
  loading,
  focusKey,
  onStep,
  onClose,
}: {
  q: string
  setQ(q: string): void
  cur: number
  total: number
  /** role of the current match's message */
  role?: string
  loading?: boolean
  /** changes when the bar should take focus again (Mod+F while open) */
  focusKey: number
  onStep(dir: 1 | -1): void
  onClose(): void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focusKey])
  const none = !loading && !!q.trim() && !total
  return (
    <div className={`findbar ${none ? 'none' : ''}`} role="search" aria-label={t('Find in this session')}>
      <Search size={13} className="findbar-ico" aria-hidden />
      <input
        ref={input}
        value={q}
        placeholder={t('Find in session')}
        aria-label={t('Find in session')}
        spellCheck={false}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), onStep(e.shiftKey ? -1 : 1))
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onClose())
        }}
      />
      {q.trim() && (
        <span className="findbar-count" aria-live="polite">
          {findLabel(cur, total, loading)}
          {total > 0 && role && FIND_ROLE[role] && <span className="findbar-role"> · {t(FIND_ROLE[role])}</span>}
        </span>
      )}
      <span className="findbar-sep" aria-hidden />
      <button className="icon-btn xs" onClick={() => onStep(-1)} disabled={!total} title={t('Previous match (⇧↵)')} aria-label={t('Previous match')}>
        <ChevronUp size={14} />
      </button>
      <button className="icon-btn xs" onClick={() => onStep(1)} disabled={!total} title={t('Next match (↵)')} aria-label={t('Next match')}>
        <ChevronDown size={14} />
      </button>
      <button className="icon-btn xs" onClick={onClose} title={t('Close (Esc) · {key}F to reopen', { key: modKey() })} aria-label={t('Close find')}>
        <X size={13} />
      </button>
    </div>
  )
}
