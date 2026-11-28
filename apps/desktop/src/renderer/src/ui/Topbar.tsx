import { Ellipsis } from 'lucide-react'
import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { moreBadge, moreLabel, type TopbarPlan, type TopbarTab } from '../lib/topbar'
import { Menu } from './Menu'
import { t } from '../i18n'

export type PanelTab = TopbarTab & { icon: ReactNode; warn?: boolean; live?: boolean }

/** Content-box width of an element, kept current with a ResizeObserver. */
export function useContentWidth(ref: RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const cs = getComputedStyle(el)
      setW(Math.round(el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0')))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}

/** Side-panel tabs that fold into a "More" menu when the header runs out of room (BL-102). */
export function PanelTabs({ tabs, plan, panel, onPanel }: { tabs: PanelTab[]; plan: TopbarPlan; panel: string | null; onPanel: (id: string | null) => void }) {
  const inline = tabs.filter((t) => plan.inline.includes(t.id))
  const hidden = tabs.filter((t) => plan.overflow.includes(t.id))
  const badge = moreBadge(tabs, plan.overflow)
  const count = (t: PanelTab) => t.count && <span className={`count ${t.warn ? 'warn' : ''} ${t.live ? 'live' : ''}`}>{t.count}</span>
  return (
    <div className={`panel-toggles ${plan.labels ? '' : 'icons'}`}>
      <div className="ptabs" role="tablist" aria-label={t('Side panels')}>
        {inline.map((t) => (
          <button
            key={t.id}
            role="tab"
            data-panel={t.id}
            aria-selected={panel === t.id}
            className={`ptab ${panel === t.id ? 'on' : ''}`}
            onClick={() => onPanel(panel === t.id ? null : t.id)}
            title={t.count ? `${t.label} · ${t.count}` : t.label}
            aria-label={plan.labels ? undefined : t.label}
          >
            {t.icon}
            {plan.labels && <span className="ptab-label">{t.label}</span>}
            {count(t)}
          </button>
        ))}
      </div>
      {hidden.length > 0 && (
        <Menu
          label={t('More panels')}
          align="end"
          width={220}
          className="ptab-more-wrap"
          onSelect={(id) => onPanel(id)}
          items={hidden.map((x) => ({
            id: x.id,
            label: x.label,
            icon: x.icon,
            hint: x.count ? <span className={`count ${x.warn ? 'warn' : ''} ${x.live ? 'live' : ''}`}>{x.count}</span> : undefined,
            section: t('Panels'),
          }))}
          trigger={(p) => (
            <button
              ref={p.ref}
              className={`ptab ptab-more ${p.open ? 'on' : ''}`}
              onClick={p.toggle}
              aria-haspopup={p['aria-haspopup']}
              aria-expanded={p['aria-expanded']}
              aria-controls={p['aria-controls']}
              title={moreLabel(tabs, plan.overflow)}
              aria-label={moreLabel(tabs, plan.overflow)}
            >
              <Ellipsis size={15} />
              {badge && <span className={`more-dot ${badge}`} aria-hidden />}
            </button>
          )}
        />
      )}
    </div>
  )
}
