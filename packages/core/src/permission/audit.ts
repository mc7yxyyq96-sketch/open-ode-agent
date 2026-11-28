/**
 * BL-097: permission audit trail. One JSONL line per permission decision that mattered: every prompt (and how the
 * user answered it), every denial, and every edit/command that ran without a prompt (and which rule, mode or hook
 * let it). Read-only tools allowed by default are not recorded. Subjects are clipped and redacted before writing.
 */
import fs from 'node:fs'
import path from 'node:path'
import { openText, sealText } from '../enterprise/at-rest'
import { redactSecrets } from '../secrets/redact'

/** Who made the call. */
export type AuditActor = 'user' | 'rule' | 'mode' | 'hook' | 'session-rule' | 'system' | 'review'

export type AuditOutcome = 'allowed' | 'denied' | 'interrupted'

export interface PermissionAuditEntry {
  at: string
  /** top-level session (sub-agent decisions are filed under their parent) */
  sessionId: string
  /** the sub-agent role when a child session asked */
  agent?: string
  toolCallId: string
  tool: string
  kind: 'read' | 'edit' | 'exec'
  /** command, paths or a short input summary (clipped, secrets redacted) */
  subject: string
  outcome: AuditOutcome
  by: AuditActor
  /** the engine's reason (e.g. `allowed by rule Bash(git status*)`, `dangerous command: uses sudo`) */
  reason: string
  /** a prompt was shown */
  asked?: boolean
  /** user's answer when asked: once / always / deny */
  answer?: 'once' | 'always' | 'deny'
  /** rule added by "always allow" */
  rule?: string
  /** the user's deny note (redacted) or a hook's reason */
  message?: string
  /** permission mode at the time */
  mode: string
  /** time spent waiting for the user */
  waitedMs?: number
  /** a built-in safety check was involved */
  safety?: boolean
}

export const AUDIT_SUBJECT_LIMIT = 400

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

/** A short, redacted description of what a tool call touches. */
export function auditSubject(s: { command?: string; paths?: string[] }, input: unknown): string {
  let text: string
  if (s.command !== undefined) text = s.command
  else if (s.paths?.length) text = s.paths.join(', ')
  else {
    const i: any = input
    const key = i && typeof i === 'object' ? ['url', 'query', 'description', 'prompt', 'name'].find((k) => typeof i[k] === 'string' && i[k]) : undefined
    try {
      text = key ? String(i[key]) : JSON.stringify(input ?? '')
    } catch {
      text = ''
    }
  }
  return clip(redactSecrets(text), AUDIT_SUBJECT_LIMIT)
}

/** Where a session writes its audit lines. `sink` overrides the file (tests, in-memory). */
export interface PermissionAuditSink {
  file?: string
  write?: (e: PermissionAuditEntry) => void
  /** BL-097b: rotate `file` to `<name>.1.jsonl` once it would grow past this many bytes (default {@link AUDIT_MAX_BYTES}) */
  maxBytes?: number
}

/** BL-097b: size cap of the live audit log; one rotated generation is kept, so the trail uses at most twice this. */
export const AUDIT_MAX_BYTES = 4 * 1024 * 1024

/** `permissions.jsonl` → `permissions.1.jsonl` (the previous generation). */
export function rotatedAuditPath(file: string): string {
  return /\.jsonl$/.test(file) ? file.replace(/\.jsonl$/, '.1.jsonl') : `${file}.1`
}

/** Moves the log aside when appending `incoming` bytes would pass the cap. The older generation is replaced. */
function rotateIfNeeded(file: string, incoming: number, maxBytes: number): void {
  let size: number
  try {
    size = fs.statSync(file).size
  } catch {
    return
  }
  if (size === 0 || size + incoming <= maxBytes) return
  try {
    fs.renameSync(file, rotatedAuditPath(file))
  } catch {}
}

