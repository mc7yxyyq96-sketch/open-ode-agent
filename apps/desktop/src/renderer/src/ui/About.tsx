import { Info, ShieldCheck, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { t } from '../i18n'
import { OdeMark } from './OdeMark'
import { AppLockSection } from './AppLock'

type Props = {
  version?: string
  onClose(): void
  /** data folder, diagnostics and licenses sections (desktop app only) */
  children?: ReactNode
}

/** How local data is protected, in one line (from the main process: OS keychain, no keychain, or unavailable). */
export function dataKeyText(note: string | null | undefined): string {
  if (!note) return t('Local data encryption status is unknown.')
  if (note === 'keychain') return t('Local data is encrypted; the key is kept in the system keychain.')
  if (note === 'no-keychain') return t('Local data is encrypted; no system keychain was found, so the key is a file in the data folder (protect that folder).')
  return t('Local data is not encrypted: {why}', { why: note.replace(/^unavailable:\s*/, '') })
}

/** About: which version runs here. Open Ode Agent has no updater: update by installing or building a newer version yourself. */
export function AboutPage({ version, onClose, children }: Props) {
  const [keyNote, setKeyNote] = useState<string | null>()
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => {
    let live = true
    window.agent?.dataKeyNote?.().then(
      (n) => live && setKeyNote(n),
      () => live && setKeyNote(null),
    )
    return () => {
      live = false
    }
  }, [])
  const v = window.agent?.versions
  return (
    <div className="overlay ext-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page about-page pop-in" role="dialog" aria-label={t('About Open Ode Agent')} aria-modal="true">
        <header className="ext-head">
          <div className="ext-title">
            <span className="ext-title-icon">
              <Info size={16} />
            </span>
            <div>
              <h2>{t('About')}</h2>
              <div className="faint xsmall">{t('Which version you run, and how your data is kept.')}</div>
            </div>
          </div>
          <span className="grow" />
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close about')}>
            <X size={15} />
          </button>
        </header>
        <div className="rm-body about-body" aria-live="polite">
          <div className="about-hero">
            <span className="about-logo" aria-hidden>
              <OdeMark size={34} />
            </span>
            <div className="about-hero-text">
              <div className="about-name">Open Ode Agent</div>
              <div className="about-version">
                {t('Version')} <span className="mono" data-testid="about-version">{version ?? ''}</span>
              </div>
              {v && (
                <div className="faint xsmall mono about-runtime">
                  Electron {v.electron} · Chromium {v.chrome?.split('.')[0]} · Node {v.node}
                </div>
              )}
            </div>
          </div>
          <div className="about-status tone-muted" data-testid="about-privacy">
            <span className="about-status-icon">
              <ShieldCheck size={16} />
            </span>
            <div className="about-status-text">
              <div className="about-status-title">{t('Local first')}</div>
              <div className="faint small">{t('No telemetry and no automatic updates. The app only talks to the model and tool addresses you configure.')}</div>
              <div className="faint small" data-testid="about-data-key">
                {dataKeyText(keyNote)}
              </div>
            </div>
          </div>
          {window.agent?.appLock && <AppLockSection />}
          {children}
          <div className="rm-foot faint xsmall" data-testid="about-foot">
            {t('To update, install or build a newer version of Open Ode Agent yourself.')}
          </div>
        </div>
      </div>
    </div>
  )
}
