import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { riskAckOk, riskText, type RiskSwitch } from '../lib/risk'

// These dialogs are mounted outside App's regular overlay state. Isolate their
// keystrokes from chat shortcuts (including Escape aborting unrelated work).
export function useRiskDialog(close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  useLayoutEffect(() => { dismiss.current = close }, [close])
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    const previous = document.activeElement
    const initial = box.querySelector<HTMLElement>('.rk-close, [data-testid="risk-consent-cancel"]')
    // On a short display the cancel button can be below the fold. Open on
    // the warning rather than scrolling past its contents.
    if (box.scrollHeight > box.clientHeight) box.focus({ preventScroll: true })
    else initial?.focus({ preventScroll: true })
    box.scrollTop = 0
    const handle = (e: KeyboardEvent) => {
      if (document.documentElement.hasAttribute('data-app-locked') || e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        e.preventDefault()
        dismiss.current()
      } else if ((e.ctrlKey || e.metaKey) && ['k', 'f', 'p', 'n', 'o', '.', 'b'].includes(e.key.toLowerCase())) {
        e.stopImmediatePropagation()
        e.preventDefault()
      } else if (e.key === 'Tab') {
        const all = [...box.querySelectorAll<HTMLElement>('button:enabled, input:enabled')]
        const at = all.indexOf(document.activeElement as HTMLElement)
        if (at < 0 || (e.shiftKey ? at === 0 : at === all.length - 1)) {
          e.preventDefault()
          all.at(e.shiftKey ? -1 : 0)?.focus()
        }
      } else if (e.key === 'Enter' && e.target === box.querySelector('[data-testid="risk-consent-confirm"]')) {
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', handle, true)
    return () => {
      window.removeEventListener('keydown', handle, true)
      if (previous instanceof HTMLElement && previous.isConnected && !box.contains(previous)) previous.focus({ preventScroll: true })
    }
  }, [])
  return ref
}

/**
 * the warning shown before a risk switch turns on. It says what can happen, the safer way, and how to turn
 * it off. A high-level switch needs the box ticked and its name typed; Enter never confirms, Esc cancels.
 */
export function RiskConsentDialog(props: { sw: RiskSwitch; error?: string; onConfirm(ack: string): void; onClose(): void }) {
  const { sw, onConfirm, onClose } = props
  const [checked, setChecked] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const text = riskText(sw)
  const ok = riskAckOk(sw, checked, typed) && !busy
  const dialog = useRiskDialog(onClose)
  useEffect(() => setBusy(false), [props.error, sw.textVersion])
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()} data-testid="risk-consent-dialog">
      <div ref={dialog} tabIndex={-1} onKeyDown={(e) => e.stopPropagation()} className="sheet risk-dialog pop-in" role="dialog" aria-labelledby="risk-title" aria-modal="true">
        <h2 id="risk-title">
          <ShieldAlert size={16} /> {t('Turn on the risk switch “{name}”?', { name: text.title })}
        </h2>
        <p className="rk-lead">{text.summary}</p>
        <div className="rk-label">{t('What can happen')}</div>
        <ul className="rk-list">
          {text.risks.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <div className="rk-label">{t('Safer way')}</div>
        <p className="rk-p">{text.safer}</p>
        <div className="rk-label">{t('How to turn it off')}</div>
        <p className="rk-p">{text.howOff}</p>
        <label className="rk-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="risk-consent-check" /> {t('I understand these risks and turn it on myself')}
        </label>
        {sw.level === 'high' && (
          <label className="rk-type">
            {t('Type {name} to confirm', { name: sw.id })}
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={sw.id} spellCheck={false} autoComplete="off" data-testid="risk-consent-type" />
          </label>
        )}
        {props.error && (
          <div className="rk-error" role="alert">
            <AlertTriangle size={13} /> {props.error}
          </div>
        )}
        <div className="rw-foot">
          <span className="rw-summary">{t('Off by default. Your confirmation is saved with the time and this computer.')}</span>
          <button className="btn ghost" onClick={onClose} data-testid="risk-consent-cancel">
            {t('Cancel')}
          </button>
          <button className="btn primary warn" disabled={!ok} onClick={() => (setBusy(true), onConfirm(typed.trim() || sw.id))} data-testid="risk-consent-confirm">
            <ShieldAlert size={13} /> {t('Turn on')}
          </button>
        </div>
      </div>
    </div>
  )
}
