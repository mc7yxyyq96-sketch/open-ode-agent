import type { ChatItem } from '@ode/client'
import { CircleCheck, CircleSlash, Repeat, RotateCw, WifiOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t, tmap, tn } from '../i18n'
import { tj } from '../i18n/react'

type Retry = Extract<ChatItem, { kind: 'retry' }>
type Loop = Extract<ChatItem, { kind: 'loop' }>

export const REASON_TITLE: Record<Retry['reason'], string> = tmap({
  network: 'Connection to the model dropped',
  rate_limit: 'The provider is rate limiting',
  server: 'The provider had an error',
  timeout: 'The model stopped responding',
})

/** seconds left until `at` (client clock), ticking while mounted */
function useCountdown(at: number, live: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(t)
  }, [live, at])
  return Math.max(0, at - now)
}

/** A model call failed and is retried with backoff (BL-030); collapses to a quiet line once it recovers. */
export function RetryCard({ item }: { item: Retry }) {
  const waiting = item.state === 'waiting'
  const left = useCountdown(item.retryAt, waiting)
  if (item.state === 'recovered')
    return (
      <div className="retry-note ok stream-retry" data-state="recovered" role="status">
        <CircleCheck size={13} />
        <span>{tn(item.attempt, 'Recovered after {n} retry', 'Recovered after {n} retries')}</span>
        <span className="faint">· {t('last issue: {issue}', { issue: `${item.status ? `${item.status} ` : ''}${REASON_TITLE[item.reason].toLowerCase()}` })}</span>
      </div>
    )
  if (item.state !== 'waiting')
    return (
      <div className="retry-note stream-retry" data-state={item.state} role="status">
        <CircleSlash size={13} />
        <span>{item.state === 'stopped' ? t('Retry cancelled') : tn(item.attempt, 'Gave up after {n} retry', 'Gave up after {n} retries')}</span>
      </div>
    )
  const pct = item.delayMs > 0 ? Math.min(100, (left / item.delayMs) * 100) : 0
  const Icon = item.reason === 'network' ? WifiOff : RotateCw
  return (
    <div className={`retry-card stream-retry ${item.reason}${item.resume ? ' resume' : ''}`} data-state="waiting" data-resume={item.resume ? 'true' : undefined} role="status" aria-live="polite">
      <div className="retry-icon">
        <Icon size={15} />
      </div>
      <div className="retry-body">
        <div className="retry-title">
          {item.resume ? t('Waiting for the model connection to come back') : REASON_TITLE[item.reason]}
          {item.status ? <span className="retry-code">{item.status}</span> : null}
        </div>
        <div className="retry-msg" title={item.message}>
          {item.resume ? t('The work so far is kept; this step starts again when the connection is back · {msg}', { msg: item.message }) : item.message}
        </div>
      </div>
      <div className="retry-side">
        <div className="retry-count">
          <RotateCw size={12} className={left === 0 ? 'spin' : ''} />
          {left > 0 ? t('Retrying in {s}s', { s: Math.ceil(left / 1000) }) : t('Retrying…')}
        </div>
        <div className="retry-attempt">
          {item.resume ? t('long wait {n} of {max}', { n: item.attempt, max: item.maxAttempts }) : t('attempt {n} of {max}', { n: item.attempt, max: item.maxAttempts })}
        </div>
      </div>
      <div className="retry-bar" style={{ width: `${pct}%` }} />
    </div>
  )
}

/** The loop guard saw the same tool call with the same result over and over (BL-030). */
export function LoopNote({ item }: { item: Loop }) {
  if (item.action === 'warned')
    return (
      <div className="loop-note" role="status">
        <Repeat size={12} />
        <span>{tj('{tool} returned the same result {count}× in a row · asked the agent to change approach', { tool: <b>{item.tool}</b>, count: item.count })}</span>
      </div>
    )
  return (
    <div className="loop-card" role="status">
      <div className="retry-icon">
        <Repeat size={15} />
      </div>
      <div className="retry-body">
        <div className="retry-title">{t('Stopped a loop')}</div>
        <div className="retry-msg wrap">
          {tj('The agent made the same {tool} call {count} times and got the same result each time, so the turn was ended to save time and tokens. Give it a hint or a different angle to continue.', { tool: <b>{item.tool}</b>, count: item.count })}
        </div>
      </div>
    </div>
  )
}
