import type { ActivityEvent, AttentionKind, ResumedHow } from '@ode/server'
import { t as tr } from '../i18n'
import { maskReply, reloadSecretHints } from './mask' // INV-7i (+ INV-7j: reload on a saved key)

/** BL-084: notifications, the in-app inbox and sounds. Pure logic; App wires it to the activity stream. */

export type NoticeKind = AttentionKind | 'done' | 'failed'

export interface NotifySettings {
  /** master switch for system notifications (the inbox always records) */
  enabled: boolean
  done: boolean
  approval: boolean
  question: boolean
  failed: boolean
  /** `background`: only while the app window is not focused; `away`: also for other sessions while you're in the app */
  when: 'background' | 'away'
  sound: boolean
  /** 0..1 */
  volume: number
}

export const DEFAULT_NOTIFY: NotifySettings = { enabled: true, done: true, approval: true, question: true, failed: true, when: 'background', sound: true, volume: 0.6 }
export const NOTIFY_KEY = 'agent.notify.v1'

export function parseNotifySettings(raw: string | null | undefined): NotifySettings {
  let v: Record<string, unknown> = {}
  try {
    const x = raw ? JSON.parse(raw) : {}
    if (x && typeof x === 'object' && !Array.isArray(x)) v = x
  } catch {
    /* corrupt: defaults */
  }
  const b = (k: keyof NotifySettings) => (typeof v[k] === 'boolean' ? (v[k] as boolean) : (DEFAULT_NOTIFY[k] as boolean))
  const vol = typeof v.volume === 'number' && Number.isFinite(v.volume) ? Math.min(1, Math.max(0, v.volume)) : DEFAULT_NOTIFY.volume
  return {
    enabled: b('enabled'),
    done: b('done'),
    approval: b('approval'),
    question: b('question'),
    failed: b('failed'),
    when: v.when === 'away' ? 'away' : 'background',
    sound: b('sound'),
    volume: Math.round(vol * 100) / 100,
  }
}

export interface InboxItem {
  id: string
  sessionId: string
  kind: NoticeKind
  /** session title */
  title: string
  /** what it needs / how it ended */
  text: string
  cwd: string
  at: string
  read: boolean
  /** waiting items: the request they belong to; set `resolved` once answered elsewhere */
  requestId?: string
  resolved?: boolean
  durationMs?: number
  /** a sub-agent asked */
  agent?: string
  /** BL-357c: the row's own short label instead of the kind's ("May be stuck") */
  head?: string
  /** INV-7g: how the request was answered */
  how?: ResumedHow
  /** INV-7g: when it was answered */
  doneAt?: string
}

export interface ViewContext {
  /** the session on screen */
  viewing?: string
  /** the app window has focus */
  focused: boolean
}

export const INBOX_MAX = 50
const ok = (e: ActivityEvent) => e.title || tr('New session')

/** which kind of notice an activity line is (undefined: not worth telling) */
export function noticeKind(e: ActivityEvent): NoticeKind | undefined {
  if (e.kind === 'waiting') return e.attention
  if (e.kind !== 'turn.done') return undefined
  if (e.reason === 'stop') return 'done'
  if (e.reason === 'error' || e.reason === 'max_steps' || e.reason === 'loop') return 'failed'
  return undefined // stopped by the user or blocked by a hook: they already know
}

/** the user is looking at this session right now */
const watching = (e: ActivityEvent, ctx: ViewContext) => ctx.focused && ctx.viewing === e.sessionId

export function doneText(e: Extract<ActivityEvent, { kind: 'turn.done' }>): string {
  if (e.reason === 'error') return e.error ? tr('Failed: {error}', { error: e.error }) : tr('The turn failed')
  if (e.reason === 'max_steps') return tr('Stopped after the step limit')
  if (e.reason === 'loop') return e.error ? tr('Stopped: {error}', { error: e.error }) : tr('Stopped: the agent was repeating itself')
  return e.summary || tr('Finished')
}

