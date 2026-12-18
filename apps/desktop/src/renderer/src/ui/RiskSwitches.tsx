import { ShieldAlert, ShieldCheck, X } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { AgentClient } from '@ode/client'
import { getLocale, t } from '../i18n'
import { cancelRisk, askRiskConsent, closeRiskPanel, confirmRisk, openRiskPanel, refreshRisk, riskIndicator, riskText, riskUi, turnRiskOff, type RiskSwitch } from '../lib/risk'
import { RiskConsentDialog, useRiskDialog } from './RiskConsentDialog'
import { AutoArchiveHost } from './AutoArchive' // rides along too
import { PresetsHost } from './Presets' // 预设: and this one

type RiskClient = Pick<AgentClient, 'riskSwitches' | 'enableRiskSwitch' | 'disableRiskSwitch'>

const viaName = (v?: string) => (v === 'cli' ? t('terminal') : t('desktop'))
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(getLocale() === 'zh-CN' ? 'zh-CN' : undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '')

/** the persistent indicator while a switch is on (red), or while Full access waits for its one-time confirm */
export function RiskIndicator(props: { on: RiskSwitch[]; reconfirm: RiskSwitch[]; onOpen(): void; inBar?: boolean }) {
  const { on, reconfirm } = props
  const where = props.inBar ? ' in-bar' : ''
  if (!on.length && !reconfirm.length) return null
  if (on.length)
    return (
      <button className={`risk-indicator on${where}`} onClick={props.onOpen} title={on.map((s) => riskText(s).title).join(' · ')} data-testid="risk-indicator">
        <ShieldAlert size={13} /> {t('Risk switches {n}', { n: on.length })}
        {!props.inBar && <span className="ri-names">{on.map((s) => riskText(s).title).join(' · ')}</span>}
      </button>
    )
  return (
    <button className={`risk-indicator wait${where}`} onClick={props.onOpen} title={t('{name} paused — confirm once', { name: riskText(reconfirm[0]!).title })} data-testid="risk-indicator">
      <ShieldAlert size={13} /> {props.inBar ? t('{name}: confirm', { name: riskText(reconfirm[0]!).title }) : t('{name} paused — confirm once', { name: riskText(reconfirm[0]!).title })}
    </button>
  )
}

/** the list: each switch with what it does, its state, when and where it was turned on; on needs the warning, off is one press */
export function RiskSwitchesPanel(props: { switches: RiskSwitch[]; error?: string; onOn(id: string): void; onOff(id: string): void; onClose(): void }) {
  const dialog = useRiskDialog(props.onClose)
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && props.onClose()} data-testid="risk-panel">
      <div ref={dialog} tabIndex={-1} onKeyDown={(e) => e.stopPropagation()} className="sheet risk-panel pop-in" role="dialog" aria-labelledby="risk-panel-title" aria-modal="true">
        <h2 id="risk-panel-title">
          <ShieldAlert size={16} /> {t('Risk switches')}
          <button className="btn ghost icon rk-close" onClick={props.onClose} aria-label={t('Close')}>
            <X size={14} />
          </button>
        </h2>
        <p className="rk-p">{t('Behaviours that can do real damage are off by default. Only you can turn them on, here; chats and tool calls never can.')}</p>
        {props.switches.map((s) => {
          const text = riskText(s)
          return (
            <div key={s.id} className={`rk-row ${s.on ? 'on' : ''}`} data-switch={s.id}>
              <div className="rk-row-main">
                <div className="rk-row-title">
                  {s.on ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />} {text.title} <span className={`rk-level ${s.level}`}>{s.level === 'high' ? t('High risk') : t('Medium risk')}</span>
                </div>
                <div className="rk-row-sub">{text.summary}</div>
                <div className="rk-row-state">
                  {s.on
                    ? t('On since {when}, confirmed on the {via}', { when: when(s.consentedAt), via: viaName(s.consentedVia) })
                    : s.needsReconfirm
                      ? t('Paused: the warning is new or this is the first start after the update. {n} chats wait for it.', { n: s.waiting ?? 0 })
                      : t('Off')}
                </div>
              </div>
              {s.on ? (
                <button className="btn" onClick={() => props.onOff(s.id)} data-testid={`risk-off-${s.id}`}>
                  {t('Turn off')}
                </button>
              ) : (
                <button className="btn primary warn" onClick={() => props.onOn(s.id)} data-testid={`risk-on-${s.id}`}>
                  {s.needsReconfirm ? t('Confirm again…') : t('Turn on…')}
                </button>
              )}
            </div>
          )
        })}
        {props.error && <div className="rk-error" role="alert">{props.error}</div>}
      </div>
    </div>
  )
}

