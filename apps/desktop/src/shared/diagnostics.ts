// BL-203b: crash reports and feedback that stay on this computer. Pure module (no electron / node imports) so the
// main process, the renderer and the tests share the rules: what one report looks like, how secrets and the home
// folder are scrubbed out before anything is written, how big the files may grow, and what the UI says.
// Nothing here sends anything anywhere: there is no upload code at all; sharing is the user's own copy / save.

export const DIAG_LIMITS = { message: 600, stack: 4000, entries: 100, feedback: 4000, perMinute: 10 } as const
/** BL-203j: notes shown in About */
export const FEEDBACK_RECENT = 3

export type CrashSource = 'main' | 'renderer' | 'server' | 'gpu' | 'other'
export type CrashReport = { at: string; source: CrashSource; kind: string; message: string; stack?: string; version: string; platform: string }
export type FeedbackKind = 'bug' | 'idea' | 'other'
export type FeedbackEntry = { at: string; kind: FeedbackKind; text: string; version: string; platform: string; crashes?: Array<Pick<CrashReport, 'at' | 'source' | 'kind' | 'message'>> }
export type DiagState = {
  /** crash reports are only written after the user turned this on (off by default) */
  crashReports: boolean
  /** when the switch was last changed (ISO), absent until the user decided */
  decidedAt?: string
  crashes: CrashReport[]
  feedback: number
  /** BL-203j: the newest saved notes (at most FEEDBACK_RECENT), newest first */
  recentFeedback?: FeedbackEntry[]
  /** the folder the files live in, home shortened to ~ */
  folder: string
  /** the first-run tour opens by itself (installed builds, or ODE_AGENT_ONBOARDING=1) */
  onboardingAuto: boolean
  /** BL-203i: native crash dumps (minidumps) saved on this computer, newest first */
  dumps?: NativeDump[]
  /** BL-203i: whether Electron's crash reporter is watching: on since start, on but only for parts started after the
   *  switch was turned on (restart to cover everything), or off */
  native?: NativeDumpMode
}

// ---- BL-203i: native crash dumps ----
// When the switch is on, Electron's crash reporter (Crashpad) writes a minidump when the app, a window or the GPU
// process crashes hard (the kind of crash JavaScript never sees). Uploads are off and there is no submit URL: the files
// stay in <userData>/diagnostics/native. A dump is a memory snapshot, so it can't be scrubbed like the text reports;
// the UI says so and sharing stays the user's own Save as….

export const DUMP_LIMITS = { keep: 20, totalBytes: 50 * 1024 * 1024, scanBytes: 4 * 1024 * 1024 } as const
export type DumpProcess = 'main' | 'renderer' | 'gpu' | 'utility' | 'other'
export type NativeDump = { id: string; at: string; size: number; process: DumpProcess }
export type NativeDumpMode = 'on' | 'restart' | 'off'

/** Crashpad names reports with a UUID; anything else (or a path) is refused before touching the disk. */
export const isDumpId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)

/**
 * Read one Crashpad "simple annotation" from a minidump: each key and value is stored as a MINIDUMP_UTF8_STRING-like
 * record (uint32 little-endian length, then the bytes, padded with NULs to a multiple of 4; a value that already fills
 * the 4 bytes has no NUL). Returns undefined when the key isn't there or the value isn't short printable text.
 */
