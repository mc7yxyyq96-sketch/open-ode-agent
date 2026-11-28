import type { QueueItem } from '@ode/server'
import { tn, t } from '../i18n'

/** how a message typed while the agent works is delivered */
export type Delivery = 'queue' | 'steer'

/**
 * Composer Enter while busy: plain Enter queues the message for after the turn, ⌘/Ctrl+Enter steers
 * the running turn (added before its next model call). Returns null when the key does not send.
 */
export function deliveryForKey(e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing?: boolean }, busy: boolean): Delivery | 'send' | null {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return null
  if (!busy) return 'send'
  return e.metaKey || e.ctrlKey ? 'steer' : 'queue'
}

export interface QueueView {
  steers: QueueItem[]
  queued: QueueItem[]
  /** nothing runs them by itself: the last turn stopped or failed with messages still waiting */
  paused: boolean
  title: string
  hint: string
}

export function queueView(items: QueueItem[], busy: boolean): QueueView {
  const steers = items.filter((i) => i.kind === 'steer')
  const queued = items.filter((i) => i.kind === 'queue')
  const paused = !busy && items.length > 0
  const parts = [steers.length ? tn(steers.length, '{n} steering message', '{n} steering messages') : '', queued.length ? tn(queued.length, '{n} queued', '{n} queued') : ''].filter(Boolean)
  const title = paused ? t('Queue paused · {parts}', { parts: parts.join(' · ') }) : parts.join(' · ')
  const hint = paused
    ? t('The last turn was stopped. Send one now, edit, or remove.')
    : steers.length
      ? t('Steering joins this turn before the next step')
      : t('Runs when this turn finishes')
  return { steers, queued, paused, title, hint }
}

/** one-line preview for the queue list */
export function previewText(text: string, max = 140): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

/** BL-054c: what the queue row shows for a pending message, including one that is only images */
export function queueRowLabel(it: Pick<QueueItem, 'text' | 'images'>, max = 140): { text: string; empty: boolean; images: string } {
  const n = it.images?.length ?? 0
  const images = n ? tn(n, '{n} image', '{n} images') : ''
  const text = previewText(it.text, max)
  return text ? { text, empty: false, images } : { text: images || t('(empty)'), empty: true, images }
}

/**
 * BL-054c: the text an inline edit saves, or null when nothing should be sent. A message with images
 * may be cleared to images only; one without images needs some text.
 */
export function queueEditResult(draft: string, it: Pick<QueueItem, 'text' | 'images'>): string | null {
  const t = draft.trim()
  if (t === it.text.trim()) return null
  if (!t && !it.images?.length) return null
  return t
}

/** BL-054c: removing an image is offered unless it would leave the message with nothing in it */
export function canRemoveQueuedImage(it: Pick<QueueItem, 'text' | 'images'>): boolean {
  return !!it.text.trim() || (it.images?.length ?? 0) > 1
}
