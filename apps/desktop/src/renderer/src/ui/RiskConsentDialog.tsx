import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { riskAckOk, riskText, type RiskSwitch } from '../lib/risk'

/**
 * SA-17: the warning shown before a risk switch turns on. It says what can happen, the safer way, and how to turn
 * it off. A high-level switch needs the box ticked and its name typed; Enter never confirms, Esc cancels.
 */
export function RiskConsentDialog(props: { sw: RiskSwitch; error?: string; onConfirm(ack: string): void; onClose(): void }) {
  const { sw, onConfirm, onClose } = props
  const [checked, setChecked] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const text = riskText(sw)
  const ok = riskAckOk(sw, checked, typed) && !busy
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.preventDefault(), onClose())
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  useEffect(() => setBusy(false), [props.error, sw.textVersion])
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()} data-testid="risk-consent-dialog">
      <div className="sheet risk-dialog pop-in" role="dialog" aria-labelledby="risk-title" aria-modal="true">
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
          <button className="btn ghost" onClick={onClose} data-testid="risk-consent-cancel" autoFocus>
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
