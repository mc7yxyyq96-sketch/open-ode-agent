// BL-097b: pure helpers for the Permissions side panel (the session's permission audit trail).
import type { PermissionAuditResponse } from '@ode/server'
import { t, tmap, tn } from '../i18n'

export type AuditEntry = PermissionAuditResponse['entries'][number]
export type AuditFilter = 'all' | 'denied' | 'asked' | 'auto' | 'safety'
export type AuditTone = 'ok' | 'err' | 'warn'

export const AUDIT_FILTERS: { id: AuditFilter; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'Every recorded decision' },
  { id: 'denied', label: 'Denied', title: 'Calls that did not run (by you, a rule, the mode or a hook)' },
  { id: 'asked', label: 'Asked me', title: 'Calls that waited for your answer' },
  { id: 'auto', label: 'Auto', title: 'Decided without a prompt (rules, session rules, mode, hooks)' },
  // BL-224: only shown when this chat had one (see visibleFilters)
  { id: 'safety', label: 'Safety', title: 'Built-in safety checks: asked every time, even in Auto; rules can’t turn them off' },
]

/** BL-224: the filter strip; "Safety" only appears once a safety check happened (most chats never have one). */
export function visibleFilters(counts: Record<AuditFilter, number>): typeof AUDIT_FILTERS {
  return AUDIT_FILTERS.filter((f) => f.id !== 'safety' || counts.safety > 0)
}

export function matchesFilter(e: AuditEntry, f: AuditFilter): boolean {
  if (f === 'denied') return e.outcome !== 'allowed'
  if (f === 'asked') return !!e.asked
  if (f === 'auto') return !e.asked && e.by !== 'user'
  if (f === 'safety') return !!e.safety
  return true
}

/** Newest first, filtered. */
export function filterAudit(entries: AuditEntry[], f: AuditFilter): AuditEntry[] {
  const out: AuditEntry[] = []
  for (let i = entries.length - 1; i >= 0; i--) if (matchesFilter(entries[i]!, f)) out.push(entries[i]!)
  return out
}

export function auditCounts(entries: AuditEntry[]): Record<AuditFilter, number> {
  const c: Record<AuditFilter, number> = { all: 0, denied: 0, asked: 0, auto: 0, safety: 0 }
  for (const e of entries) for (const f of AUDIT_FILTERS) if (matchesFilter(e, f.id)) c[f.id]++
  return c
}

/** The outcome chip. A "deny" answer is the user's; anything else denied came from a rule, the mode or a hook. */
export function outcomeChip(e: AuditEntry): { label: string; tone: AuditTone } {
  if (e.outcome === 'interrupted') return { label: t('Stopped'), tone: 'warn' }
  if (e.outcome === 'denied') return { label: e.by === 'hook' ? t('Blocked') : t('Denied'), tone: 'err' }
  return { label: t('Allowed'), tone: 'ok' }
}

export const ACTOR: Record<AuditEntry['by'], string> = tmap({
  user: 'You',
  rule: 'Settings rule',
  'session-rule': 'Session rule',
  mode: 'Permission mode',
  hook: 'Hook',
  system: 'Agent',
  review: 'Auto-review',
})

/** Who decided, e.g. "You · always", "Settings rule", "Hook". */
export function whoLabel(e: AuditEntry): string {
  if (e.by !== 'user') return ACTOR[e.by] ?? e.by
  if (e.outcome === 'interrupted') return t('You · stopped')
  // BL-224: "always" on a safety check never added a rule (older logs, CLI/phone before BL-222): it approved once
  const always = e.answer === 'always' && !(e.safety && !e.rule)
  return always ? t('You · always') : e.answer === 'deny' || e.outcome === 'denied' ? t('You · denied') : t('You · once')
}

/**
 * BL-224: the line under a safety-check row's reason: what the check means and how it ended. Undefined for other rows.
 */
export function safetyNote(e: AuditEntry): string | undefined {
  if (!e.safety) return undefined
  if (e.asked) return t('Built-in safety check: asked every time, even in Auto. Rules can’t turn it off, so “always” isn’t offered.')
  if (e.outcome === 'denied') return t('Built-in safety check: refused without asking ({who}).', { who: whoLabel(e) })
  return t('Built-in safety check, let through by {who}.', { who: whoLabel(e) })
}