/** rendered once by App: indicator, panel, and the warning dialog */
export function RiskSwitchesHost(props: { client: RiskClient | undefined }) {
  const { client } = props
  const s = useSyncExternalStore(riskUi.subscribe, riskUi.get)
  useEffect(() => {
    void refreshRisk(client)
    const timer = setInterval(() => void refreshRisk(client), 30_000)
    return () => clearInterval(timer)
  }, [client])
  // P10: the warnings name combinations with your current settings, so read the list again when the panel opens
  useEffect(() => {
    if (s.panel) void refreshRisk(client)
  }, [s.panel, client])
  // the indicator sits in the active workspace header (.mbw-bar right after .mbw-badge) or in the main title bar
  // right after the chat's name (.topbar .crumbs), falling back to fixed-top when neither bar is mounted
  const [bar, setBar] = useState<{ el: Element; rev: number } | null>(null)
  useEffect(() => {
    const slot = document.createElement('span')
    slot.className = 'risk-slot'
    let rev = 0
    const place = () => {
      const mbwBadge = document.getElementsByClassName('mbw-badge')[0]
      if (!mbwBadge && slot.isConnected && slot.parentElement?.classList.contains('topbar') && slot.previousElementSibling?.classList.contains('crumbs')) {
        return
      }
      const mbwAnchor = mbwBadge?.closest('.mbw-bar') ? mbwBadge : null
      const anchor = mbwAnchor ?? document.querySelector('.topbar .crumbs')
      if (anchor) {
        if (anchor.nextElementSibling !== slot || !slot.isConnected) {
          anchor.after(slot)
          rev += 1
          setBar({ el: slot, rev })
        } else {
          setBar((prev) => prev ?? { el: slot, rev })
        }
      } else {
        if (slot.isConnected) slot.remove()
        setBar((prev) => (prev === null ? prev : null))
      }
    }
    place()
    const obs = typeof MutationObserver === 'function' ? new MutationObserver(place) : null
    obs?.observe(document.body, { childList: true, subtree: true })
    const timer = setInterval(place, 1500)
    return () => {
      obs?.disconnect()
      clearInterval(timer)
      slot.remove()
    }
  }, [])
  const { on, reconfirm } = riskIndicator(s.list)
  const asking = s.asking && s.list?.switches.find((x) => x.id === s.asking!.id)
  const barConnected = !!bar?.el.isConnected
  const mark = <RiskIndicator on={on} reconfirm={reconfirm} onOpen={openRiskPanel} inBar={barConnected} />
  return (
    <>
      {barConnected && bar ? createPortal(mark, bar.el) : mark}
      {s.panel && s.list && !asking && <RiskSwitchesPanel switches={s.list.switches} error={s.error} onOn={(id) => void askRiskConsent(id)} onOff={(id) => client && void turnRiskOff(client, id)} onClose={closeRiskPanel} />}
      {client && 'autoArchive' in client && <AutoArchiveHost client={client as unknown as AgentClient} />}
      {client && 'presets' in client && <PresetsHost client={client as unknown as AgentClient} />}
      {asking && <RiskConsentDialog key={asking.textVersion} sw={asking} error={s.error} onConfirm={(ack) => client && void confirmRisk(client, asking, ack)} onClose={cancelRisk} />}
    </>
  )
}
