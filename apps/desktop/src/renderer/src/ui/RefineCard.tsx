// The card a /refine review leaves above the composer: what it suggested and where each suggestion stands.
import type { RefineResponse } from '@ode/server'
import { CircleAlert, Sparkles, X } from 'lucide-react'
import { t } from '../i18n'
import { REFINE_DROP_LABEL, REFINE_KIND_LABEL, refineItemState, refineSummary } from '../lib/refine'
import { Spinner } from './Tool'

export type RefineCardState = { sid: string; busy: true; note?: string } | { sid: string; busy?: false; result: RefineResponse } | { sid: string; busy?: false; error: string }

export function RefineCard({ s, minRuns, onOpen, onClose }: { s: RefineCardState; minRuns: number; onOpen(): void; onClose(): void }) {
  return (
    <div className="refine-card pop-in" role="status" data-testid="refine-card">
      <div className="refine-head">
        <Sparkles size={15} />
        <strong className="grow">{t('Lesson review (/refine)')}</strong>
        <button className="icon-btn xs" onClick={onClose} aria-label={t('Dismiss')}>
          <X size={13} />
        </button>
      </div>
      {'busy' in s && s.busy && (
        <div className="small faint">
          <Spinner /> {t('Masking this chat and reviewing it…')}
        </div>
      )}
      {'error' in s && (
        <div className="small sec-warn">
          <CircleAlert size={12} /> {s.error}
        </div>
      )}
      {'result' in s && (
        <>
          <div className="small">{refineSummary(s.result)}</div>
          {s.result.items.map((i) => (
            <div className="refine-item" key={i.id}>
              <div className="small">
                <span className="refine-kind">{t(REFINE_KIND_LABEL[i.kind])}</span>
                {i.target && <span className="mono xsmall faint"> {i.target}</span>} <strong>{i.title}</strong>
              </div>
              <div className="xsmall faint">{i.text}</div>
              <div className="xsmall">{refineItemState(i, minRuns)}</div>
            </div>
          ))}
          {s.result.dropped.length > 0 && (
            <div className="xsmall faint">
              {t('Dropped')}: {s.result.dropped.map((d) => `${d.title} (${t(REFINE_DROP_LABEL[d.reason])})`).join(' · ')}
            </div>
          )}
          <div className="refine-actions">
            <button className="btn sm" onClick={onOpen} data-testid="refine-open">
              {t('Review in Experience')}
            </button>
            <span className="xsmall faint">{t('Nothing is used until you approve it; every change can be undone.')}</span>
          </div>
        </>
      )}
    </div>
  )
}