/** "0.4s", "12s", "2m 05s"; undefined when nobody was asked. */
export function fmtWait(ms?: number): string | undefined {
  if (ms === undefined || ms < 0) return undefined
  if (ms < 10_000) return t('{s}s', { s: (ms / 1000).toFixed(1) })
  const s = Math.round(ms / 1000)
  if (s < 60) return t('{s}s', { s })
  return t('{m}m {ss}s', { m: Math.floor(s / 60), ss: String(s % 60).padStart(2, '0') })
}

/** Local clock time (the panel always shows the user's own zone). */
export function auditTime(iso: string, locale?: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** Rule text from a reason like `allowed by rule Bash(git status*)` (shown as a code chip). */
export function ruleOf(e: AuditEntry): string | undefined {
  if (e.rule) return e.rule
  const m = /\brule (\S.*)$/.exec(e.reason)
  return m ? m[1] : undefined
}

/** Side-panel tab badge: the number of decisions, flagged when something was denied this session. */
export function auditBadge(r?: PermissionAuditResponse): { n: string; warn: boolean } {
  if (!r || !r.entries.length) return { n: '', warn: false }
  return { n: String(r.entries.length), warn: r.summary.denied > 0 }
}

/** Export toast text: where it went and how many secrets the export hid. */
export function exportNotice(where: string, redacted?: number): string {
  const n = redacted ?? 0
  return n ? `${where} · ${tn(n, '{n} secret redacted', '{n} secrets redacted')}` : where
}

/** Paths inside the workspace are shown relative to it (`/p/src/a.ts, /p/b.ts` → `src/a.ts, b.ts`). */
export function shortSubject(subject: string, cwd?: string): string {
  if (!cwd) return subject
  const root = cwd.endsWith('/') ? cwd : `${cwd}/`
  return subject.split(root).join('')
}

// ---- BL-227: time range, search, day groups and the "All chats" view ----

export type AuditScope = 'chat' | 'all'
export type AuditRange = 'any' | 'hour' | 'today' | 'week' | 'month'
export type AuditChat = { id: string; title?: string; cwd?: string; missing?: boolean }

export const AUDIT_RANGES: { id: AuditRange; label: string }[] = [
  { id: 'any', label: 'All time' },
  { id: 'hour', label: 'Last hour' },
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'Last 30 days' },
]

/** Start of a range in ms (today = local midnight); undefined for "any time". */
export function rangeStart(r: AuditRange, now: number = Date.now()): number | undefined {
  if (r === 'hour') return now - 3_600_000
  if (r === 'week') return now - 7 * 86_400_000
  if (r === 'month') return now - 30 * 86_400_000
  if (r === 'today') {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }
  return undefined
}

/** Entries inside the time range whose tool, subject, reason, rule, note, helper or chat title contain `text`. */
export function narrowAudit(entries: AuditEntry[], o: { range?: AuditRange; text?: string; now?: number; titles?: Map<string, string>; reasonText?: (reason: string) => string } = {}): AuditEntry[] {
  const since = rangeStart(o.range ?? 'any', o.now)
  const q = o.text?.trim().toLowerCase()
  if (since === undefined && !q) return entries
  return entries.filter((e) => {
    if (since !== undefined) {
      const at = Date.parse(e.at)
      if (!Number.isFinite(at) || at < since) return false
    }
    if (q) {
      // BL-229: the reason is also searched in the words the panel shows it in (zh)
      const hay = [e.tool, e.subject, e.reason, o.reasonText?.(e.reason) ?? '', e.rule ?? '', e.message ?? '', e.agent ?? '', o.titles?.get(e.sessionId) ?? '']
      if (!hay.some((v) => v.toLowerCase().includes(q))) return false
    }
    return true
  })
}

/** How many entries fall in each range (the range menu shows them). */
export function rangeCounts(entries: AuditEntry[], now: number = Date.now()): Record<AuditRange, number> {
  const c = { any: entries.length, hour: 0, today: 0, week: 0, month: 0 } as Record<AuditRange, number>
  const starts = AUDIT_RANGES.filter((r) => r.id !== 'any').map((r) => [r.id, rangeStart(r.id, now)!] as const)
  for (const e of entries) {
    const at = Date.parse(e.at)
    if (Number.isFinite(at)) for (const [id, s] of starts) if (at >= s) c[id]++
  }
  return c
}