export function minidumpAnnotation(buf: Uint8Array, key: string): string | undefined {
  const k = new TextEncoder().encode(key)
  const n = k.length
  if (!n) return undefined
  const pad = (len: number) => (4 - (len % 4)) % 4
  outer: for (let i = 4; i + n <= buf.length; i++) {
    if (buf[i] !== k[0]) continue
    for (let j = 1; j < n; j++) if (buf[i + j] !== k[j]) continue outer
    if (u32(buf, i - 4) !== n) continue
    const v = i + n + pad(n)
    for (let j = i + n; j < v; j++) if (buf[j] !== 0) continue outer
    const len = u32(buf, v)
    if (len < 1 || len > 128 || v + 4 + len > buf.length) continue
    const bytes = buf.subarray(v + 4, v + 4 + len)
    if (bytes.some((b) => b < 0x20 || b > 0x7e)) continue
    return String.fromCharCode(...bytes)
  }
  return undefined
}
const u32 = (b: Uint8Array, i: number) => (i < 0 || i + 4 > b.length ? -1 : (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0)

/** Chromium's process type ("browser", "renderer", "gpu-process", "utility", …) → the label group shown in About. */
export function dumpProcess(ptype: string | undefined): DumpProcess {
  if (ptype === 'browser') return 'main'
  if (ptype === 'renderer') return 'renderer'
  if (ptype === 'gpu-process') return 'gpu'
  if (ptype === 'utility') return 'utility'
  return 'other'
}
export const DUMP_PROCESS_LABEL: Record<DumpProcess, string> = { main: 'App', renderer: 'Window', gpu: 'Graphics', utility: 'Helper', other: 'Other' }

/**
 * Which dumps to delete (ids): ones written after the user turned the switch off (Electron can't stop the crash
 * reporter mid-session, so those are dropped instead of kept), then everything past the newest `keep` or past
 * `totalBytes` in total. Dumps from before the switch was turned off stay until the user deletes them.
 */
export function planDumpPrune(list: Array<Pick<NativeDump, 'id' | 'at' | 'size'>>, o: { enabled: boolean; decidedAt?: string; keep?: number; totalBytes?: number }): string[] {
  const keep = o.keep ?? DUMP_LIMITS.keep
  const max = o.totalBytes ?? DUMP_LIMITS.totalBytes
  const off = !o.enabled && o.decidedAt ? Date.parse(o.decidedAt) : NaN
  const drop: string[] = []
  let kept = 0
  let bytes = 0
  for (const d of [...list].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    if (Number.isFinite(off) && Date.parse(d.at) > off) drop.push(d.id)
    else if (kept >= keep || bytes + d.size > max) drop.push(d.id)
    else {
      kept++
      bytes += d.size
    }
  }
  return drop
}

/** Default file name for Save as…: ode-agent-window-2026-11-01-0918.dmp (UTC, no colons for Windows). */
export function dumpFileName(d: Pick<NativeDump, 'at' | 'process'>): string {
  const t = new Date(d.at)
  const stamp = Number.isNaN(t.getTime()) ? 'unknown' : t.toISOString().slice(0, 16).replace('T', '-').replace(':', '')
  return `ode-agent-${DUMP_PROCESS_LABEL[d.process].toLowerCase()}-${stamp}.dmp`
}

/** Whether the crash reporter covers everything: started at launch = on; turned on later = restart; switch off = off. */
export const nativeMode = (enabled: boolean, started: 'startup' | 'later' | null): NativeDumpMode => (!enabled ? 'off' : started === 'startup' ? 'on' : 'restart')

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '$1-[hidden]'],
  [/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{12,}/g, '$1[hidden]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, 'xox-[hidden]'],
  [/\bAIza[A-Za-z0-9_-]{20,}/g, 'AIza[hidden]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [hidden]'],
  [/\b([A-Za-z0-9_-]*(?:token|key|secret|password|passwd|pwd))(\s*[=:]\s*)("?)[^\s"'&,;]+\3/gi, '$1$2$3[hidden]$3'],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[hidden]@'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[hidden-jwt]'],
]

/** Hide anything that looks like a key, token, password or URL credential, and shorten the home folder to ~. */
export function scrub(text: string, home?: string): string {
  let s = String(text ?? '')
  if (home && home.length > 1) {
    const esc = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    s = s.replace(new RegExp(esc + '(?=[\\\\/]|$|[^A-Za-z0-9_.-])', 'g'), '~')
    // file:///home/x/… and the backslash form on Windows
    if (home.includes('\\')) s = s.split(home.replace(/\\/g, '/')).join('~')
  }
  for (const [re, to] of SECRET_PATTERNS) s = s.replace(re, to)
  return s
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** One report, scrubbed and clipped; `null` for something that isn't worth keeping (empty). */
export function makeCrashReport(raw: { source: unknown; kind?: unknown; message?: unknown; stack?: unknown }, ctx: { now: Date; version: string; platform: string; home?: string }): CrashReport | null {
  const source: CrashSource = (['main', 'renderer', 'server', 'gpu'] as const).includes(raw.source as never) ? (raw.source as CrashSource) : 'other'
  const message = clip(scrub(typeof raw.message === 'string' ? raw.message : String(raw.message ?? ''), ctx.home).trim(), DIAG_LIMITS.message)
  const kind = clip(scrub(typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim() : 'error'), 40)
  if (!message) return null
  const stack = typeof raw.stack === 'string' && raw.stack.trim() ? clip(scrub(raw.stack, ctx.home), DIAG_LIMITS.stack) : undefined
  return { at: ctx.now.toISOString(), source, kind, message, ...(stack ? { stack } : {}), version: ctx.version, platform: ctx.platform }
}

/** Parse the JSONL file, newest last, dropping broken lines; keeps at most `DIAG_LIMITS.entries`. */
export function parseCrashLog(text: string): CrashReport[] {
  const out: CrashReport[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line) as CrashReport
      if (v && typeof v.at === 'string' && typeof v.message === 'string') out.push(v)
    } catch {
      /* a half-written line after a hard crash */
    }
  }
  return out.slice(-DIAG_LIMITS.entries)
}

/** The same report again within a minute only counts once (a render loop can throw thousands). */
export function isRepeat(list: CrashReport[], r: CrashReport, windowMs = 60_000): boolean {
  const t = Date.parse(r.at)
  return list.some((x) => x.source === r.source && x.message === r.message && Math.abs(t - Date.parse(x.at)) < windowMs)
}

/** At most `perMinute` reports a minute from one process, so a crash loop can't fill the disk. */
export class ReportGate {
  private times: number[] = []
  constructor(private perMinute: number = DIAG_LIMITS.perMinute) {}
  allow(now: number): boolean {
    this.times = this.times.filter((t) => now - t < 60_000)
    if (this.times.length >= this.perMinute) return false
    this.times.push(now)
    return true
  }
}

export function parseConsent(text: string | null | undefined): { crashReports: boolean; decidedAt?: string } {
  try {
    const v = JSON.parse(text ?? '') as { crashReports?: unknown; decidedAt?: unknown }
    return { crashReports: v.crashReports === true, ...(typeof v.decidedAt === 'string' ? { decidedAt: v.decidedAt } : {}) }
  } catch {
    return { crashReports: false }
  }
}

/** The feedback entry as saved; the text is scrubbed too (people paste logs with keys in them). */
export function makeFeedback(raw: { kind?: unknown; text?: unknown; includeCrashes?: unknown }, ctx: { now: Date; version: string; platform: string; home?: string; crashes: CrashReport[] }): FeedbackEntry | null {
  const text = clip(scrub(typeof raw.text === 'string' ? raw.text : '', ctx.home).trim(), DIAG_LIMITS.feedback)
  if (!text) return null
  const kind: FeedbackKind = raw.kind === 'bug' || raw.kind === 'idea' ? raw.kind : 'other'
  const crashes = raw.includeCrashes === true && ctx.crashes.length ? ctx.crashes.slice(-5).map(({ at, source, kind, message }) => ({ at, source, kind, message })) : undefined
  return { at: ctx.now.toISOString(), kind, text, version: ctx.version, platform: ctx.platform, ...(crashes ? { crashes } : {}) }
}

/** BL-203j: parse feedback.jsonl (newest last), dropping broken lines. */
export function parseFeedbackLog(text: string): FeedbackEntry[] {
  const out: FeedbackEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line) as FeedbackEntry
      if (v && typeof v.at === 'string' && typeof v.text === 'string') out.push(v)
    } catch {
      /* half-written line */
    }
  }
  return out
}

