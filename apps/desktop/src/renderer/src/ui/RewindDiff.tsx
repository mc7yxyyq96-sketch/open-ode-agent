import type { AgentClient } from '@ode/client'
import type { RewindDiffResponse } from '@ode/server'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { t, tn } from '../i18n'
import { serverError } from '../lib/core-text'

const kb = (n: number | null) => (n === null ? t('(none)') : n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`)

/**
 * INV-2f 「时光倒流」: a file's diff preview in the rewind / attempt dialogs and the timeline (now → after going back).
 * Collapsed by default; read from the server only when opened. The server caps it, summarizes binary / huge files
 * and hides secret-looking values.
 */
export function RewindDiff(props: { client: AgentClient; sessionId: string; at: { index?: number; step?: string; point?: number }; path: string }) {
  const { client, sessionId, at, path } = props
  const [open, setOpen] = useState(false)
  const [d, setD] = useState<RewindDiffResponse>()
  const [error, setError] = useState<string>()
  function toggle() {
    setOpen(!open)
    if (!open && !d)
      client.rewindDiff(sessionId, path, at).then(
        (r) => setD(r),
        (e) => setError(serverError(String(e?.message ?? e))),
      )
  }
  return (
    <>
      <button className="icon-btn xs rw-diff-btn" data-rw-diff={path} onClick={toggle} aria-expanded={open} aria-label={open ? t('Hide changes') : t('Show changes')} title={open ? t('Hide changes') : t('Show changes')}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <div className="rw-diff" data-rw-diff-open={d?.kind ?? 'loading'}>
          {!d && !error && <Loader2 size={13} className="spin" />}
          {error && <div className="rw-note danger">{error}</div>}
          {d?.kind === 'binary' && <div className="rw-diff-note">{t('Binary file: no preview ({now} now → {then} after)', { now: kb(d.bytes.now), then: kb(d.bytes.then) })}</div>}
          {d?.kind === 'too-large' && <div className="rw-diff-note">{t('Too large to preview ({now} now → {then} after)', { now: kb(d.bytes.now), then: kb(d.bytes.then) })}</div>}
          {d?.kind === 'unavailable' && <div className="rw-diff-note">{t('No snapshot to preview')}</div>}
          {d?.kind === 'same' && <div className="rw-diff-note">{t('No change in content')}</div>}
          {d?.kind === 'text' && (
            <>
              <div className="rw-diff-count">
                <span className="add">+{d.adds}</span> <span className="del">−{d.dels}</span>
              </div>
              <pre className="rw-diff-lines">
                {d.diff!.split('\n').map((l, i) => (
                  <div key={i} className={l.startsWith('@@') ? 'hunk' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}>
                    {l || ' '}
                  </div>
                ))}
              </pre>
              {d.truncated && <div className="rw-diff-note">{t('Only the first part is shown')}</div>}
              {!!d.redacted && <div className="rw-diff-note" data-rw-redacted>{tn(d.redacted, '{n} secret-looking value is hidden', '{n} secret-looking values are hidden')}</div>}
            </>
          )}
        </div>
      )}
    </>
  )
}