/** The header summary for whatever is in view. */
export function summarize(entries: AuditEntry[]): { total: number; denied: number; asked: number; safety: number } {
  const s = { total: entries.length, denied: 0, asked: 0, safety: 0 }
  for (const e of entries) {
    if (e.outcome === 'denied') s.denied++
    if (e.asked) s.asked++
    if (e.safety) s.safety++
  }
  return s
}

const dayKeyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Local calendar day of a timestamp, `YYYY-MM-DD` ('' when unreadable). */
export function dayKey(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : dayKeyOf(d)
}

/** "Today", "Yesterday", "Thu, Oct 29" (and the year when it isn't this year). */
export function dayLabel(iso: string, now: number = Date.now(), locale?: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return t('Unknown date')
  const today = new Date(now)
  if (dayKeyOf(d) === dayKeyOf(today)) return t('Today')
  const y = new Date(now)
  y.setDate(y.getDate() - 1)
  if (dayKeyOf(d) === dayKeyOf(y)) return t('Yesterday')
  return d.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })
}

/** Clock time today, otherwise a short date and the time ("Oct 29, 11:17 AM") — for rows not under a day header. */
export function auditWhen(iso: string, now: number = Date.now(), locale?: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (dayKey(iso) === dayKeyOf(new Date(now))) return auditTime(iso, locale)
  const y = new Date(now)
  y.setDate(y.getDate() - 1)
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (dayKey(iso) === dayKeyOf(y)) return t('Yesterday {time}', { time })
  return `${d.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) })}, ${time}`
}

export type AuditDay = { key: string; label: string; entries: AuditEntry[] }

/** Newest-first rows cut into local days, newest day first; the order inside a day is kept. */
export function groupByDay(shown: AuditEntry[], now: number = Date.now(), locale?: string): AuditDay[] {
  const out: AuditDay[] = []
  const at = new Map<string, AuditDay>()
  for (const e of shown) {
    const key = dayKey(e.at)
    let g = at.get(key)
    if (!g) {
      g = { key, label: dayLabel(e.at, now, locale), entries: [] }
      at.set(key, g)
      out.push(g)
    }
    g.entries.push(e)
  }
  return out.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
}

export type AuditChatGroup = AuditChat & { entries: AuditEntry[]; denied: number; safety: number; latest: string }

/** Newest-first rows grouped by chat; the chat with the newest decision first. */
export function groupByChat(shown: AuditEntry[], chats: AuditChat[] = []): AuditChatGroup[] {
  const info = new Map(chats.map((c) => [c.id, c]))
  const at = new Map<string, AuditChatGroup>()
  const out: AuditChatGroup[] = []
  for (const e of shown) {
    let g = at.get(e.sessionId)
    if (!g) {
      g = { ...(info.get(e.sessionId) ?? { id: e.sessionId, missing: true }), id: e.sessionId, entries: [], denied: 0, safety: 0, latest: e.at }
      at.set(e.sessionId, g)
      out.push(g)
    }
    g.entries.push(e)
    if (e.outcome === 'denied') g.denied++
    if (e.safety) g.safety++
    if (e.at > g.latest) g.latest = e.at
  }
  return out.sort((a, b) => (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : 0))
}

/** A chat's name in the "All chats" view: its title, else "Chat 1a2b3c4d" (and "deleted" when it is gone). */
export function chatName(c: AuditChat): string {
  const name = c.title?.trim() || t('Chat {id}', { id: c.id.slice(0, 8) })
  return c.missing ? t('{name} (deleted)', { name }) : name
}

/** The empty-list line for a range/search with no matches. */
export function narrowEmpty(range: AuditRange, text: string): string {
  const q = text.trim()
  if (q) return t('No decisions match “{q}”.', { q })
  const r = AUDIT_RANGES.find((x) => x.id === range)
  return t('No decisions in this range ({range}).', { range: t(r?.label ?? range) })
}

// ---- BL-229: search highlights, "matched in …" lines, and live updates ----

export type HlPart = { text: string; hit?: boolean }

/** Splits `text` into plain and matching parts (case-insensitive, every occurrence) for <mark> highlighting. */
export function hlParts(text: string, q?: string): HlPart[] {
  const needle = q?.trim().toLowerCase()
  if (!needle || !text) return [{ text }]
  const low = text.toLowerCase()
  const out: HlPart[] = []
  let i = 0
  for (;;) {
    const j = low.indexOf(needle, i)
    if (j < 0) break
    if (j > i) out.push({ text: text.slice(i, j) })
    out.push({ text: text.slice(j, j + needle.length), hit: true })
    i = j + needle.length
  }
  if (i < text.length) out.push({ text: text.slice(i) })
  return out.length ? out : [{ text }]
}