/** fold one activity line into the inbox (newest first) */
export function inboxApply(items: InboxItem[], e: ActivityEvent, ctx: ViewContext): InboxItem[] {
  if (e.kind === 'resumed') return resumedApply(items, e)
  if (e.kind === 'turn.start') return items
  let next = items
  if (e.kind === 'turn.done') next = items.map((i) => (i.sessionId === e.sessionId && i.requestId && !i.resolved ? { ...i, resolved: true, read: true } : i))
  const kind = noticeKind(e)
  if (!kind) return next
  const seen = watching(e, ctx)
  // you watched it finish: nothing to catch up on (requests are still recorded, already read, so the bell can show what they ask)
  if (seen && e.kind !== 'waiting') return next
  const item: InboxItem = {
    id: e.kind === 'waiting' ? `w:${e.requestId}` : `d:${e.sessionId}:${e.at}`,
    sessionId: e.sessionId,
    kind,
    title: ok(e),
    text: e.kind === 'waiting' ? e.text : e.kind === 'turn.done' ? doneText(e) : '',
    cwd: e.cwd,
    at: e.at,
    read: seen,
    ...(e.kind === 'waiting' ? { requestId: e.requestId, ...(e.agent ? { agent: e.agent } : {}) } : {}),
    ...(e.kind === 'turn.done' ? { durationMs: e.durationMs } : {}),
  }
  // a newer finish of the same session replaces the older unread one
  const rest = next.filter((i) => i.id !== item.id && !((kind === 'done' || kind === 'failed') && i.sessionId === e.sessionId && !i.requestId && !i.read))
  return [item, ...rest].slice(0, INBOX_MAX)
}

/** INV-7g: a wait ended — its row turns answered (and how) */
function resumedApply(items: InboxItem[], e: Extract<ActivityEvent, { kind: 'resumed' }>): InboxItem[] {
  const how = { doneAt: e.at, ...(e.how ? { how: e.how } : {}) }
  return items.map((i) => (i.requestId === e.requestId && i.sessionId === e.sessionId ? { ...i, resolved: true, read: true, ...how } : i))
}

/** opening a session reads its finished notices (waiting ones stay until answered) */
export function inboxOpen(items: InboxItem[], sessionId: string): InboxItem[] {
  return items.some((i) => i.sessionId === sessionId && !i.read && !(i.requestId && !i.resolved))
    ? items.map((i) => (i.sessionId === sessionId && !(i.requestId && !i.resolved) ? { ...i, read: true } : i))
    : items
}

export const inboxReadAll = (items: InboxItem[]) => items.map((i) => (i.read ? i : { ...i, read: true }))
/** clear keeps what still waits on you */
export const inboxClear = (items: InboxItem[]) => items.filter((i) => i.requestId && !i.resolved)
export const isOpen = (i: InboxItem) => !!i.requestId && !i.resolved

/** a session the server reports as waiting on the user (approval or question) */
export interface Waiting {
  sessionId: string
  title: string
  cwd: string
  kind: AttentionKind
  /** what it wants, when the inbox saw the request */
  text?: string
  agent?: string
  at?: string
}

/** sessions waiting on you, enriched with the request text the inbox recorded */
export function waitingList(sessions: Array<{ id: string; title?: string; cwd: string; attention?: AttentionKind }>, items: InboxItem[]): Waiting[] {
  return sessions
    .filter((s) => s.attention)
    .map((s) => {
      const req = items.find((i) => i.sessionId === s.id && isOpen(i))
      return { sessionId: s.id, title: s.title || tr('New session'), cwd: s.cwd, kind: s.attention!, ...(req ? { text: req.text, at: req.at, ...(req.agent ? { agent: req.agent } : {}) } : {}) }
    })
}

/** number on the bell / dock: sessions waiting on you (except the one on screen) plus unread finishes */
export const badgeCount = (items: InboxItem[], waiting: Waiting[] = [], viewing?: string) =>
  items.filter((i) => !i.requestId && !i.read).length + waiting.filter((w) => w.sessionId !== viewing).length

/** sidebar marks for finished sessions you haven't looked at (waiting marks come from the server's `attention`) */
export function sessionMarks(items: InboxItem[]): Map<string, 'done' | 'failed'> {
  const m = new Map<string, 'done' | 'failed'>()
  for (const i of items) {
    if (i.requestId || i.read || (i.kind !== 'done' && i.kind !== 'failed')) continue
    if (m.get(i.sessionId) !== 'failed') m.set(i.sessionId, i.kind)
  }
  return m
}

export const KIND_TITLE: Record<NoticeKind, string> = { approval: 'Approval needed', question: 'Question for you', done: 'Finished', failed: 'Failed' }
export const kindTitle = (k: NoticeKind) => tr(KIND_TITLE[k])

export interface SystemNotice {
  sessionId: string
  title: string
  body: string
  kind: NoticeKind
  /** INV-7i: the request a waiting notice is about (withdrawn once it is answered) */
  tag?: string
}

