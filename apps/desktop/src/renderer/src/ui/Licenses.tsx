// About → Open-source licenses. A summary card (package counts by license) and a dialog to search the bundled packages and read each one's license and NOTICE text. Read-only: the
// data is the notices file shipped next to the app (resources/THIRD_PARTY_NOTICES.txt).
import { Check, ChevronRight, ClipboardCopy, FileText, Scale, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { filterPackages, licenseChips, OTHER_LICENSES, packageText, withNotice, type LicensesState, type ThirdPartyPackage } from '../../../shared/licenses'
import { t } from '../i18n'
import { useFold } from '../lib/fold-mode'
import { keepSystemFocus } from './Onboarding'

export function useLicenses(): LicensesState | undefined {
  const [s, setS] = useState<LicensesState>()
  useEffect(() => {
    void window.agent?.licenses?.state().then(setS, () => setS({ available: false, reason: 'missing' }))
  }, [])
  return s
}

const chipLabel = (id: string) => (id === OTHER_LICENSES ? t('Other') : id)

/** The About page card. */
export function LicensesSection({ startOpen = false }: { startOpen?: boolean }) {
  const state = useLicenses()
  const [open, setOpen] = useState(startOpen)
  if (!window.agent?.licenses) return null
  const chips = state?.available ? licenseChips(state.licenses) : []
  return (
    <div className="diag tp-card" data-testid="tp-section">
      <div className="diag-head">
        <span className="sbx-net-icon">
          <Scale size={15} />
        </span>
        <div className="sbx-net-text">
          <div className="sbx-net-title">{t('Open-source licenses')}</div>
          <div className="faint xsmall" data-testid="tp-status">
            {!state
              ? t('Loading…')
              : state.available
                ? t('Open Ode Agent is built on {n} open-source packages. Their licenses and notices ship with the app.', { n: state.count })
                : state.reason === 'dev'
                  ? t('Not generated in this development build. Run pnpm --filter @ode/desktop notices to create them.')
                  : t('The notices file is missing from this installation. Reinstall Open Ode Agent to restore it.')}
          </div>
        </div>
      </div>
      {state?.available && (
        <>
          <div className="tp-mix" aria-label={t('Packages by license')}>
            {chips.map((c) => (
              <span key={c.id} className="tp-mix-item">
                <b>{c.count}</b> {chipLabel(c.id)}
              </span>
            ))}
          </div>
          <div className="diag-actions">
            <button className="btn sm primary" onClick={() => setOpen(true)} data-testid="tp-open">
              <Scale size={13} /> {t('View licenses…')}
            </button>
            <button className="btn sm" onClick={() => void window.agent?.licenses?.open()} title={state.file}>
              <FileText size={13} /> {t('Open the full notices file')}
            </button>
          </div>
        </>
      )}
      {open && state?.available && <LicensesDialog state={state} onClose={() => setOpen(false)} />}
    </div>
  )
}

export function LicensesDialog({ state, onClose }: { state: Extract<LicensesState, { available: true }>; onClose(): void }) {
  const search = useRef<HTMLInputElement>(null)
  const fold = useFold()
  const [q, setQ] = useState('')
  const [lic, setLic] = useState<string | null>(null)
  const [openRow, setOpenRow] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || document.documentElement.hasAttribute('data-app-locked')) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  const chips = useMemo(() => licenseChips(state.licenses), [state.licenses])
  const list = useMemo(() => filterPackages(state.packages, q, lic, state.licenses), [state.packages, state.licenses, q, lic])
  const notices = withNotice(state.packages).length
  const key = (p: ThirdPartyPackage) => `${p.name}@${p.version}`
  const copy = (p: ThirdPartyPackage) => void navigator.clipboard?.writeText(packageText(p)).then(() => setCopied(key(p)), () => {})
  return (
    <div className="overlay fb-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fb tp pop-in" role="dialog" aria-modal="true" aria-labelledby="tp-title" data-testid="tp-dialog" onKeyDown={keepSystemFocus}>
        <header className="onb-head">
          <Scale size={16} className="fb-icon" />
          <div className="grow">
            <h2 id="tp-title" className="fb-title">
              {t('Open-source licenses')}
            </h2>
            <div className="faint xsmall">
              {t('{n} packages', { n: state.count })} · {t('{n} with a NOTICE', { n: notices })}
              {state.version ? ` · ${t('as shipped with version {v}', { v: state.version })}` : ''}
            </div>
          </div>
          <button className="icon-btn sm" onClick={onClose} title={t('Close (Esc)')} aria-label={t('Close licenses')}>
            <X size={15} />
          </button>
        </header>
        <div className="tp-search">
          <Search size={14} />
          <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search packages or licenses')} aria-label={t('Search packages or licenses')} autoFocus data-testid="tp-search" />
          {fold && q && (
            <button type="button" className="icon-btn sm" aria-label={t('Clear search')} onClick={() => { setQ(''); search.current?.focus() }}>
              <X size={13} />
            </button>
          )}
        </div>
        <div className="tp-chips" role="radiogroup" aria-label={t('Filter by license')}>
          <button role="radio" aria-checked={lic === null} className={lic === null ? 'on' : ''} onClick={() => setLic(null)} data-testid="tp-chip" data-license="">
            {t('All')} <span className="tp-n">{state.count}</span>
          </button>
          {chips.map((c) => (
            <button key={c.id} role="radio" aria-checked={lic === c.id} className={lic === c.id ? 'on' : ''} onClick={() => setLic(lic === c.id ? null : c.id)} data-testid="tp-chip" data-license={c.id}>
              {chipLabel(c.id)} <span className="tp-n">{c.count}</span>
            </button>
          ))}
        </div>
        <ul className="tp-list" aria-label={t('Packages')}>
          {list.length === 0 && <li className="tp-empty faint small" role="status">{t('No package matches “{q}”.', { q })}</li>}
          {list.map((p) => {
            const k = key(p)
            const isOpen = openRow === k
            return (
              <li key={k} className={`tp-row ${isOpen ? 'open' : ''}`} data-testid="tp-row" data-name={p.name}>
                <button className="tp-row-head" aria-expanded={isOpen} onClick={() => setOpenRow(isOpen ? null : k)}>
                  <ChevronRight size={13} className="tp-chev" />
                  <span className="tp-name">{p.name}</span>
                  <span className="tp-ver mono faint">{p.version}</span>
                  {p.noticeText && <span className="tp-badge soft">NOTICE</span>}
                  <span className="grow" />
                  <span className="tp-lic">{p.license}</span>
                </button>
                {isOpen && (
                  <div className="tp-detail">
                    {p.repository && <div className="faint xsmall mono tp-src">{p.repository}</div>}
                    {p.noticeText && (
                      <>
                        <div className="tp-label">NOTICE</div>
                        <pre className="tp-text mono">{p.noticeText}</pre>
                      </>
                    )}
                    <div className="tp-label">{t('License')}</div>
                    <pre className="tp-text mono">{p.licenseText ?? t('No license file in the package; its package.json says “{license}”.', { license: p.license })}</pre>
                    <div className="diag-actions">
                      <button className="btn sm" onClick={() => copy(p)}>
                        {copied === k ? <Check size={13} /> : <ClipboardCopy size={13} />} {copied === k ? t('Copied') : t('Copy')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        <div className="diag-actions tp-foot">
          <span className="faint xsmall grow">{t('Electron and Chromium list their own licenses in LICENSES.chromium.html next to the app.')}</span>
          <button className="btn sm" onClick={() => void window.agent?.licenses?.open()} title={state.file}>
            <FileText size={13} /> {t('Open the full notices file')}
          </button>
        </div>
      </div>
    </div>
  )
}