/** True when `text` contains the search (trimmed, case-insensitive). */
export const hits = (text: string | undefined, q?: string): boolean => {
  const needle = q?.trim().toLowerCase()
  return !!needle && !!text && text.toLowerCase().includes(needle)
}

/**
 * Brings the first match into view in a one-line, ellipsized field: when it starts later than `keep` characters,
 * the text is cut to "…" plus `lead` characters before the match. Short texts and texts without a match are unchanged.
 */
export function focusMatch(text: string, q?: string, keep = 14, lead = 8): string {
  const needle = q?.trim().toLowerCase()
  if (!needle) return text
  const j = text.toLowerCase().indexOf(needle)
  if (j <= keep) return text
  return `…${text.slice(Math.max(0, j - lead)).trimStart()}`
}

export type HiddenMatch = { field: 'reason' | 'message'; text: string }

/**
 * When the search matched only text the collapsed row doesn't show (the reason or your note), return that text cut
 * around the match so the row can show a "Matched in reason" line. Undefined when the match is visible in the row
 * (tool, subject, rule, helper) — a match on the chat name is visible in the "All chats" group header.
 */
export function hiddenMatch(e: AuditEntry, q: string | undefined, o: { reasonText?: (r: string) => string; subject?: string } = {}): HiddenMatch | undefined {
  if (!q?.trim()) return undefined
  const visible = [e.tool, o.subject ?? e.subject, ruleOf(e) ?? '', e.agent ?? '']
  if (visible.some((v) => hits(v, q))) return undefined
  const shown = o.reasonText?.(e.reason) ?? e.reason
  if (hits(shown, q)) return { field: 'reason', text: snippet(shown, q) }
  if (hits(e.reason, q)) return { field: 'reason', text: snippet(e.reason, q) }
  if (hits(e.message, q)) return { field: 'message', text: snippet(e.message!, q) }
  return undefined
}

/** ~`width` characters around the first match, with "…" where text was cut. */
export function snippet(text: string, q: string, width = 64): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (one.length <= width) return one
  const j = Math.max(0, one.toLowerCase().indexOf(q.trim().toLowerCase()))
  const start = Math.max(0, Math.min(j - Math.floor(width / 3), one.length - width))
  const end = Math.min(one.length, start + width)
  return `${start > 0 ? '…' : ''}${one.slice(start, end).trim()}${end < one.length ? '…' : ''}`
}

/** A stable id for one decision (the same call can't be decided twice at the same moment). */
export const auditKey = (e: AuditEntry): string => `${e.sessionId}|${e.toolCallId}|${e.at}`

/**
 * Which entries are new since the last list the panel showed. `seen` undefined = the first load (nothing is new);
 * a new list that doesn't include some old keys is fine (log rotation drops old rows).
 */
export function freshKeys(entries: AuditEntry[], seen: Set<string> | undefined): string[] {
  if (!seen) return []
  return entries.map(auditKey).filter((k) => !seen.has(k))
}

/** BL-237: what one view (This chat for a given chat id, or All chats) last showed. */
export type AuditSeen = { keys: Set<string>; newest: number }
/** BL-237: a decision older than the newest one already shown by more than this is a backfill, not "New". */
export const AUDIT_FRESH_SLACK_MS = 60_000
/** BL-237: the "seen" memory is per view: All chats, or This chat for one chat id. */
export const auditViewKey = (scope: 'chat' | 'all', sid?: string): string => (scope === 'all' ? 'all' : `chat:${sid ?? ''}`)

export function auditSeen(entries: AuditEntry[]): AuditSeen {
  let newest = -Infinity
  for (const e of entries) {
    const t = Date.parse(e.at)
    if (t > newest) newest = t
  }
  return { keys: new Set(entries.map(auditKey)), newest }
}

/**
 * BL-237: which entries count as "New" against what this same view showed before. Nothing on the first load of a
 * view (opening the panel, switching to a chat for the first time), and nothing that is older than the newest decision
 * already shown (older history that turned up — a bigger page, a restored log, a slow writer more than a minute late).
 */