export function appendPermissionAudit(sink: PermissionAuditSink | undefined, e: PermissionAuditEntry): void {
  if (!sink) return
  const entry: PermissionAuditEntry = { ...e, ...(e.message ? { message: clip(redactSecrets(e.message), AUDIT_SUBJECT_LIMIT) } : {}), reason: redactSecrets(e.reason) }
  try {
    sink.write?.(entry)
  } catch {}
  if (!sink.file) return
  try {
    fs.mkdirSync(path.dirname(sink.file), { recursive: true })
    const line = sealText(JSON.stringify(entry)) + '\n'
    rotateIfNeeded(sink.file, Buffer.byteLength(line), sink.maxBytes ?? AUDIT_MAX_BYTES)
    fs.appendFileSync(sink.file, line, { mode: 0o600 })
  } catch {}
}

const TAIL_BYTES = 2 * 1024 * 1024

function readTail(file: string): string {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const start = Math.max(0, size - TAIL_BYTES)
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      const text = buf.toString('utf8')
      return start > 0 ? text.slice(text.indexOf('\n') + 1) : text
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

function parseAudit(text: string, sessionId: string | undefined, out: PermissionAuditEntry[]) {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(openText(line.trim())) as PermissionAuditEntry
      if (!e || typeof e.tool !== 'string' || typeof e.outcome !== 'string') continue
      if (sessionId && e.sessionId !== sessionId) continue
      out.push(e)
    } catch {}
  }
}

/**
 * Audit entries for one session (and its sub-agents), oldest first. Reads the tail of the log, plus the rotated
 * generation when the live file has fewer than `limit` matches; torn lines are skipped.
 */
export function readPermissionAudit(file: string, o: { sessionId?: string; limit?: number } = {}): PermissionAuditEntry[] {
  const limit = o.limit ?? 500
  const live: PermissionAuditEntry[] = []
  parseAudit(readTail(file), o.sessionId, live)
  let out = live
  if (live.length < limit) {
    const older: PermissionAuditEntry[] = []
    parseAudit(readTail(rotatedAuditPath(file)), o.sessionId, older)
    if (older.length) out = [...older, ...live]
  }
  return out.length > limit ? out.slice(-limit) : out
}

/** BL-234: one page of the audit log — the newest `limit` entries before `until`, and how many earlier ones match. */
export interface PermissionAuditPage {
  entries: PermissionAuditEntry[]
  /** matching entries older than the first one returned (not sent) */
  earlier: number
}

/**
 * BL-234: a page of audit entries, oldest first: the newest `limit` (default 500) of one session's (or every) entry
 * strictly before `until` (ms since epoch; omit for the newest), plus how many matching entries are older still.
 * Reads the live tail and the rotated generation, so "Load earlier" can reach everything still on disk.
 */
export function readPermissionAuditPage(file: string, o: { sessionId?: string; limit?: number; until?: number } = {}): PermissionAuditPage {
  const limit = Math.max(1, o.limit ?? 500)
  const all: PermissionAuditEntry[] = []
  parseAudit(readTail(rotatedAuditPath(file)), o.sessionId, all)
  parseAudit(readTail(file), o.sessionId, all)
  const until = o.until
  const matched = until === undefined || !Number.isFinite(until) ? all : all.filter((e) => {
    const at = Date.parse(e.at)
    return Number.isFinite(at) && at < until
  })
  const entries = matched.length > limit ? matched.slice(-limit) : matched
  return { entries, earlier: matched.length - entries.length }
}

export interface AuditSummary {
  total: number
  allowed: number
  denied: number
  asked: number
  byUser: number
  /** BL-226: decisions that involved a built-in safety check */
  safety: number
}

export function summarizeAudit(entries: PermissionAuditEntry[]): AuditSummary {
  const s: AuditSummary = { total: entries.length, allowed: 0, denied: 0, asked: 0, byUser: 0, safety: 0 }
  for (const e of entries) {
    if (e.outcome === 'allowed') s.allowed++
    else if (e.outcome === 'denied') s.denied++
    if (e.asked) s.asked++
    if (e.by === 'user') s.byUser++
    if (e.safety) s.safety++
  }
  return s
}

/** BL-226: which audit entries to show (all fields optional; every given one must match). */
export interface AuditQuery {
  outcome?: AuditOutcome
  /** only decisions a prompt was shown for */
  asked?: boolean
  /** only built-in safety checks */
  safety?: boolean
  /** tool name, case-insensitive; `mcp` matches every MCP tool */
  tool?: string
  /** session id or its first characters */
  session?: string
  /** entries at or after this time (ms since epoch) */
  since?: number
  /** BL-232: entries strictly before this time (ms since epoch) — pages back from the oldest row shown */
  until?: number
  /** case-insensitive text in the subject, reason, rule or note */
  text?: string
}

