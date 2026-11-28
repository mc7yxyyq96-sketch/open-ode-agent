import type { ChatItem } from '@ode/client'
import { Play } from 'lucide-react'
import { t } from '../i18n'
import { stepLimitContinueText, stepLimitNoticeText } from '../lib/step-limit'

/** The turn paused at its step cap. Continue sends one message that resumes the same task in this chat. */
export function StepLimitNotice({ id, steps, items, busy, onContinue }: { id: string; steps: number; items: ChatItem[]; busy: boolean; onContinue: () => void }) {
  const i = items.findIndex((x) => x.id === id)
  const later = i >= 0 && items.slice(i + 1).some((x) => x.kind === 'user' || (x.kind === 'notice' && x.resume))
  return (
    <div className="notice resume" role="status" data-testid="step-limit-notice">
      <span>{stepLimitNoticeText(steps)}</span>
      {!busy && !later && (
        <button type="button" className="btn primary xs" data-testid="step-limit-continue" onClick={onContinue}>
          <Play size={12} /> {t('Continue')}
        </button>
      )}
    </div>
  )
}

export { stepLimitContinueText }