export function freshSince(entries: AuditEntry[], prev: AuditSeen | undefined, slackMs = AUDIT_FRESH_SLACK_MS): string[] {
  if (!prev) return []
  const cutoff = prev.newest - slackMs
  return entries.filter((e) => !prev.keys.has(auditKey(e)) && !(Date.parse(e.at) < cutoff)).map(auditKey)
}

/** The "n new" note for the live pill (also used for the screen reader announcement). */
export function freshLabel(n: number): string {
  return tn(n, '{n} new decision', '{n} new decisions')
}

// ---- BL-234: "Load earlier" (the panel gets the newest decisions; older ones come a page at a time) ----

/** Decisions fetched per "Load earlier" click. */
export const AUDIT_PAGE = 500
/** The most one request may return (the server's cap) — "Load all" and "search earlier too" stay under it. */
export const AUDIT_MAX = 5000

/** Older pages loaded so far for one view: their entries (oldest first) and how many older still exist. */
export type AuditPages = { entries: AuditEntry[]; earlier: number; chats?: AuditChat[] }

/** Older pages + the newest list as one list, oldest first, each decision once (pages overlap by a millisecond). */
export function mergeAudit(older: AuditEntry[] | undefined, latest: AuditEntry[]): AuditEntry[] {
  if (!older?.length) return latest
  const seen = new Set<string>()
  const out: AuditEntry[] = []
  for (const e of [...older, ...latest]) {
    const k = auditKey(e)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(e)
  }
  const at = (e: AuditEntry) => Date.parse(e.at) || 0
  return out.map((e, i) => [e, i] as const).sort((x, y) => at(x[0]) - at(y[0]) || x[1] - y[1]).map((x) => x[0])
}

/**
 * Where the next page ends: just after the oldest decision shown (the server's `until` is exclusive, so a decision
 * sharing that millisecond isn't skipped; the duplicate is dropped by mergeAudit).
 */
export function earlierUntil(entries: AuditEntry[]): number | undefined {
  let min = Infinity
  for (const e of entries) {
    const t = Date.parse(e.at)
    if (Number.isFinite(t) && t < min) min = t
  }
  return Number.isFinite(min) ? min + 1 : undefined
}

/** Older decisions not loaded yet: the last page's count once one was loaded, else what the first list said. */
export function earlierLeft(latestEarlier: number | undefined, pages?: AuditPages): number {
  return Math.max(0, pages ? pages.earlier : (latestEarlier ?? 0))
}

/**
 * Whether the not-loaded decisions can matter: with a time range on, they're all older than the oldest one shown, so
 * once that one is before the range starts there is nothing earlier inside the range.
 */
export function earlierInRange(range: AuditRange, entries: AuditEntry[], now: number = Date.now()): boolean {
  const start = rangeStart(range, now)
  if (start === undefined) return true
  const until = earlierUntil(entries)
  return until === undefined || until - 1 >= start
}

/** The footer button: the next page, or all of them when that's one page. */
export function earlierButton(left: number, page: number = AUDIT_PAGE): string {
  return left <= page ? tn(left, 'Load {n} earlier decision', 'Load {n} earlier decisions') : tn(page, 'Load {n} earlier', 'Load {n} earlier')
}

/** The footer note: how many aren't loaded, and from when the oldest shown is. */
export function earlierNote(left: number): string {
  return tn(left, '{n} earlier decision not loaded', '{n} earlier decisions not loaded')
}

/** How many to ask for when loading everything left (one request, under the server cap, a few spare for overlap). */
/** How many shown decisions sit at the oldest shown millisecond — an earlier page sends them again. */
export function earlierOverlap(entries: AuditEntry[]): number {
  const until = earlierUntil(entries)
  if (until === undefined) return 0
  return entries.filter((e) => Date.parse(e.at) === until - 1).length
}

export function loadAllLimit(left: number): number {
  return Math.min(AUDIT_MAX, left + 20)
}

/** Chats named by the newest list and the older pages, each once (the newest list's details win). */
export function mergeChats(latest: AuditChat[] = [], older: AuditChat[] = []): AuditChat[] {
  const byId = new Map<string, AuditChat>()
  for (const c of older) byId.set(c.id, c)
  for (const c of latest) byId.set(c.id, c)
  return [...byId.values()]
}
