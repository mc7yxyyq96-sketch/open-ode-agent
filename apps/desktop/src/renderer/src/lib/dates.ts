import { getLocale, t as tr } from '../i18n'
export type DateBucket = 'Today' | 'Yesterday' | 'Previous 7 days' | 'Previous 30 days' | 'Older'
export const BUCKETS: DateBucket[] = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older']

const startOfDay = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Calendar bucket for a timestamp, in local time. */
export function dateBucket(ts: number | string, now = Date.now()): DateBucket {
  const t = typeof ts === 'string' ? Date.parse(ts) : ts
  const today = startOfDay(now)
  const day = 86_400_000
  if (t >= today) return 'Today'
  if (t >= today - day) return 'Yesterday'
  if (t >= today - 7 * day) return 'Previous 7 days'
  if (t >= today - 30 * day) return 'Previous 30 days'
  return 'Older'
}

/** Group items by bucket, keeping each group's input order and dropping empty buckets. */
export function groupByDate<T>(items: T[], when: (x: T) => number | string, now = Date.now()) {
  const map = new Map<DateBucket, T[]>()
  for (const x of items) {
    const b = dateBucket(when(x), now)
    map.set(b, [...(map.get(b) ?? []), x])
  }
  return BUCKETS.filter((b) => map.has(b)).map((b) => ({ label: b, items: map.get(b)! }))
}

/** Short relative time: "now", "5m", "3h", "2d", or a date. */
export function relTime(ts: number | string, now = Date.now()): string {
  const t = typeof ts === 'string' ? Date.parse(ts) : ts
  const s = Math.max(0, (now - t) / 1000)
  if (s < 60) return tr('now')
  if (s < 3600) return tr('{n}m', { n: Math.floor(s / 60) })
  if (s < 86400) return tr('{n}h', { n: Math.floor(s / 3600) })
  if (s < 7 * 86400) return tr('{n}d', { n: Math.floor(s / 86400) })
  return new Date(t).toLocaleDateString(getLocale() === 'zh-CN' ? 'zh-CN' : [], { month: 'short', day: 'numeric' })
}