/** a system notification for this line, or null (settings, focus, and what is on screen decide) */
export function systemNotice(e: ActivityEvent, s: NotifySettings, ctx: ViewContext, projectName: (cwd: string) => string): SystemNotice | null {
  const kind = noticeKind(e)
  if (!kind || !s.enabled || !s[kind]) return null
  if (ctx.focused && (s.when === 'background' || ctx.viewing === e.sessionId)) return null
  const clip = (raw: string) => ((b) => (b.length > 220 ? `${b.slice(0, 219)}…` : b))(maskReply(raw)) // INV-7i: masked before it is cut
  const tag = e.kind === 'waiting' && e.requestId ? { tag: e.requestId } : {}
  const where = `${ok(e)} · ${projectName(e.cwd)}`
  const body = e.kind === 'waiting' ? `${e.agent ? `[${e.agent}] ` : ''}${e.text}` : e.kind === 'turn.done' ? `${doneText(e)}${e.reason === 'stop' && e.durationMs >= 1000 ? ` (${durationLabel(e.durationMs)})` : ''}` : ''
  return { sessionId: e.sessionId, kind, title: `${kindTitle(kind)} — ${where}`, body: clip(body), ...tag }
}

/** whether to play a chime for this line (also when the window is focused but the session is elsewhere) */
export function chimeFor(e: ActivityEvent, s: NotifySettings, ctx: ViewContext): Chime | null {
  const kind = noticeKind(e)
  if (!kind || !s.sound || !s[kind] || s.volume <= 0) return null
  if (watching(e, ctx) && kind !== 'approval' && kind !== 'question') return null
  return kind === 'done' ? 'done' : kind === 'failed' ? 'error' : 'attention'
}

export function durationLabel(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return tr('{s}s', { s })
  const m = Math.floor(s / 60)
  if (m < 60) return tr('{m}m {ss}s', { m, ss: String(s % 60).padStart(2, '0') })
  return tr('{h}h {mm}m', { h: Math.floor(m / 60), mm: String(m % 60).padStart(2, '0') })
}

/** "● (2) Agent" — the window title shows how many things wait */
export function badgeTitle(base: string, count: number, waitingHere: boolean) {
  const clean = base.replace(/^(● )?(\(\d+\) )?/, '')
  return `${waitingHere ? '● ' : ''}${count ? `(${count}) ` : ''}${clean}`
}

// ---- sounds: short synthesized chimes (no audio files) ----

export type Chime = 'done' | 'attention' | 'error'
/** [frequency Hz, start s, length s] */
export type Note = [number, number, number]

export function chimeNotes(c: Chime): Note[] {
  if (c === 'done') return [[659.25, 0, 0.16], [987.77, 0.11, 0.28]] // E5 → B5, bright and short
  if (c === 'attention') return [[880, 0, 0.12], [880, 0.16, 0.12], [1174.66, 0.32, 0.3]] // A5 A5 D6: "look here"
  return [[392, 0, 0.18], [311.13, 0.14, 0.34]] // G4 → E♭4, falling
}

let ctx: AudioContext | undefined
export function playChime(c: Chime, volume: number) {
  try {
    const AC = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext
    if (!AC || volume <= 0) return
    ctx ??= new AC()
    const t0 = ctx.currentTime + 0.01
    const master = ctx.createGain()
    master.gain.value = Math.min(1, volume) * 0.22
    master.connect(ctx.destination)
    for (const [f, start, len] of chimeNotes(c)) {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = f
      g.gain.setValueAtTime(0, t0 + start)
      g.gain.linearRampToValueAtTime(1, t0 + start + 0.012)
      g.gain.exponentialRampToValueAtTime(0.001, t0 + start + len)
      o.connect(g).connect(master)
      o.start(t0 + start)
      o.stop(t0 + start + len + 0.02)
    }
  } catch {
    /* no audio device */
  }
}

/** INV-7i: web-API notices by request id (the main-process bridge keeps its own), so an answered request's goes away */
const webNotices = new Map<string, { close(): void }>()
export const rememberNotice = <N extends { close(): void }>(tag: string | undefined, n: N): N => (tag && webNotices.set(tag, n), n)
/** withdraw the OS notification of a request that was answered (here or in another window); no-op when none is up */
export function closeSystemNotice(tag: string): void {
  void window.agent?.notify?.close?.(tag)?.catch(() => {})
  webNotices.get(tag)?.close()
  webNotices.delete(tag)
}

/** INV-7i: the activity line's notice, and an answered request's (`resumed`) withdrawn */
export function activityNotice(...a: Parameters<typeof systemNotice>): SystemNotice | null {
  const e = a[0]
  if (e.kind === 'resumed' && e.requestId) closeSystemNotice(e.requestId)
  if (e.kind === 'secrets') return void reloadSecretHints(), null // INV-7j: a key just saved is masked at once
  return systemNotice(...a)
}
export { loadSecretHints } from './mask'