export function filterAuditEntries(entries: PermissionAuditEntry[], f: AuditQuery): PermissionAuditEntry[] {
  const tool = f.tool?.trim().toLowerCase()
  const text = f.text?.trim().toLowerCase()
  const session = f.session?.trim()
  return entries.filter((e) => {
    if (f.outcome && e.outcome !== f.outcome) return false
    if (f.asked && !e.asked) return false
    if (f.safety && !e.safety) return false
    if (tool && !(e.tool.toLowerCase() === tool || (tool === 'mcp' && e.tool.startsWith('mcp__')))) return false
    if (session && !e.sessionId.startsWith(session)) return false
    if (f.since !== undefined) {
      const at = Date.parse(e.at)
      if (!Number.isFinite(at) || at < f.since) return false
    }
    if (f.until !== undefined) {
      const at = Date.parse(e.at)
      if (!Number.isFinite(at) || at >= f.until) return false
    }
    if (text && ![e.subject, e.reason, e.rule ?? '', e.message ?? ''].some((v) => v.toLowerCase().includes(text))) return false
    return true
  })
}

/**
 * BL-226: `--since` values → ms since epoch. `30m`, `2h`, `3d`, `1w`, `today` (local midnight), `yesterday`, or a
 * date / date-time (`2026-11-01`, `2026-11-01T09:00`; plain dates are local midnight). Undefined when unreadable.
 */
export function parseAuditSince(v: string, now: number = Date.now()): number | undefined {
  const s = v.trim().toLowerCase()
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?|w|weeks?)$/.exec(s)
  if (m) {
    const n = Number(m[1])
    const u = m[2]![0]!
    const unit = u === 'm' ? 60_000 : u === 'h' ? 3_600_000 : u === 'd' ? 86_400_000 : 7 * 86_400_000
    return now - n * unit
  }
  if (s === 'today' || s === 'yesterday') {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)
    if (s === 'yesterday') d.setDate(d.getDate() - 1)
    return d.getTime()
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (date) {
    const d = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]))
    return Number.isFinite(d.getTime()) && d.getMonth() === Number(date[2]) - 1 ? d.getTime() : undefined
  }
  if (/^\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}/.test(s)) {
    const t = Date.parse(v.trim().replace(' ', 'T'))
    return Number.isFinite(t) ? t : undefined
  }
  return undefined
}

const ACTOR_TEXT: Record<AuditActor, string> = {
  user: 'you',
  rule: 'a settings rule',
  mode: 'the permission mode',
  hook: 'a hook',
  'session-rule': 'a session rule',
  system: 'the agent',
  review: 'Auto-review',
}

/** One readable line, e.g. `18:42:07  allowed  Bash  npm test  — you (once) · commands require approval`. */
export function formatAuditLine(e: PermissionAuditEntry, o: { time?: (iso: string) => string } = {}): string {
  const time = o.time ? o.time(e.at) : e.at.slice(11, 19)
  // BL-224: "always" on a safety check never added a rule (older logs): it approved once
  const always = e.answer === 'always' && !(e.safety && !e.rule)
  const who = e.by === 'user' ? `you (${always ? 'always' : e.answer === 'deny' ? 'denied' : 'once'})` : ACTOR_TEXT[e.by]
  const extra = [e.safety ? 'safety check' : '', e.rule ? `added ${e.rule}` : '', e.message ? `“${e.message}”` : '', e.agent ? `sub-agent ${e.agent}` : ''].filter(Boolean)
  return `${time}  ${e.outcome.padEnd(11)} ${e.tool}  ${e.subject}  — ${who} · ${e.reason}${extra.length ? ` · ${extra.join(' · ')}` : ''}`
}

/** `~/.ode/logs/permissions.jsonl` */
export function auditLogPath(home: string): string {
  return path.join(home, '.ode', 'logs', 'permissions.jsonl')
}
