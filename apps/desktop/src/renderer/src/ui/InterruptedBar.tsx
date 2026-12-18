import { Play, TriangleAlert } from 'lucide-react'
import { interruptedDetail, interruptedError, interruptedHead, type InterruptedInfo } from '../lib/interrupted'
import { t } from '../i18n'

/** note above the message box when the last turn was cut off by a crash / quit ("Continue" picks it up). */
export function InterruptedBar({ info, onContinue, onDismiss, pending }: { pending?: boolean; info: InterruptedInfo; onContinue: () => void; onDismiss: () => void }) {
  const detail = interruptedDetail(info)
  return (
    <div className="int-bar" role="status" aria-busy={pending} data-testid="interrupted-bar" data-cause={info.cause} title={interruptedError(info)}>
      <span className="int-ico" aria-hidden>
        <TriangleAlert size={14} />
      </span>
      <div className="int-main">
        <span className="int-head">{interruptedHead(info)}</span>
        {detail && <span className="int-detail faint">{detail}</span>}
      </div>
      <button className="btn ghost xs" disabled={pending} data-testid="interrupted-dismiss" onClick={onDismiss} title={t('Close the open tool calls and leave the chat as it is')}>
        {t('Not now')}
      </button>
      <button className="btn primary xs int-go" disabled={pending} data-testid="interrupted-continue" onClick={onContinue} title={t('Send “continue”; the agent checks the current state first')}>
        <Play size={12} /> {t('Continue')}
      </button>
    </div>
  )
}
