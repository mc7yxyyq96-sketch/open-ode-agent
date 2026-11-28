// BL-203b: the files behind "Crash reports & feedback" (userData/diagnostics/). No electron import so tests can run
// it against a temp folder. Crash reports are written only while the user's switch is on; feedback only when the
// user presses Save. Nothing is ever sent: this module has no network code.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIAG_LIMITS, DUMP_LIMITS, FEEDBACK_RECENT, ReportGate, parseFeedbackLog, dumpProcess, isDumpId, isRepeat, minidumpAnnotation, planDumpPrune, type NativeDump, makeCrashReport, makeFeedback, parseConsent, parseCrashLog, type CrashReport, type FeedbackEntry } from '../shared/diagnostics'

export type DiagContext = { version: string; platform: string; home?: string; now?: () => Date }

export class DiagnosticsStore {
  readonly dir: string
  private gate = new ReportGate()
  private consent: { crashReports: boolean; decidedAt?: string }
  constructor(
    dir: string,
    private ctx: DiagContext,
  ) {
    this.dir = dir
    this.consent = parseConsent(this.read('settings.json'))
  }
  private now = () => this.ctx.now?.() ?? new Date()
  private path = (f: string) => join(this.dir, f)
  private read(f: string): string | null {
    try {
      return readFileSync(this.path(f), 'utf8')
    } catch {
      return null
    }
  }
  private ensure() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
  }
  get enabled() {
    return this.consent.crashReports
  }
  get decidedAt() {
    return this.consent.decidedAt
  }
  setEnabled(on: boolean) {
    this.consent = { crashReports: on, decidedAt: this.now().toISOString() }
    this.ensure()
    writeFileSync(this.path('settings.json'), JSON.stringify(this.consent, null, 2) + '\n', { mode: 0o600 })
  }
  crashes(): CrashReport[] {
    return parseCrashLog(this.read('crashes.jsonl') ?? '')
  }
  feedbackCount(): number {
    return (this.read('feedback.jsonl') ?? '').split('\n').filter((l) => l.trim()).length
  }
  /** BL-203j: the saved notes, newest first (at most `limit`) */
  recentFeedback(limit: number = FEEDBACK_RECENT): FeedbackEntry[] {
    return parseFeedbackLog(this.read('feedback.jsonl') ?? '').slice(-limit).reverse()
  }
  /** Record one crash/error; returns the report, or null when switched off, empty, repeated or rate-limited. */
  record(raw: { source: unknown; kind?: unknown; message?: unknown; stack?: unknown }): CrashReport | null {
    if (!this.consent.crashReports) return null
    const r = makeCrashReport(raw, { now: this.now(), version: this.ctx.version, platform: this.ctx.platform, home: this.ctx.home })
    if (!r) return null
    const list = this.crashes()
    if (isRepeat(list, r) || !this.gate.allow(this.now().getTime())) return null
    this.ensure()
    // keep the newest N: rewrite when the file has grown past the cap, otherwise just append
    if (list.length >= DIAG_LIMITS.entries) writeFileSync(this.path('crashes.jsonl'), [...list.slice(-(DIAG_LIMITS.entries - 1)), r].map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 })
    else appendFileSync(this.path('crashes.jsonl'), JSON.stringify(r) + '\n', { mode: 0o600 })
    return r
  }
  /** Save one note (stays in this folder; nothing is uploaded). */
  saveFeedback(raw: { kind?: unknown; text?: unknown; includeCrashes?: unknown }): FeedbackEntry | null {
    const f = makeFeedback(raw, { now: this.now(), version: this.ctx.version, platform: this.ctx.platform, home: this.ctx.home, crashes: this.crashes() })
    if (!f) return null
    this.ensure()
    appendFileSync(this.path('feedback.jsonl'), JSON.stringify(f) + '\n', { mode: 0o600 })
    return f
  }
  // ---- BL-203i: native crash dumps (Crashpad minidumps) in <dir>/native ----
  get nativeDir() {
    return join(this.dir, 'native')
  }
  private processCache = new Map<string, NativeDump['process']>()
  /** Every .dmp Crashpad finished writing (pending/ with uploads off; completed/ and reports/ on other platforms). */
  private dumpFiles(): Array<{ id: string; file: string; at: string; size: number }> {
    const out: Array<{ id: string; file: string; at: string; size: number }> = []
    for (const sub of ['', 'pending', 'completed', 'reports']) {
      const d = sub ? join(this.nativeDir, sub) : this.nativeDir
      let names: string[] = []
      try {
        names = readdirSync(d)
      } catch {
        continue
      }
      for (const n of names) {
        if (!n.endsWith('.dmp') || !isDumpId(n.slice(0, -4))) continue
        try {
          const st = statSync(join(d, n))
          if (st.isFile()) out.push({ id: n.slice(0, -4), file: join(d, n), at: st.mtime.toISOString(), size: st.size })
        } catch {
          /* removed meanwhile */
        }
      }
    }
    return out
  }
  private dumpType(f: { id: string; file: string; size: number }): NativeDump['process'] {
    const key = `${f.id}:${f.size}`
    const hit = this.processCache.get(key)
    if (hit) return hit
    let p: NativeDump['process'] = 'other'
    try {
      const fd = openSync(f.file, 'r')
      try {
        const buf = Buffer.alloc(Math.min(f.size, DUMP_LIMITS.scanBytes))
        readSync(fd, buf, 0, buf.length, 0)
        p = dumpProcess(minidumpAnnotation(buf, 'ptype') ?? minidumpAnnotation(buf, 'process_type'))
      } finally {
        closeSync(fd)
      }
    } catch {
      /* unreadable: keep "other" */
    }
    this.processCache.set(key, p)
    return p
  }
  /** Saved dumps, newest first. */
  nativeDumps(): NativeDump[] {
    return this.dumpFiles()
      .map((f) => ({ id: f.id, at: f.at, size: f.size, process: this.dumpType(f) }))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  }
  /** Drop dumps written while the switch was off and anything past the limits; returns how many went. */
  pruneNative(): number {
    const files = this.dumpFiles()
    const drop = new Set(planDumpPrune(files, { enabled: this.enabled, decidedAt: this.decidedAt }))
    for (const f of files) if (drop.has(f.id)) this.removeDump(f.file)
    return drop.size
  }
  private removeDump(file: string) {
    for (const f of [file, file.slice(0, -4) + '.meta']) if (existsSync(f)) rmSync(f)
  }
  /** Path of one saved dump (for Save as…), or null for an unknown / malformed id. */
  dumpPath(id: unknown): string | null {
    if (!isDumpId(id)) return null
    return this.dumpFiles().find((f) => f.id === id)?.file ?? null
  }
  /** Delete one dump or all of them (Crashpad's own settings stay so its database keeps working). */
  deleteDumps(id: unknown): number {
    const files = this.dumpFiles().filter((f) => id === 'all' || (isDumpId(id) && f.id === id))
    for (const f of files) this.removeDump(f.file)
    return files.length
  }
  /** Delete the saved crash reports (and feedback too when asked). The switch itself is kept. */
  clear(what: 'crashes' | 'all') {
    for (const f of what === 'all' ? ['crashes.jsonl', 'feedback.jsonl'] : ['crashes.jsonl']) if (existsSync(this.path(f))) rmSync(this.path(f))
  }
}

