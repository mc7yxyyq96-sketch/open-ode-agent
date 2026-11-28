// BL-084: the system-notification request the renderer hands to the main process (validated there).

export interface NotifyRequest {
  title: string
  body: string
  /** session to focus when the notification is clicked */
  sessionId?: string
  /** our own chime already played (or sounds are off): keep the OS quiet */
  silent: boolean
  /** INV-7i: the request it is about — `notify:close` withdraws it once that request is answered (e.g. in another window) */
  tag?: string
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** validate an untrusted IPC payload; null when unusable */
export function parseNotifyRequest(v: unknown): NotifyRequest | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.title !== 'string' || !o.title.trim()) return null
  const body = typeof o.body === 'string' ? o.body : ''
  const sid = typeof o.sessionId === 'string' && /^[\w.-]{1,128}$/.test(o.sessionId) ? o.sessionId : undefined
  const tag = notifyTag(o.tag)
  return { title: clip(o.title.replace(/\s+/g, ' ').trim(), 120), body: clip(body.trim(), 400), ...(sid ? { sessionId: sid } : {}), silent: o.silent !== false, ...(tag ? { tag } : {}) }
}

/** INV-7i: a notification tag (a request id) from untrusted IPC; undefined when unusable */
export const notifyTag = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w.:-]{1,128}$/.test(v) ? v : undefined)

/** dock / taskbar badge: a non-negative integer, capped */
export const badgeValue = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(99, Math.floor(n)) : 0)
