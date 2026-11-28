/**
 * BL-301b: the "Continue" card. When the app or the model connection died in the middle of a turn, the chat is opened later
 * with an unfinished turn (`SessionDetail.interrupted`). The card says what was cut off and offers Continue / Not now.
 * Pure text helpers (unit-tested); the card is `ui/InterruptedBar.tsx`.
 */
import type { SessionDetail } from '@ode/server'
import { getLocale, t } from '../i18n'

export type InterruptedInfo = NonNullable<SessionDetail['interrupted']>

/** the message "Continue" sends (shown in the transcript like any message; the model answers in the user's language) */
export function continueText(): string {
  return t('Continue the unfinished work from where you were interrupted.')
}

/** "7:40 AM", "Yesterday 7:40 AM" or "Nov 3 7:40 AM" */
export function whenText(at: string, now = Date.now(), locale = getLocale()): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const loc = locale === 'zh-CN' ? 'zh-CN' : 'en-US'
  const time = d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' })
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000)
  if (diff <= 0) return time
  if (diff === 1) return t('Yesterday {time}', { time })
  return `${d.toLocaleDateString(loc, { month: 'short', day: 'numeric' })} ${time}`
}

/** card headline: "The last turn was cut off · 7:40 AM" */
export function interruptedHead(i: InterruptedInfo, now = Date.now()): string {
  const when = i.updatedAt ? whenText(i.updatedAt, now) : ''
  // BL-301b: the model connection kept failing (the app was fine)
  if (i.cause === 'model') return when ? t('The model connection dropped and the turn stopped · {time}', { time: when }) : t('The model connection dropped and the turn stopped')
  return when ? t('The last turn was cut off · {time}', { time: when }) : t('The last turn was cut off')
}

/** card body: what was running and what was left open; empty parts are left out */
export function interruptedDetail(i: InterruptedInfo): string {
  const parts: string[] = []
  if (i.prompt) parts.push(t('Working on “{prompt}”', { prompt: i.prompt.length > 80 ? `${i.prompt.slice(0, 79)}…` : i.prompt }))
  if (i.step > 0) parts.push(t('stopped at step {step}', { step: i.step }))
  const n = i.pending.length
  if (i.cause === 'model') parts.push(t('your work so far is kept'))
  if (n > 0) parts.push(n === 1 ? t('1 tool call never finished (marked as interrupted)') : t('{n} tool calls never finished (marked as interrupted)', { n }))
  return parts.join(' · ')
}

/** BL-301b: the last connection error, shown as the card's hover text */
export function interruptedError(i: InterruptedInfo): string | undefined {
  return i.cause === 'model' && i.error ? i.error : undefined
}

/** show the card: something is cut off and no turn runs now */
export function showInterrupted(i: InterruptedInfo | undefined, busy: boolean): i is InterruptedInfo {
  return !!i && !busy
}