/** Plain text for "Copy": what the user pastes into an email or an issue themselves. */
export function feedbackText(f: FeedbackEntry, tr: (s: string, v?: Record<string, string | number>) => string = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => String(v?.[k] ?? m))): string {
  const kind = f.kind === 'bug' ? tr('Something broke') : f.kind === 'idea' ? tr('Idea') : tr('Other')
  const lines = [`Ode Agent ${f.version} · ${f.platform} · ${f.at}`, `${tr('Feedback')}: ${kind}`, '', f.text]
  if (f.crashes?.length) {
    lines.push('', tr('Recent crash reports ({n})', { n: f.crashes.length }))
    for (const c of f.crashes) lines.push(`- ${c.at} [${c.source}] ${c.kind}: ${c.message}`)
  }
  return scrub(lines.join('\n'))
}

/** Markdown for "Save all as a file…": every crash report with its stack. */
export function crashReportMarkdown(list: CrashReport[], meta: { version: string; platform: string }): string {
  const out = [`# Ode Agent crash reports`, '', `Version ${meta.version} · ${meta.platform} · ${list.length} report(s). Secrets and your home folder were hidden before saving.`, '']
  for (const c of [...list].reverse()) {
    out.push(`## ${c.at} · ${c.source} · ${c.kind}`, '', c.message, '')
    if (c.stack) out.push('```', c.stack, '```', '')
  }
  return scrub(out.join('\n'))
}

export const SOURCE_LABEL: Record<CrashSource, string> = { main: 'App', renderer: 'Window', server: 'Agent server', gpu: 'Graphics', other: 'Other' }

/** Whether the first-run tour may open by itself: ODE_AGENT_ONBOARDING=1 / 0 force it, otherwise installed builds only
 *  (dev runs and the screenshot scripts start with fresh profiles and shouldn't be greeted by it). */
export const onboardingAuto = (packaged: boolean, env: string | undefined) => (env === '1' ? true : env === '0' ? false : packaged)
